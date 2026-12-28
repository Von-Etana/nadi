const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const axios = require('axios');
const bcrypt = require('bcryptjs');

const supabase = require('../utils/supabase');
const { auth } = require('../middleware/auth');
const { createNotification } = require('../services/notification');
const logger = require('../utils/logger');
const { verifyUserTransactionPin } = require('../utils/pinGuard');

// Per-user in-flight deduplication for virtual account creation
const pendingVirtualAccountCreations = new Map();

// Flutterwave config
const FLUTTERWAVE_SECRET = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
const FLUTTERWAVE_BASE_URL = 'https://api.flutterwave.com/v3';

// Bank list in-memory cache (24 hours expiration)
let cachedBanks = null;
let banksCacheExpiry = 0;

// @route   GET /api/v1/wallet/balance
// @desc    Get wallet balance
// @access  Private
router.get('/balance', auth, async (req, res) => {
  try {
    const { data: wallet, error } = await supabase
      .from('wallets')
      .select('*')
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (error || !wallet) {
      return res.status(404).json({
        success: false,
        message: 'Wallet not found'
      });
    }

    res.json({
      success: true,
      balance: {
        naira: {
          balance: parseFloat(wallet.naira_balance),
          ledgerBalance: parseFloat(wallet.naira_ledger_balance)
        },
        crypto: wallet.crypto_balances || [],
        lockedCrypto: wallet.locked_crypto_balances || []
      }
    });
  } catch (error) {
    logger.error('Get balance error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get balance'
    });
  }
});

