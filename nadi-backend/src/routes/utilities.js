const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');

const supabase = require('../utils/supabase');
const { auth } = require('../middleware/auth');
const { createNotification } = require('../services/notification');
const reloadly = require('../services/reloadly');
const flutterwaveBills = require('../services/flutterwaveBills');
const quidax = require('../services/quidax');
const logger = require('../utils/logger');
const { verifyUserTransactionPin } = require('../utils/pinGuard');

const SUPPORTED_CRYPTO_COINS = ['btc', 'eth', 'usdt', 'usdc', 'sol', 'bnb'];

function isDeterministicProviderRejection(err) {
  const status = err?.response?.status;
  return Boolean(err?.response && status >= 400 && status < 500);
}

async function debitUtilityWallet({
  userId,
  amount,
  paymentMethod = 'wallet',
  cryptoCoin = 'usdt',
  reference,
  type,
  description,
  metadata = {},
  details = {}
}) {
  const method = String(paymentMethod || 'wallet').toLowerCase();
  if (!['wallet', 'crypto'].includes(method)) {
    return { ok: false, status: 400, message: 'Invalid payment method' };
  }

  if (method === 'crypto') {
    const selectedCoin = String(cryptoCoin || '').toLowerCase();
    if (!SUPPORTED_CRYPTO_COINS.includes(selectedCoin)) {
      return { ok: false, status: 400, message: 'Unsupported crypto asset for bill payment' };
    }

    let rate = 0;
    try {
      const liveRates = await quidax.getLiveRates();
      rate = Number(liveRates?.[selectedCoin]);
    } catch (rateErr) {
      logger.error('Crypto rate lookup failed for utility payment:', rateErr.message);
      return { ok: false, status: 503, message: 'Crypto market rates are temporarily unavailable. Please try again.' };
    }

    if (!Number.isFinite(rate) || rate <= 0) {
      return { ok: false, status: 503, message: `Live NGN rate for ${selectedCoin.toUpperCase()} is currently unavailable.` };
    }

    const cryptoQty = Number((Number(amount) / rate).toFixed(8));
    if (!Number.isFinite(cryptoQty) || cryptoQty <= 0) {
      return { ok: false, status: 400, message: 'Calculated crypto amount is too small for this payment.' };
    }

    const { data: txResult, error: dbErr } = await supabase.rpc('execute_crypto_debit', {
      p_user_id: userId,
      p_symbol: selectedCoin,
      p_amount_crypto: cryptoQty,
      p_amount_naira: Number(amount),
      p_ref: reference,
      p_type: type,
      p_category: 'utility',
      p_description: description,
      p_metadata: { ...metadata, paymentMethod: 'crypto', cryptoCoin: selectedCoin, cryptoQty },
      p_details: details
    });

    if (dbErr || !txResult?.success) {
      logger.error('Crypto debit execution error:', dbErr);
      return { ok: false, status: 400, message: dbErr ? dbErr.message : 'Insufficient crypto balance' };
    }

    return { ok: true, txId: txResult.tx_id, paymentMethod: 'crypto', cryptoCoin: selectedCoin, cryptoQty };
  }

  const { data: txResult, error: dbErr } = await supabase.rpc('execute_wallet_debit', {
    p_user_id: userId,
    p_amount: amount,
    p_ref: reference,
    p_type: type,
    p_category: 'utility',
    p_description: description,
    p_metadata: metadata,
    p_details: details
  });

  if (dbErr || !txResult?.success) {
    logger.error('Wallet debit execution error:', dbErr);
    return { ok: false, status: 400, message: dbErr ? dbErr.message : 'Debit failed' };
  }

  return { ok: true, txId: txResult.tx_id, paymentMethod: 'wallet', cryptoCoin: null, cryptoQty: 0 };
}