// @route   GET /api/v1/wallet/virtual-account
// @desc    Get or generate dedicated NGN virtual bank account for instant bank transfer deposits
// @access  Private
router.get('/virtual-account', auth, async (req, res) => {
  try {
    // 1. Check if user wallet already has virtual_account assigned
    const { data: wallet, error: walletError } = await supabase
      .from('wallets')
      .select('id, virtual_account')
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (walletError) throw walletError;

    if (wallet?.virtual_account?.accountNumber && wallet.virtual_account.provider === 'flutterwave') {
      return res.json({
        success: true,
        virtualAccount: wallet.virtual_account,
        message: 'Virtual account retrieved successfully'
      });
    }

    const hasValidBvn = /^\d{11}$/.test(req.user.bvn_number || '');
    const requirePreVerifiedBvn = process.env.FLUTTERWAVE_BVN_VERIFY_ENABLED === 'true';
    if (!hasValidBvn || (requirePreVerifiedBvn && !req.user.bvn_verified)) {
      return res.status(400).json({
        success: false,
        code: 'BVN_REQUIRED',
        message: 'Submit your 11-digit BVN in Settings before generating a dedicated bank account.'
      });
    }

    // Coalesce concurrent generation requests for the same user
    if (pendingVirtualAccountCreations.has(req.user.id)) {
      const existingResult = await pendingVirtualAccountCreations.get(req.user.id);
      if (existingResult?.accountNumber) {
        return res.json({
          success: true,
          virtualAccount: existingResult,
          message: 'Virtual account generated successfully'
        });
      }
      if (existingResult?.error) {
        return res.status(503).json({
          success: false,
          code: existingResult.error,
          message: 'Bank account generation is unavailable. Please use card funding or contact support.'
        });
      }
      return res.status(503).json({
        success: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Dedicated bank account generation is temporarily unavailable. Please try again later or fund via Debit Card.'
      });
    }

    const createPromise = (async () => {
      let created = null;
      const ref = `VA-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

      if (FLUTTERWAVE_SECRET && !FLUTTERWAVE_SECRET.startsWith('your_')) {
        try {
          const flwRes = await axios.post(
            `${FLUTTERWAVE_BASE_URL}/virtual-account-numbers`,
            {
              email: req.user.email,
              is_permanent: true,
              bvn: req.user.bvn_number,
              tx_ref: ref,
              phonenumber: String(req.user.phone || '').replace(/\s+/g, ''),
              firstname: req.user.first_name,
              lastname: req.user.last_name,
              narration: `Kerma - ${req.user.first_name} ${req.user.last_name}`
            },
            {
              headers: {
                Authorization: `Bearer ${FLUTTERWAVE_SECRET}`,
                'Content-Type': 'application/json'
              },
              timeout: 15000
            }
          );

          if (flwRes.data?.status === 'success' && flwRes.data?.data) {
            const d = flwRes.data.data;
            created = {
              bankName: d.bank_name || 'Wema Bank',
              accountNumber: d.account_number,
              accountName: d.account_name || `Kerma - ${req.user.first_name} ${req.user.last_name}`,
              provider: 'flutterwave',
              reference: ref,
              flwRef: d.flw_ref,
              createdAt: new Date().toISOString()
            };
          } else {
            logger.warn('Virtual account creation returned non-success response:', flwRes.data);
          }
        } catch (flwErr) {
          if (flwErr.response?.status === 401 || flwErr.response?.data?.message === 'Invalid authorization key') {
            logger.error('Flutterwave rejected virtual account credentials (401). Check FLUTTERWAVE_SECRET_KEY on the backend host.');
            return { error: 'PROVIDER_AUTH_ERROR' };
          }
          logger.warn('Virtual account generation warning:', flwErr.response?.data || flwErr.message);
        }
      } else {
        logger.error('FLUTTERWAVE_SECRET_KEY is missing or is a placeholder.');
        return { error: 'PROVIDER_NOT_CONFIGURED' };
      }

      if (created?.accountNumber) {
        const { error: saveError } = await supabase.from('wallets')
          .update({ virtual_account: created, updated_at: new Date().toISOString() })
          .eq('user_id', req.user.id);
        if (saveError) throw saveError;

        if (!req.user.bvn_verified) {
          try {
            await supabase.from('users')
              .update({ bvn_verified: true, updated_at: new Date().toISOString() })
              .eq('id', req.user.id);
          } catch (err) {
            logger.warn('Failed to mark bvn_verified after virtual account creation:', err.message);
          }
        }
      }
      return created;
    })();

    pendingVirtualAccountCreations.set(req.user.id, createPromise);
    let virtualAccount = null;
    try {
      virtualAccount = await createPromise;
    } finally {
      pendingVirtualAccountCreations.delete(req.user.id);
    }

    if (virtualAccount?.error) {
      return res.status(503).json({
        success: false,
        code: virtualAccount.error,
        message: 'Bank account generation is unavailable. Please use card funding or contact support.'
      });
    }

    if (!virtualAccount?.accountNumber) {
      return res.status(503).json({
        success: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Dedicated bank account generation is temporarily unavailable. Please try again later or fund via Debit Card.'
      });
    }

    res.json({
      success: true,
      virtualAccount,
      message: 'Virtual account generated successfully'
    });
  } catch (error) {
    logger.error('Get virtual account error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate virtual account'
    });
  }
});

// @route   GET /api/v1/wallet/transactions
// @desc    Get transaction history
// @access  Private
router.get('/transactions', auth, async (req, res) => {
  try {
    const { page = 1, limit = 20, type, startDate, endDate } = req.query;
    const parsedPage = Math.max(1, parseInt(page, 10) || 1);
    const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));

    let query = supabase
      .from('transactions')
      .select('*', { count: 'exact' })
      .eq('user_id', req.user.id);

    if (type) {
      query = query.eq('type', type);
    }
    if (startDate) {
      query = query.gte('created_at', new Date(startDate).toISOString());
    }
    if (endDate) {
      query = query.lte('created_at', new Date(endDate).toISOString());
    }

    const startIdx = (parsedPage - 1) * parsedLimit;
    const endIdx = startIdx + parsedLimit - 1;

    const { data: transactions, count: total, error } = await query
      .order('created_at', { ascending: false })
      .range(startIdx, endIdx);

    if (error) throw error;

    res.json({
      success: true,
      transactions,
      pagination: {
        page: parsedPage,
        limit: parsedLimit,
        total,
        pages: Math.ceil(total / parsedLimit)
      }
    });
  } catch (error) {
    logger.error('Get transactions error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get transactions'
    });
  }
});

// @route   POST /api/v1/wallet/fund
// @desc    Fund wallet (Initialize payment via hosted checkout + inline metadata)
// @access  Private
router.post('/fund', auth, [
  body('amount').isFloat({ min: 100 }).withMessage('Minimum amount is ₦100'),
  body('method').isIn(['card', 'bank_transfer', 'ussd']).withMessage('Invalid payment method'),
  body('provider').optional().equals('flutterwave').withMessage('Unsupported payment provider')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: errors.array()[0]?.msg || 'Invalid funding request',
        errors: errors.array()
      });
    }

    const amount = Number(req.body.amount);
    const { method } = req.body;
    const reference = `FND-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Create pending transaction in Supabase
    const { data: transaction, error: txError } = await supabase
      .from('transactions')
      .insert({
        reference,
        user_id: req.user.id,
        type: 'deposit',
        category: 'wallet',
        amount,
        currency: 'NGN',
        net_amount: amount,
        status: 'pending',
        direction: 'credit',
        payment_method: method,
        description: `Wallet funding via ${method}`
      })
      .select()
      .single();

    if (txError || !transaction) {
      logger.error('Create deposit transaction DB error:', txError);
      return res.status(500).json({
        success: false,
        message: 'Failed to initialize transaction'
      });
    }

    let paymentLink = null;
    const frontendBase = (process.env.FRONTEND_URL || 'https://kerma.cash').replace(/\/+$/, '');
    const redirectUrl = `${frontendBase}/dashboard?tab=wallet`;

    if (FLUTTERWAVE_SECRET && !FLUTTERWAVE_SECRET.startsWith('your_')) {
      try {
        const customerName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
        const flwRes = await axios.post(
          `${FLUTTERWAVE_BASE_URL}/payments`,
          {
            tx_ref: transaction.reference,
            amount,
            currency: 'NGN',
            redirect_url: redirectUrl,
            payment_options: method === 'ussd' ? 'ussd' : 'card',
            customer: {
              email: req.user.email,
              phonenumber: String(req.user.phone || '').replace(/\s+/g, ''),
              name: customerName
            },
            customizations: {
              title: 'Kerma',
              description: method === 'ussd' ? 'Wallet USSD Funding' : 'Wallet Card Funding',
              logo: `${frontendBase}/logo.jpg`
            }
          },
          {
            headers: {
              Authorization: `Bearer ${FLUTTERWAVE_SECRET}`,
              'Content-Type': 'application/json'
            },
            timeout: 15000
          }
        );

        if (flwRes.data?.status === 'success' && flwRes.data?.data?.link) {
          paymentLink = flwRes.data.data.link;
        } else {
          logger.warn('Checkout link generation returned non-success:', flwRes.data);
        }
      } catch (flwErr) {
        logger.error('Checkout initialization error:', flwErr.response?.data || flwErr.message);
        if (!process.env.FLUTTERWAVE_PUBLIC_KEY) {
          try {
            await supabase
              .from('transactions')
              .update({ status: 'failed', updated_at: new Date().toISOString() })
              .eq('id', transaction.id);
          } catch (_) {
            // Ignore cleanup failure
          }
          return res.status(503).json({
            success: false,
            message: 'Card & USSD checkout is temporarily unavailable. Please try bank transfer or try again shortly.'
          });
        }
      }
    }

    res.json({
      success: true,
      message: 'Payment initialized',
      transaction: {
        id: transaction.id,
        reference: transaction.reference,
        amount: transaction.amount
      },
      payment: {
        provider: 'flutterwave',
        txRef: transaction.reference,
        reference: transaction.reference,
        paymentLink,
        publicKey: process.env.FLUTTERWAVE_PUBLIC_KEY?.trim() || null
      }
    });
  } catch (error) {
    logger.error('Fund wallet error:', error.response?.data || error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to initialize payment'
    });
  }
});

// @route   POST /api/v1/wallet/fund/verify
// @desc    Verify a completed card/USSD wallet funding transaction and credit wallet idempotently
// @access  Private
router.post('/fund/verify', auth, [
  body('txRef').trim().notEmpty().withMessage('Transaction reference is required'),
  body('transactionId').optional({ nullable: true }).isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0]?.msg || 'Invalid verification payload' });
    }

    const { txRef, transactionId } = req.body;
    const { data: tx, error: txLookupErr } = await supabase
      .from('transactions')
      .select('*')
      .eq('reference', txRef)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (txLookupErr) throw txLookupErr;
    if (!tx || tx.type !== 'deposit' || tx.direction !== 'credit') {
      return res.status(404).json({ success: false, message: 'Deposit transaction not found' });
    }

    if (tx.status === 'completed') {
      return res.json({
        success: true,
        alreadyProcessed: true,
        amount: parseFloat(tx.amount),
        message: 'Wallet has already been credited for this payment.'
      });
    }

    if (!FLUTTERWAVE_SECRET || FLUTTERWAVE_SECRET.startsWith('your_')) {
      return res.status(503).json({ success: false, message: 'Payment verification is temporarily unavailable.' });
    }

    const verifyUrl = transactionId
      ? `${FLUTTERWAVE_BASE_URL}/transactions/${encodeURIComponent(String(transactionId))}/verify`
      : `${FLUTTERWAVE_BASE_URL}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`;

    const verified = await axios.get(verifyUrl, {
      headers: { Authorization: `Bearer ${FLUTTERWAVE_SECRET}` },
      timeout: 15000
    });

    const payment = verified.data?.data;
    if (
      verified.data?.status !== 'success' ||
      payment?.status !== 'successful' ||
      payment?.currency !== 'NGN' ||
      payment?.tx_ref !== tx.reference ||
      Number(payment?.amount) !== Number(tx.amount)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Payment could not be confirmed yet. If you were debited, your wallet will update automatically shortly.'
      });
    }

    const { data: result, error: rpcErr } = await supabase.rpc('execute_wallet_deposit', {
      p_user_id: req.user.id,
      p_amount: parseFloat(payment.amount),
      p_ref: tx.reference,
      p_provider_name: 'flutterwave',
      p_provider_ref: String(payment.id || tx.reference),
      p_auth_code: null
    });

    if (rpcErr || !result?.success) {
      throw rpcErr || new Error('Failed to credit wallet');
    }

    if (!result.already_processed) {
      await createNotification({
        user: req.user.id,
        type: 'transaction',
        title: 'Wallet Funded',
        message: `Your wallet has been credited with NGN ${parseFloat(payment.amount).toLocaleString()}`,
        relatedTo: { table: 'transactions', id: result.tx_id },
        channels: { inApp: true, email: true, sms: false }
      }).catch((err) => logger.warn('Fund verify notification error:', err.message));
    }

    res.json({
      success: true,
      alreadyProcessed: Boolean(result.already_processed),
      amount: parseFloat(payment.amount),
      message: `Successfully funded wallet with ₦${parseFloat(payment.amount).toLocaleString()}`
    });
  } catch (error) {
    logger.error('Verify wallet funding error:', error.response?.data || error.message);
    res.status(500).json({
      success: false,
      message: 'Could not verify payment status right now. Please refresh your balance shortly.'
    });
  }
});

// @route   POST /api/v1/wallet/sync-deposits
// @desc    Reconcile any uncredited successful transfers sent to the user's dedicated virtual account
// @access  Private
router.post('/sync-deposits', auth, async (req, res) => {
  try {
    if (!FLUTTERWAVE_SECRET || FLUTTERWAVE_SECRET.startsWith('your_')) {
      return res.json({ success: true, creditedCount: 0, totalCredited: 0 });
    }

    const { data: wallet } = await supabase
      .from('wallets')
      .select('id, virtual_account')
      .eq('user_id', req.user.id)
      .maybeSingle();

    const vaRef = wallet?.virtual_account?.reference;
    if (!vaRef || wallet?.virtual_account?.provider !== 'flutterwave') {
      return res.json({ success: true, creditedCount: 0, totalCredited: 0 });
    }

    const flwRes = await axios.get(`${FLUTTERWAVE_BASE_URL}/transactions`, {
      params: { tx_ref: vaRef, status: 'successful', currency: 'NGN' },
      headers: { Authorization: `Bearer ${FLUTTERWAVE_SECRET}` },
      timeout: 15000
    });

    const items = Array.isArray(flwRes.data?.data) ? flwRes.data.data : [];
    let creditedCount = 0;
    let totalCredited = 0;

    for (const payment of items) {
      if (
        payment?.status !== 'successful' ||
        payment?.currency !== 'NGN' ||
        payment?.tx_ref !== vaRef ||
        !payment?.id
      ) {
        continue;
      }

      const amount = Number(payment.amount);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const depositRef = `VA-DEP-${payment.id}`;
      const { data: existing } = await supabase
        .from('transactions')
        .select('id, status')
        .eq('reference', depositRef)
        .maybeSingle();

      if (existing?.status === 'completed') continue;

      if (!existing) {
        const { error: insertErr } = await supabase.from('transactions').insert({
          reference: depositRef,
          user_id: req.user.id,
          type: 'deposit',
          category: 'wallet',
          amount,
          currency: 'NGN',
          net_amount: amount,
          status: 'pending',
          direction: 'credit',
          payment_method: 'bank_transfer',
          description: 'Bank transfer to dedicated virtual account',
          provider: { name: 'flutterwave', reference: String(payment.id), txRef: vaRef, flwRef: payment.flw_ref || null }
        });
        if (insertErr && insertErr.code !== '23505') {
          logger.warn('Sync virtual account deposit insert warning:', insertErr.message);
          continue;
        }
      }

      const { data: result, error: rpcErr } = await supabase.rpc('execute_wallet_deposit', {
        p_user_id: req.user.id,
        p_amount: amount,
        p_ref: depositRef,
        p_provider_name: 'flutterwave',
        p_provider_ref: String(payment.id),
        p_auth_code: null
      });

      if (!rpcErr && result?.success && !result.already_processed) {
        creditedCount += 1;
        totalCredited += amount;
        await createNotification({
          user: req.user.id,
          type: 'transaction',
          title: 'Wallet Funded',
          message: `Your wallet has been credited with NGN ${amount.toLocaleString()}`,
          relatedTo: { table: 'transactions', id: result.tx_id },
          channels: { inApp: true, email: true, sms: false }
        }).catch(() => undefined);
      }
    }

    res.json({
      success: true,
      creditedCount,
      totalCredited,
      message: creditedCount > 0
        ? `Credited ${creditedCount} bank transfer(s) totaling ₦${totalCredited.toLocaleString()}`
        : 'All bank transfers are up to date.'
    });
  } catch (error) {
    logger.warn('Sync virtual account deposits warning:', error.response?.data || error.message);
    res.json({ success: true, creditedCount: 0, totalCredited: 0 });
  }
});