async function refundUtilityWallet({ txId, userId, amount, paymentMethod, cryptoCoin, cryptoQty, reason }) {
  if (paymentMethod === 'crypto') {
    const { error: refundErr } = await supabase.rpc('refund_crypto_debit', {
      p_tx_id: txId,
      p_user_id: userId,
      p_symbol: cryptoCoin,
      p_amount_crypto: cryptoQty,
      p_reason: reason
    });
    return { ok: !refundErr, error: refundErr };
  }

  const { data: refundRes, error: refundErr } = await supabase.rpc('refund_wallet_debit', {
    p_tx_id: txId,
    p_user_id: userId,
    p_amount: amount,
    p_reason: reason
  });
  return { ok: !refundErr && Boolean(refundRes?.success), error: refundErr };
}

/**
 * Extract data bundle plans in NGN from a Reloadly operator object.
 * Reloadly's `fixedAmounts` / `fixedAmountsDescriptions` are in `senderCurrencyCode` (often USD,
 * e.g. 2.01 = $2.01 USD), whereas `localFixedAmounts` / `localFixedAmountsDescriptions` are in
 * `destinationCurrencyCode` (NGN, e.g. 3000 = ₦3,000).
 */
function extractDataPlans(operator) {
  const plans = [];
  if (!operator || typeof operator !== 'object') return plans;

  const localDesc = operator.localFixedAmountsDescriptions && typeof operator.localFixedAmountsDescriptions === 'object'
    ? Object.entries(operator.localFixedAmountsDescriptions)
    : [];

  if (localDesc.length > 0) {
    for (const [amountKey, description] of localDesc) {
      const ngn = parseFloat(amountKey);
      if (!Number.isFinite(ngn) || ngn <= 0) continue;
      plans.push({
        code: String(amountKey),
        name: String(description || `₦${Math.round(ngn).toLocaleString()} Data Plan`),
        price: Math.round(ngn),
        sendAmount: ngn,
        useLocalAmount: true,
        currency: operator.destinationCurrencyCode || 'NGN',
        validity: null
      });
    }
    return plans.sort((a, b) => a.price - b.price);
  }

  if (Array.isArray(operator.localFixedAmounts) && operator.localFixedAmounts.length > 0) {
    for (const rawAmt of operator.localFixedAmounts) {
      const ngn = parseFloat(rawAmt);
      if (!Number.isFinite(ngn) || ngn <= 0) continue;
      plans.push({
        code: String(rawAmt),
        name: `₦${Math.round(ngn).toLocaleString()} Data Plan`,
        price: Math.round(ngn),
        sendAmount: ngn,
        useLocalAmount: true,
        currency: operator.destinationCurrencyCode || 'NGN',
        validity: null
      });
    }
    return plans.sort((a, b) => a.price - b.price);
  }

  // Fallback: sender currency (typically USD) -> convert to NGN using operator.fx.rate
  const senderCurrency = String(operator.senderCurrencyCode || 'USD').toUpperCase();
  const destCurrency = String(operator.destinationCurrencyCode || 'NGN').toUpperCase();
  const rawFxRate = Number(operator.fx?.rate);
  const fxRate = senderCurrency === destCurrency
    ? 1
    : (Number.isFinite(rawFxRate) && rawFxRate > 1 ? rawFxRate : (Number(process.env.USD_NGN_FALLBACK_RATE) || 1600));

  const senderDesc = operator.fixedAmountsDescriptions && typeof operator.fixedAmountsDescriptions === 'object'
    ? Object.entries(operator.fixedAmountsDescriptions)
    : [];

  if (senderDesc.length > 0) {
    for (const [amountKey, description] of senderDesc) {
      const senderAmt = parseFloat(amountKey);
      if (!Number.isFinite(senderAmt) || senderAmt <= 0) continue;
      const ngnPrice = senderCurrency === destCurrency
        ? Math.round(senderAmt)
        : Math.ceil((senderAmt * fxRate) / 10) * 10;
      plans.push({
        code: String(amountKey),
        name: String(description || `₦${ngnPrice.toLocaleString()} Data Plan`),
        price: ngnPrice,
        sendAmount: senderAmt,
        useLocalAmount: senderCurrency === destCurrency,
        currency: destCurrency,
        validity: null
      });
    }
    return plans.sort((a, b) => a.price - b.price);
  }

  if (Array.isArray(operator.fixedAmounts) && operator.fixedAmounts.length > 0) {
    for (const rawAmt of operator.fixedAmounts) {
      const senderAmt = parseFloat(rawAmt);
      if (!Number.isFinite(senderAmt) || senderAmt <= 0) continue;
      const ngnPrice = senderCurrency === destCurrency
        ? Math.round(senderAmt)
        : Math.ceil((senderAmt * fxRate) / 10) * 10;
      plans.push({
        code: String(rawAmt),
        name: `₦${ngnPrice.toLocaleString()} Data Plan`,
        price: ngnPrice,
        sendAmount: senderAmt,
        useLocalAmount: senderCurrency === destCurrency,
        currency: destCurrency,
        validity: null
      });
    }
    return plans.sort((a, b) => a.price - b.price);
  }

  return plans;
}