// @route   POST /api/v1/wallet/transfer
// @desc    Transfer money to another user (Atomic procedure call)
// @access  Private
router.post('/transfer', auth, [
  body('recipient').isString().trim().notEmpty().withMessage('Recipient is required'),
  body('amount').isFloat({ min: 100 }).withMessage('Minimum transfer is ₦100'),
  body('transactionPin').matches(/^\d{4}$/).withMessage('Enter a valid 4-digit PIN'),
  body('narration').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { recipient, amount, transactionPin, narration } = req.body;
    const numericAmount = Number(amount);

    const { data: platformSetting } = await supabase
      .from('operational_settings')
      .select('value')
      .eq('key', 'platform')
      .maybeSingle();
    const maxTransferAmount = Number(platformSetting?.value?.maxTransferAmount);
    if (Number.isFinite(maxTransferAmount) && maxTransferAmount > 0 && numericAmount > maxTransferAmount) {
      return res.status(400).json({
        success: false,
        message: `Transfer amount exceeds platform limit of ₦${maxTransferAmount.toLocaleString()}`
      });
    }

    // Verify transaction PIN with brute-force lockout protection
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const userProfile = {
      first_name: req.user.first_name || 'Nadi',
      last_name: req.user.last_name || 'User'
    };

    // Find sender's wallet
    const { data: senderWallet, error: walletErr } = await supabase
      .from('wallets')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    if (walletErr || !senderWallet) {
      return res.status(404).json({
        success: false,
        message: 'Wallet not found'
      });
    }

    // Check balance
    if (parseFloat(senderWallet.naira_balance) < amount) {
      return res.status(400).json({
        success: false,
        message: 'Insufficient balance'
      });
    }



    // Find recipient (by email, phone, or virtual account number)
    let recipientUser = null;
    const trimmedRecipient = recipient.trim();
    if (trimmedRecipient.includes('@')) {
      const { data } = await supabase.from('users').select('id, first_name, last_name, email').eq('email', trimmedRecipient.toLowerCase()).maybeSingle();
      recipientUser = data;
    } else {
      if (trimmedRecipient.startsWith('+') || /^\d+$/.test(trimmedRecipient)) {
        const { data } = await supabase.from('users').select('id, first_name, last_name, email').eq('phone', trimmedRecipient).maybeSingle();
        recipientUser = data;
      }
      if (!recipientUser) {
        // Fallback to virtual account number lookup (10-digit account numbers are also numeric)
        const { data: recipientWallet } = await supabase
          .from('wallets')
          .select('user_id')
          .eq('virtual_account->>accountNumber', trimmedRecipient)
          .maybeSingle();

        if (recipientWallet) {
          const { data } = await supabase.from('users').select('id, first_name, last_name, email').eq('id', recipientWallet.user_id).single();
          recipientUser = data;
        }
      }
    }

    if (!recipientUser) {
      return res.status(404).json({
        success: false,
        message: 'Recipient not found'
      });
    }

    if (recipientUser.id === req.user.id) {
      return res.status(400).json({
        success: false,
        message: 'Cannot transfer to yourself'
      });
    }

    // Generate references
    const senderReference = `TRF-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
    const recipientReference = `RCV-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Execute ATOMIC Postgres transfer function
    const { data: txResult, error: execError } = await supabase.rpc('execute_wallet_transfer', {
      p_sender_id: req.user.id,
      p_recipient_id: recipientUser.id,
      p_amount: amount,
      p_sender_ref: senderReference,
      p_recipient_ref: recipientReference,
      p_narration: narration || `Transfer to ${recipientUser.first_name} ${recipientUser.last_name}`
    });

    if (execError || !txResult?.success) {
      logger.error('Wallet transfer execution error:', execError);
      return res.status(400).json({
        success: false,
        message: execError ? execError.message : 'Transfer failed'
      });
    }



    const recipientName = `${recipientUser.first_name} ${recipientUser.last_name}`;
    const senderName = `${userProfile.first_name} ${userProfile.last_name}`;

    // Send notifications
    await createNotification({
      user: req.user.id,
      type: 'transaction',
      title: 'Transfer Successful',
      message: `You sent ₦${numericAmount.toLocaleString()} to ${recipientName}`,
      relatedTo: { table: 'transactions', id: txResult.sender_tx_id }
    }).catch(err => logger.error('Failed to notify sender:', err));

    await createNotification({
      user: recipientUser.id,
      type: 'transaction',
      title: 'Money Received',
      message: `You received ₦${numericAmount.toLocaleString()} from ${senderName}`,
      relatedTo: { table: 'transactions', id: txResult.recipient_tx_id }
    }).catch(err => logger.error('Failed to notify recipient:', err));

    res.json({
      success: true,
      message: 'Transfer successful',
      transaction: {
        id: txResult.sender_tx_id,
        reference: senderReference,
        amount,
        recipient: recipientName
      }
    });
  } catch (error) {
    logger.error('Transfer error:', error);
    res.status(500).json({
      success: false,
      message: 'Transfer failed'
    });
  }
});