// @route   GET /api/v1/utilities/categories
// @desc    Get utility categories
// @access  Private
router.get('/categories', auth, async (req, res) => {
  try {
    const categories = [
      { id: 'electricity', name: 'Electricity', icon: 'zap' },
      { id: 'water', name: 'Water', icon: 'droplet' },
      { id: 'cable', name: 'Cable TV', icon: 'tv' },
      { id: 'internet', name: 'Internet', icon: 'wifi' },
      { id: 'airtime', name: 'Airtime', icon: 'phone' },
      { id: 'data', name: 'Data Bundle', icon: 'smartphone' }
    ];

    res.json({
      success: true,
      categories
    });
  } catch (error) {
    logger.error('Get categories error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get categories'
    });
  }
});

// @route   GET /api/v1/utilities/providers
// @desc    Get utility providers by category
// @access  Private
router.get('/providers', auth, async (req, res) => {
  try {
    const { category } = req.query;

    if (!category || !['airtime', 'data', 'electricity', 'water', 'cable', 'internet'].includes(category)) {
      return res.status(400).json({
        success: false,
        message: 'Category is required'
      });
    }

    if (category === 'airtime' || category === 'data') {
      // Primary: Flutterwave Bills API (funded from single NGN Flutterwave wallet)
      if (flutterwaveBills.isConfigured()) {
        try {
          const flwList = category === 'data'
            ? await flutterwaveBills.getDataNetworks('NG')
            : await flutterwaveBills.getBillersByCategory('airtime', 'NG');
          if (flwList.length > 0) {
            return res.json({
              success: true,
              providers: flwList
            });
          }
        } catch (flwErr) {
          logger.warn(`Flutterwave ${category} providers fetch failed, falling back:`, flwErr.message);
        }
      }

      const operators = await reloadly.getOperators('NG');
      const providersList = operators
        .filter(op => category === 'data'
          ? (op.data === true || op.bundle === true || op.isData === true)
          : (op.airtime === true || (op.data !== true && op.bundle !== true && op.isData !== true)))
        .map(op => ({
          id: op.operatorId.toString(),
          name: op.name,
          code: op.operatorId.toString(),
          logoUrl: Array.isArray(op.logoUrls) && op.logoUrls.length > 0 ? op.logoUrls[0] : null,
          denominationType: op.denominationType || 'RANGE',
          minAmount: Number(op.localMinAmount) || 50,
          maxAmount: Number(op.localMaxAmount) || 50000,
          suggestedAmounts: Array.isArray(op.localFixedAmounts) && op.localFixedAmounts.length > 0
            ? op.localFixedAmounts
            : (op.senderCurrencyCode === 'NGN' && Array.isArray(op.suggestedAmounts) && op.suggestedAmounts.length > 0
              ? op.suggestedAmounts
              : [100, 200, 500, 1000, 2000, 5000]),
          currency: op.destinationCurrencyCode || 'NGN',
          isData: Boolean(op.data || op.bundle || op.isData)
        }));

      return res.json({
        success: true,
        providers: providersList
      });
    }

    // Utilities billers (electricity, water, cable, internet) — Flutterwave Bills API primary, Reloadly fallback
    if (flutterwaveBills.isConfigured()) {
      try {
        const flwProviders = await flutterwaveBills.getBillersByCategory(category, 'NG');
        if (flwProviders.length > 0) {
          return res.json({
            success: true,
            providers: flwProviders
          });
        }
      } catch (flwErr) {
        logger.warn(`Flutterwave billers fetch failed for ${category}, falling back:`, flwErr.message);
      }
    }

    const billers = await reloadly.getBillers('NG');
    let filteredBillers = [];

    if (category === 'electricity') {
      filteredBillers = billers.filter(b => b.type === 'ELECTRICITY_BILL_PAYMENT');
    } else if (category === 'water') {
      filteredBillers = billers.filter(b => b.type === 'WATER_BILL_PAYMENT');
    } else if (category === 'cable') {
      filteredBillers = billers.filter(b => b.type === 'TV_BILL_PAYMENT');
    } else if (category === 'internet') {
      filteredBillers = billers.filter(b => b.type === 'INTERNET_BILL_PAYMENT');
    }

    const providersList = filteredBillers.map(b => ({
      id: String(b.billerId || b.id),
      name: b.name,
      code: String(b.billerId || b.id),
      type: b.type || null,
      serviceType: b.serviceType || null,
      minAmount: Number(b.minLocalTransactionAmount) || 100,
      maxAmount: Number(b.maxLocalTransactionAmount) || 500000,
      fee: Number(b.localTransactionFee) || 0,
      currency: b.localTransactionCurrencyCode || 'NGN',
      requiresValidation: true
    }));

    res.json({
      success: true,
      providers: providersList
    });
  } catch (error) {
    logger.error('Get providers error:', error);
    res.status(503).json({
      success: false,
      message: 'Payment operators are temporarily unavailable. Check provider configuration or try again later.'
    });
  }
});

// @route   POST /api/v1/utilities/validate-meter
// @desc    Validate electricity meter or utility account
// @access  Private
router.post('/validate-meter', auth, [
  body('provider').notEmpty().withMessage('Provider is required'),
  body('meterNumber').notEmpty().withMessage('Meter/Account number is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { provider, meterNumber } = req.body;
    const providerStr = String(provider || '').trim();

    if (flutterwaveBills.parseFlwProviderId(providerStr)) {
      const verified = await flutterwaveBills.validateCustomer({
        providerId: providerStr,
        customer: meterNumber
      });
      return res.json({
        success: true,
        customer: {
          name: verified.name,
          address: verified.address,
          meterNumber,
          customerReference: verified.customerReference
        }
      });
    }

    if (!/^\d+$/.test(providerStr)) {
      return res.status(400).json({ success: false, message: 'Invalid provider ID' });
    }

    const response = await reloadly.validateBillerAccount({
      billerId: parseInt(providerStr, 10),
      accountNumber: meterNumber
    });

    const customerName = response.subscriberName || response.name || response.customerName || response.subscriber?.name || 'Valued Customer';

    res.json({
      success: true,
      customer: {
        name: customerName,
        address: response.address || 'N/A',
        meterNumber: meterNumber,
        customerReference: meterNumber
      }
    });
  } catch (error) {
    logger.error('Validate meter error:', error);
    res.status(400).json({
      success: false,
      message: error.message || 'Account validation failed'
    });
  }
});