// @route   POST /api/v1/wallet/withdraw
// @desc    Withdraw money to bank account (Atomic debit, Flutterwave transfer, and safety rollback)
// @access  Private
router.post('/withdraw', auth, [
  body('amount').isFloat({ min: 500 }).withMessage('Minimum withdrawal is ₦500'),
  body('bankCode').isString().trim().notEmpty(),
  body('accountNumber').matches(/^\d{10}$/),
  body('accountName').isString().trim().notEmpty(),
  body('transactionPin').matches(/^\d{4}$/).withMessage('Enter a valid 4-digit PIN')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { amount, bankCode, accountNumber, accountName, transactionPin } = req.body;
    if (!FLUTTERWAVE_SECRET) {
      return res.status(503).json({ success: false, message: 'Bank withdrawals are temporarily unavailable.' });
    }

    // Verify PIN with brute-force lockout protection
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }

    const reference = `WTH-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Execute atomic DB withdrawal initialization (covers balance check, locked FOR UPDATE and limits validations)
    const { data: txResult, error: dbErr } = await supabase.rpc('execute_wallet_withdrawal', {
      p_user_id: req.user.id,
      p_amount: amount,
      p_ref: reference,
      p_account_name: accountName,
      p_account_number: accountNumber,
      p_bank_code: bankCode
    });

    if (dbErr || !txResult?.success) {
      logger.error('DB withdrawal init failed:', dbErr);
      return res.status(400).json({
        success: false,
        message: dbErr ? dbErr.message : 'Withdrawal failed'
      });
    }

    const txId = txResult.tx_id;

    try {
      // Trigger Flutterwave transfer API
      const transferResponse = await axios.post(
        `${FLUTTERWAVE_BASE_URL}/transfers`,
        {
          account_bank: bankCode,
          account_number: accountNumber,
          amount: amount,
          narration: 'Kerma Wallet withdrawal',
          currency: 'NGN',
          reference: reference,
          debit_currency: 'NGN'
        },
        {
          headers: {
            Authorization: `Bearer ${FLUTTERWAVE_SECRET}`,
            'Content-Type': 'application/json'
          },
          timeout: 15000 // 15 seconds timeout
        }
      );

      if (transferResponse.data?.status === 'success' && transferResponse.data?.data?.id) {
        // Update transaction provider details
        const { error: providerSaveError } = await supabase
          .from('transactions')
          .update({
            provider: {
              name: 'flutterwave',
              reference: String(transferResponse.data.data.id)
            }
          })
          .eq('id', txId);
        if (providerSaveError) {
          logger.error(`Withdrawal provider reference save failed for ${txId}:`, providerSaveError);
          return res.status(202).json({ success: true, message: 'Withdrawal submitted; transaction is being reconciled.', transaction: { id: txId, reference, amount, status: 'pending' } });
        }

        res.json({
          success: true,
          message: 'Withdrawal initiated',
          transaction: {
            id: txId,
            reference,
            amount,
            status: 'pending'
          }
        });
      } else {
        throw new Error('Flutterwave returned failure status');
      }
    } catch (flwError) {
      logger.error('Flutterwave transfer error:', flwError.response?.data || flwError.message);

      // Check if we received a response from Flutterwave
      const hasResponse = !!flwError.response;
      const flwStatus = flwError.response?.status;
      const errorMessage = flwError.response?.data?.message || flwError.message || 'Payment gateway failed';

      // If it's an explicit client validation error, we can safely refund immediately
      if (hasResponse && flwStatus >= 400 && flwStatus < 500) {
        logger.info(`Refunding withdrawal ${txId} due to explicit Flutterwave rejection (${flwStatus})`);
        
        const refundResponse = await supabase.rpc('refund_wallet_withdrawal', {
          p_tx_id: txId,
          p_user_id: req.user.id,
          p_amount: amount,
          p_reason: errorMessage
        });

        const { data: refundResult, error: refundError } = refundResponse || {};
        if (refundError || refundResult?.success !== true) {
          logger.error('Withdrawal refund failed:', refundError || refundResult);
          return res.status(503).json({ success: false, message: 'Withdrawal rejected; refund is being reconciled. Contact support with the withdrawal reference.', reference });
        }
        return res.status(400).json({
          success: false,
          message: `Withdrawal failed: ${errorMessage}. Balance refunded.`
        });
      }

      // If there was no response (timeout) or server error, transaction state is uncertain.
      // Do NOT refund immediately. Keep it pending so that the webhook or verification script resolves it.
      logger.warn(`Keep withdrawal ${txId} in pending status due to uncertain transaction state (status: ${flwStatus || 'timeout'})`);

      res.json({
        success: true,
        message: 'Withdrawal is processing. We are verifying the transaction status with the bank.',
        transaction: {
          id: txId,
          reference,
          amount,
          status: 'pending'
        }
      });
    }
  } catch (error) {
    logger.error('Withdrawal error:', error);
    res.status(500).json({
      success: false,
      message: 'Withdrawal failed'
    });
  }
});

// @route   GET /api/v1/wallet/banks
// @desc    Get list of banks (cached for 24h)
// @access  Private
router.get('/banks', auth, async (req, res) => {
  try {
    if (cachedBanks && Date.now() < banksCacheExpiry) {
      return res.json({
        success: true,
        banks: cachedBanks
      });
    }

    const response = await axios.get(`${FLUTTERWAVE_BASE_URL}/banks/NG`, {
      headers: {
        Authorization: `Bearer ${FLUTTERWAVE_SECRET}`
      }
    });

    if (response.data.status === 'success' && Array.isArray(response.data.data)) {
      const banks = response.data.data.map(b => ({
        id: b.id,
        name: b.name,
        code: b.code
      }));

      if (banks.length === 0) {
        return res.status(503).json({ success: false, message: 'Bank list is temporarily unavailable.' });
      }
      cachedBanks = banks;
      banksCacheExpiry = Date.now() + 24 * 60 * 60 * 1000;

      res.json({
        success: true,
        banks
      });
    } else {
      res.status(400).json({
        success: false,
        message: 'Failed to fetch banks'
      });
    }
  } catch (error) {
    logger.error('Get banks error:', error.response?.data || error.message);
    res.status(503).json({
      success: false,
      message: 'Bank list is temporarily unavailable. Please try again later.'
    });
  }
});

// @route   POST /api/v1/wallet/verify-account
// @desc    Verify bank account
// @access  Private
router.post('/verify-account', auth, [
  body('bankCode').notEmpty(),
  body('accountNumber').matches(/^\d{10}$/).withMessage('Account number must be 10 digits')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }
    const { bankCode, accountNumber } = req.body;

    const response = await axios.post(
      `${FLUTTERWAVE_BASE_URL}/accounts/resolve`,
      {
        account_number: accountNumber,
        account_bank: bankCode
      },
      {
        headers: {
          Authorization: `Bearer ${FLUTTERWAVE_SECRET}`,
          'Content-Type': 'application/json'
        }
      }
    );

    if (response.data.status === 'success') {
      res.json({
        success: true,
        account: {
          number: response.data.data.account_number,
          name: response.data.data.account_name
        }
      });
    } else {
      res.status(400).json({
        success: false,
        message: 'Account verification failed'
      });
    }
  } catch (error) {
    logger.error('Verify account error:', error.response?.data || error.message);
    res.status(400).json({
      success: false,
      message: 'Invalid account details'
    });
  }
});

// @route   GET /api/v1/wallet/cards
// @desc    Get saved cards
// @access  Private
router.get('/cards', auth, async (req, res) => {
  try {
    const { data: wallet, error } = await supabase
      .from('wallets')
      .select('cards')
      .eq('user_id', req.user.id)
      .single();

    if (error) throw error;

    res.json({
      success: true,
      cards: wallet?.cards || []
    });
  } catch (error) {
    logger.error('Get cards error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get cards'
    });
  }
});

// @route   DELETE /api/v1/wallet/cards/:cardId
// @desc    Delete saved card
// @access  Private
router.delete('/cards/:cardId', auth, async (req, res) => {
  try {
    const { data: wallet, error } = await supabase
      .from('wallets')
      .select('id, cards')
      .eq('user_id', req.user.id)
      .single();

    if (error || !wallet) {
      return res.status(404).json({ success: false, message: 'Wallet not found' });
    }

    const updatedCards = (wallet.cards || []).filter(
      card => (card.id || card._id || '').toString() !== req.params.cardId
    );

    await supabase
      .from('wallets')
      .update({ cards: updatedCards })
      .eq('id', wallet.id);

    res.json({
      success: true,
      message: 'Card removed successfully'
    });
  } catch (error) {
    logger.error('Delete card error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to remove card'
    });
  }
});

module.exports = router;