// @route   POST /api/v1/utilities/pay
// @desc    Pay utility bill
// @access  Private
router.post('/pay', auth, [
  body('category').notEmpty().withMessage('Category is required'),
  body('provider').notEmpty().withMessage('Provider (biller ID) is required'),
  body('customerReference').notEmpty().withMessage('Customer reference is required'),
  body('amount').isFloat({ min: 100 }).withMessage('Minimum amount is ₦100')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { category, provider, customerReference, amount, metadata = {}, transactionPin, paymentMethod = 'wallet', cryptoCoin = 'usdt' } = req.body;
    const providerStr = String(provider || '').trim();
    const isFlutterwaveBiller = Boolean(flutterwaveBills.parseFlwProviderId(providerStr));

    if (!isFlutterwaveBiller && !/^\d+$/.test(providerStr)) {
      return res.status(400).json({ success: false, message: 'Invalid provider ID' });
    }
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const safeMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? { accountName: typeof metadata.accountName === 'string' ? metadata.accountName.slice(0, 120) : undefined }
      : {};
    const reference = `UTL-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Get Biller details to find name for description
    let providerName = 'Utility';
    try {
      if (isFlutterwaveBiller) {
        const flwBiller = await flutterwaveBills.findBillerByProviderId(providerStr, category);
        if (flwBiller) providerName = flwBiller.name;
      } else {
        const billers = await reloadly.getBillers('NG');
        const biller = billers.find(b => String(b.billerId || b.id) === providerStr);
        if (biller) {
          providerName = biller.name;
        }
      }
    } catch (e) {
      logger.warn('Failed to fetch billers list for description mapping');
    }

    // Execute atomic DB wallet debit (Naira or Crypto) and transaction insertion
    const debit = await debitUtilityWallet({
      userId: req.user.id,
      amount,
      paymentMethod,
      cryptoCoin,
      reference,
      type: 'utility_payment',
      description: `${providerName} ${category} payment`,
      metadata: safeMetadata,
      details: {
        provider,
        serviceType: category,
        customerReference
      }
    });

    if (!debit.ok) {
      return res.status(debit.status || 400).json({
        success: false,
        message: debit.message || 'Debit failed'
      });
    }

    const txId = debit.txId;

    try {
      let token = null;
      if (isFlutterwaveBiller) {
        const flwResponse = await flutterwaveBills.payBill({
          providerId: providerStr,
          category,
          customer: customerReference,
          amount,
          reference
        });
        token = flwResponse.token || null;
      } else {
        const reloadlyResponse = await reloadly.payBill({
          billerId: parseInt(providerStr, 10),
          amount,
          accountNumber: customerReference,
          referenceId: reference
        });
        token = reloadlyResponse.token || reloadlyResponse.pinCode || null;
      }
      const { error: completionError } = await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString(),
          utility_details: {
            provider,
            serviceType: category,
            customerReference,
            token
          }
        })
        .eq('id', txId);
      if (completionError) {
        logger.error(`Utility completion update failed for ${txId}:`, completionError);
        return res.status(202).json({ success: true, message: 'Provider accepted the payment; transaction is being reconciled.', transaction: { id: txId, reference, amount, status: 'pending' } });
      }

      // Create notification
      const paidSummary = debit.paymentMethod === 'crypto'
        ? `${debit.cryptoQty} ${debit.cryptoCoin.toUpperCase()} (₦${Number(amount).toLocaleString()})`
        : `₦${Number(amount).toLocaleString()}`;
      await createNotification({
        user_id: req.user.id,
        type: 'transaction',
        title: 'Payment Successful',
        message: `Your ${providerName} payment of ${paidSummary} was successful`,
        related_to: { table: 'transactions', id: txId }
      }).catch(err => logger.error('Failed to create notification:', err));

      res.json({
        success: true,
        message: 'Payment successful',
        transaction: {
          id: txId,
          reference: reference,
          amount,
          token,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty
        }
      });
    } catch (reloadlyError) {
      logger.error('Bill payment error:', reloadlyError.message);

      if (isDeterministicProviderRejection(reloadlyError)) {
        const refund = await refundUtilityWallet({
          txId,
          userId: req.user.id,
          amount,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty,
          reason: reloadlyError.message || 'Payment gateway rejected request'
        });
        if (!refund.ok) {
          logger.error(`Failed to refund utility debit ${txId}:`, refund.error);
          return res.status(503).json({ success: false, message: 'Payment rejected; refund is being reconciled. Contact support with the reference.', reference });
        }
        return res.status(400).json({
          success: false,
          message: debit.paymentMethod === 'crypto'
            ? `Payment rejected by provider. ${debit.cryptoQty} ${debit.cryptoCoin.toUpperCase()} refunded to your crypto wallet.`
            : 'Payment rejected by provider. Wallet refunded.'
        });
      }

      logger.warn(`Keeping utility payment ${txId} pending due to uncertain provider state`);
      return res.status(202).json({
        success: true,
        message: `Payment status is pending verification. Contact support with reference ${reference} if it does not update.`,
        transaction: { id: txId, reference, amount, status: 'pending' }
      });
    }
  } catch (error) {
    logger.error('Utility payment error:', error);
    res.status(500).json({
      success: false,
      message: 'Payment failed'
    });
  }
});

// @route   POST /api/v1/utilities/airtime
// @desc    Buy airtime
// @access  Private
router.post('/airtime', auth, [
  body('network').notEmpty().withMessage('Network (operator ID) is required'),
  body('phoneNumber').notEmpty().withMessage('Phone number is required'),
  body('amount').isFloat({ min: 50 }).withMessage('Minimum airtime is ₦50')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { network, phoneNumber, amount, transactionPin, paymentMethod = 'wallet', cryptoCoin = 'usdt' } = req.body;
    const networkStr = String(network || '').trim();
    const isFlwAirtime = Boolean(flutterwaveBills.parseFlwProviderId(networkStr));
    if (!isFlwAirtime && !/^\d+$/.test(networkStr)) {
      return res.status(400).json({ success: false, message: 'Invalid network operator ID' });
    }
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const reference = `AIR-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Execute atomic DB wallet debit (Naira or Crypto) and transaction insertion
    const debit = await debitUtilityWallet({
      userId: req.user.id,
      amount,
      paymentMethod,
      cryptoCoin,
      reference,
      type: 'airtime',
      description: `Airtime purchase for ${phoneNumber}`,
      metadata: {},
      details: {
        operatorId: networkStr,
        phoneNumber,
        provider: isFlwAirtime ? 'flutterwave' : 'reloadly'
      }
    });

    if (!debit.ok) {
      return res.status(debit.status || 400).json({
        success: false,
        message: debit.message || 'Debit failed'
      });
    }

    const txId = debit.txId;

    try {
      if (isFlwAirtime) {
        await flutterwaveBills.payBill({
          providerId: networkStr,
          category: 'airtime',
          customer: flutterwaveBills.formatNigeriaPhone(phoneNumber),
          amount,
          reference
        });
      } else {
        await reloadly.sendTopup({
          operatorId: parseInt(networkStr, 10),
          amount,
          phoneNumber,
          customIdentifier: reference
        });
      }

      // Update transaction status to completed
      const { error: completionError } = await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString()
        })
        .eq('id', txId);
      if (completionError) {
        logger.error(`Airtime completion update failed for ${txId}:`, completionError);
        return res.status(202).json({ success: true, message: 'Provider accepted the airtime purchase; transaction is being reconciled.', transaction: { id: txId, reference, amount, status: 'pending' } });
      }

      // Create notification
      const paidSummary = debit.paymentMethod === 'crypto'
        ? `${debit.cryptoQty} ${debit.cryptoCoin.toUpperCase()} (₦${Number(amount).toLocaleString()})`
        : `₦${Number(amount).toLocaleString()}`;
      await createNotification({
        user_id: req.user.id,
        type: 'transaction',
        title: 'Airtime Purchased',
        message: `Your ${paidSummary} airtime purchase for ${phoneNumber} was successful`,
        related_to: { table: 'transactions', id: txId }
      }).catch(err => logger.error('Failed to create notification:', err));

      res.json({
        success: true,
        message: 'Airtime purchased successfully',
        transaction: {
          id: txId,
          reference: reference,
          amount,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty
        }
      });
    } catch (reloadlyError) {
      logger.error('Airtime provider error:', reloadlyError.message);

      if (isDeterministicProviderRejection(reloadlyError)) {
        const refund = await refundUtilityWallet({
          txId,
          userId: req.user.id,
          amount,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty,
          reason: reloadlyError.message || 'Payment gateway rejected request'
        });
        if (!refund.ok) {
          logger.error(`Failed to refund airtime debit ${txId}:`, refund.error);
          return res.status(503).json({ success: false, message: 'Airtime rejected; refund is being reconciled. Contact support with the reference.', reference });
        }
        return res.status(400).json({
          success: false,
          message: debit.paymentMethod === 'crypto'
            ? `Airtime purchase rejected by provider. ${debit.cryptoQty} ${debit.cryptoCoin.toUpperCase()} refunded to your crypto wallet.`
            : 'Airtime purchase rejected by provider. Wallet refunded.'
        });
      }

      logger.warn(`Keeping airtime purchase ${txId} pending due to uncertain provider state`);
      return res.status(202).json({
        success: true,
        message: `Airtime status is pending verification. Contact support with reference ${reference} if it does not update.`,
        transaction: { id: txId, reference, amount, status: 'pending' }
      });
    }
  } catch (error) {
    logger.error('Airtime purchase error:', error);
    res.status(500).json({
      success: false,
      message: 'Purchase failed'
    });
  }
});

// @route   GET /api/v1/utilities/data-plans
// @desc    Get data plans
// @access  Private
router.get('/data-plans', auth, async (req, res) => {
  try {
    const { network } = req.query;
    const networkStr = String(network || '').trim();

    if (networkStr.startsWith('flw-data:')) {
      const plans = await flutterwaveBills.getDataPlansByNetwork(networkStr, 'NG');
      return res.json({
        success: true,
        plans
      });
    }

    if (!networkStr || !/^\d+$/.test(networkStr)) {
      return res.status(400).json({
        success: false,
        message: 'Valid network operator ID is required'
      });
    }

    const operator = await reloadly.getOperatorById(networkStr);
    const plans = extractDataPlans(operator).map(({ code, name, price, validity, currency }) => ({
      code,
      name,
      price,
      currency,
      validity
    }));

    res.json({
      success: true,
      plans
    });
  } catch (error) {
    logger.error('Get data plans error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch data plans'
    });
  }
});

// @route   POST /api/v1/utilities/data
// @desc    Buy data bundle
// @access  Private
router.post('/data', auth, [
  body('network').notEmpty().withMessage('Network (operator ID) is required'),
  body('phoneNumber').notEmpty().withMessage('Phone number is required'),
  body('planCode').notEmpty().withMessage('Plan code (amount) is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    const { network, phoneNumber, planCode, transactionPin, paymentMethod = 'wallet', cryptoCoin = 'usdt' } = req.body;
    const networkStr = String(network || '').trim();
    const planKey = String(planCode || '').trim();
    const isFlwData = networkStr.startsWith('flw-data:') || Boolean(flutterwaveBills.parseFlwProviderId(planKey));

    if (!isFlwData && !/^\d+$/.test(networkStr)) {
      return res.status(400).json({ success: false, message: 'Invalid network operator ID' });
    }
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }

    let amount = 0;
    let planName = '';
    let reloadlyPlan = null;

    if (isFlwData) {
      const biller = await flutterwaveBills.findBillerByProviderId(planKey, 'data');
      if (!biller || !Number(biller.fixedAmount)) {
        return res.status(400).json({ success: false, message: 'Selected data plan is unavailable' });
      }
      amount = Number(biller.fixedAmount);
      planName = biller.name || `₦${amount.toLocaleString()} Data Plan`;
    } else {
      const operator = await reloadly.getOperatorById(networkStr);
      const availablePlans = extractDataPlans(operator);
      reloadlyPlan = availablePlans.find((p) => String(p.code) === planKey);
      if (!reloadlyPlan) {
        return res.status(400).json({ success: false, message: 'Invalid plan code' });
      }
      amount = Number(reloadlyPlan.price);
      planName = reloadlyPlan.name || `₦${amount.toLocaleString()} Data Plan`;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid plan amount' });
    }
    const reference = `DAT-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // Execute atomic DB wallet debit (Naira or Crypto) and transaction insertion
    const debit = await debitUtilityWallet({
      userId: req.user.id,
      amount,
      paymentMethod,
      cryptoCoin,
      reference,
      type: 'data',
      description: `Data purchase for ${phoneNumber} (${planName})`,
      metadata: {},
      details: {
        operatorId: networkStr,
        phoneNumber,
        planCode: planKey,
        planName,
        provider: isFlwData ? 'flutterwave' : 'reloadly'
      }
    });

    if (!debit.ok) {
      return res.status(debit.status || 400).json({
        success: false,
        message: debit.message || 'Debit failed'
      });
    }

    const txId = debit.txId;

    try {
      if (isFlwData) {
        await flutterwaveBills.payBill({
          providerId: planKey,
          category: 'data',
          customer: flutterwaveBills.formatNigeriaPhone(phoneNumber),
          amount,
          reference
        });
      } else {
        await reloadly.sendTopup({
          operatorId: parseInt(networkStr, 10),
          amount: reloadlyPlan.sendAmount,
          useLocalAmount: reloadlyPlan.useLocalAmount,
          phoneNumber,
          customIdentifier: reference
        });
      }

      // Update transaction status to completed
      const { error: completionError } = await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString()
        })
        .eq('id', txId);
      if (completionError) {
        logger.error(`Data completion update failed for ${txId}:`, completionError);
        return res.status(202).json({ success: true, message: 'Provider accepted the data purchase; transaction is being reconciled.', transaction: { id: txId, reference, amount, status: 'pending' } });
      }

      // Create notification
      await createNotification({
        user_id: req.user.id,
        type: 'transaction',
        title: 'Data Purchased',
        message: `Your ${planName} data purchase for ${phoneNumber} was successful`,
        related_to: { table: 'transactions', id: txId }
      }).catch(err => logger.error('Failed to create notification:', err));

      res.json({
        success: true,
        message: 'Data bundle purchased successfully',
        transaction: {
          id: txId,
          reference: reference,
          amount,
          plan: planName,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty
        }
      });
    } catch (reloadlyError) {
      logger.error('Data provider error:', reloadlyError.message);

      if (isDeterministicProviderRejection(reloadlyError)) {
        const refund = await refundUtilityWallet({
          txId,
          userId: req.user.id,
          amount,
          paymentMethod: debit.paymentMethod,
          cryptoCoin: debit.cryptoCoin,
          cryptoQty: debit.cryptoQty,
          reason: reloadlyError.message || 'Payment gateway rejected request'
        });
        if (!refund.ok) {
          logger.error(`Failed to refund data debit ${txId}:`, refund.error);
          return res.status(503).json({ success: false, message: 'Data purchase rejected; refund is being reconciled. Contact support with the reference.', reference });
        }
        return res.status(400).json({
          success: false,
          message: debit.paymentMethod === 'crypto'
            ? `Data purchase rejected by provider. ${debit.cryptoQty} ${debit.cryptoCoin.toUpperCase()} refunded to your crypto wallet.`
            : 'Data purchase rejected by provider. Wallet refunded.'
        });
      }

      logger.warn(`Keeping data purchase ${txId} pending due to uncertain provider state`);
      return res.status(202).json({
        success: true,
        message: `Data purchase status is pending verification. Contact support with reference ${reference} if it does not update.`,
        transaction: { id: txId, reference, amount, status: 'pending' }
      });
    }
  } catch (error) {
    logger.error('Data purchase error:', error);
    res.status(500).json({
      success: false,
      message: 'Purchase failed'
    });
  }
});

// @route   GET /api/v1/utilities/history
// @desc    Get authenticated user's utility transaction history
// @access  Private
router.get('/history', auth, async (req, res) => {
  try {
    const { data: transactions, error } = await supabase
      .from('transactions')
      .select('*')
      .eq('user_id', req.user.id)
      .eq('category', 'utility')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) throw error;

    res.json({ success: true, transactions: transactions || [] });
  } catch (error) {
    logger.error('Utility history error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch utility history' });
  }
});

module.exports = router;
