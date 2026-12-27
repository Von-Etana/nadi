const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');

const { auth } = require('../middleware/auth');
const logger = require('../utils/logger');
const supabase = require('../utils/supabase');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { createNotification } = require('../services/notification');
const virtualCards = require('../services/virtualCards');

function ref(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
}

function maskPan(pan) {
  const clean = String(pan || '').replace(/\s+/g, '');
  if (clean.length < 8) return '•••• •••• •••• ••••';
  return `${clean.slice(0, 4)} •••• •••• ${clean.slice(-4)}`;
}

// @route   GET /api/v1/cards/config
router.get('/config', auth, async (req, res) => {
  try {
    const [settings, walletRes] = await Promise.all([
      virtualCards.getCardSettings(),
      supabase.from('wallets').select('naira_balance').eq('user_id', req.user.id).maybeSingle()
    ]);

    res.json({
      success: true,
      config: settings,
      nairaBalance: Number(walletRes.data?.naira_balance || 0)
    });
  } catch (error) {
    logger.error('Get cards config error:', error);
    res.status(500).json({ success: false, message: 'Failed to load card settings' });
  }
});

// @route   GET /api/v1/cards
router.get('/', auth, async (req, res) => {
  try {
    const { data: cards, error } = await supabase
      .from('virtual_cards')
      .select('*')
      .eq('user_id', req.user.id)
      .neq('status', 'terminated')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, cards: cards || [] });
  } catch (error) {
    logger.error('Get virtual cards error:', error);
    res.status(500).json({ success: false, message: 'Failed to load virtual cards' });
  }
});

// @route   POST /api/v1/cards
router.post(
  '/',
  auth,
  [
    body('currency').isIn(['USD', 'NGN']).withMessage('Currency must be USD or NGN'),
    body('amount').isFloat({ gt: 0 }).withMessage('Initial funding amount must be positive'),
    body('label').optional().isString().isLength({ max: 60 }),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0].msg });
    }

    try {
      const settings = await virtualCards.getCardSettings();
      if (!settings.enabled) {
        return res.status(503).json({ success: false, message: 'Virtual card creation is currently paused.' });
      }
      if (settings.requireKyc && req.user.kyc_status !== 'verified') {
        return res.status(403).json({ success: false, message: 'Complete KYC verification in Settings before creating a virtual card.' });
      }

      const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinCheck.ok && !pinCheck.valid) {
        return res.status(pinCheck.status || 401).json({ success: false, message: pinCheck.message || 'Invalid transaction PIN' });
      }

      const { count } = await supabase
        .from('virtual_cards')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', req.user.id)
        .neq('status', 'terminated');

      if ((count || 0) >= settings.maxCardsPerUser) {
        return res.status(400).json({ success: false, message: `You can have at most ${settings.maxCardsPerUser} active virtual cards.` });
      }

      const currency = req.body.currency;
      const amount = Number(req.body.amount);
      if (currency === 'USD' && (amount < settings.minFundUsd || amount > settings.maxFundUsd)) {
        return res.status(400).json({ success: false, message: `USD card initial funding must be between $${settings.minFundUsd} and $${settings.maxFundUsd}.` });
      }
      if (currency === 'NGN' && (amount < settings.minFundNgn || amount > settings.maxFundNgn)) {
        return res.status(400).json({ success: false, message: `NGN card initial funding must be between ₦${settings.minFundNgn.toLocaleString()} and ₦${settings.maxFundNgn.toLocaleString()}.` });
      }

      const charge = virtualCards.calculateNgnCharge({ amount, currency, includeCreationFee: true, settings });
      const reference = ref('VCRD');

      const { data: debitRes, error: debitErr } = await supabase.rpc('execute_wallet_debit', {
        p_user_id: req.user.id,
        p_amount: charge.totalNgn,
        p_ref: reference,
        p_type: 'card_creation',
        p_category: 'card',
        p_description: `Create ${currency} Virtual Card (${currency} ${amount} + fee)`,
        p_metadata: { currency, amount, feeNgn: charge.feeNgn },
        p_details: {}
      });

      if (debitErr || !debitRes?.success) {
        return res.status(400).json({ success: false, message: debitErr?.message || 'Insufficient Naira wallet balance' });
      }

      const txId = debitRes.tx_id;
      const billingName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Kerma Customer';

      try {
        const providerCard = await virtualCards.createProviderCard({
          currency,
          amount,
          billingName,
          email: req.user.email,
          phone: req.user.phone,
          address: req.user.address
        });

        const pan = providerCard.card_pan || '';
        const { data: savedCard, error: saveErr } = await supabase
          .from('virtual_cards')
          .insert({
            user_id: req.user.id,
            provider: 'flutterwave',
            provider_card_id: String(providerCard.id),
            currency: providerCard.currency || currency,
            card_brand: providerCard.card_type || 'Mastercard',
            card_label: String(req.body.label || `Kerma ${currency} Card`).trim(),
            masked_pan: providerCard.masked_pan || maskPan(pan),
            last4: pan ? String(pan).slice(-4) : String(providerCard.masked_pan || '').slice(-4),
            expiration: providerCard.expiration || '',
            balance: Number(providerCard.amount ?? amount),
            status: 'active',
            billing_name: providerCard.name_on_card || billingName
          })
          .select()
          .single();

        if (saveErr) throw saveErr;

        await supabase
          .from('transactions')
          .update({ status: 'completed', completed_at: new Date().toISOString() })
          .eq('id', txId);

        void createNotification(req.user.id, {
          type: 'card',
          title: 'Virtual Card Created',
          message: `Your new ${currency} virtual debit card ending in ${savedCard.last4} is ready to use!`,
          channels: { inApp: true, email: true, sms: false, push: true }
        });

        res.status(201).json({ success: true, message: 'Virtual card created successfully!', card: savedCard });
      } catch (providerErr) {
        logger.error('Virtual card provider creation error:', providerErr.response?.data || providerErr.message);
        await supabase.rpc('refund_wallet_debit', {
          p_tx_id: txId,
          p_user_id: req.user.id,
          p_amount: charge.totalNgn,
          p_reason: providerErr.response?.data?.message || providerErr.message || 'Card creation failed'
        });
        return res.status(400).json({
          success: false,
          message: providerErr.response?.data?.message || providerErr.message || 'Could not create virtual card. Your wallet was refunded.'
        });
      }
    } catch (error) {
      logger.error('Create virtual card error:', error);
      res.status(500).json({ success: false, message: 'Failed to create virtual card' });
    }
  }
);

// @route   POST /api/v1/cards/:id/reveal (PIN-protected live PAN + CVV lookup)
router.post('/:id/reveal', auth, [body('transactionPin').isString().notEmpty()], async (req, res) => {
  try {
    const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
    if (!pinCheck.ok && !pinCheck.valid) {
      return res.status(pinCheck.status || 401).json({ success: false, message: pinCheck.message || 'Invalid transaction PIN' });
    }

    const { data: card } = await supabase
      .from('virtual_cards')
      .select('*')
      .eq('id', req.params.id)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (!card || card.status === 'terminated') {
      return res.status(404).json({ success: false, message: 'Virtual card not found' });
    }

    const live = await virtualCards.getProviderCard(card.provider_card_id);
    const liveBalance = Number(live.amount ?? card.balance);
    if (Number.isFinite(liveBalance) && liveBalance !== Number(card.balance)) {
      await supabase.from('virtual_cards').update({ balance: liveBalance, updated_at: new Date().toISOString() }).eq('id', card.id);
    }

    res.json({
      success: true,
      details: {
        cardPan: live.card_pan,
        cvv: live.cvv,
        expiration: live.expiration || card.expiration,
        nameOnCard: live.name_on_card || card.billing_name,
        balance: liveBalance,
        currency: live.currency || card.currency,
        billingAddress: {
          address: live.address_1 || '12 Marina Street',
          city: live.city || 'Lagos',
          state: live.state || 'LA',
          zipCode: live.zip_code || '100001'
        }
      }
    });
  } catch (error) {
    logger.error('Reveal virtual card error:', error.response?.data || error.message);
    res.status(400).json({ success: false, message: error.response?.data?.message || 'Unable to retrieve card details right now' });
  }
});

// @route   POST /api/v1/cards/:id/fund
router.post(
  '/:id/fund',
  auth,
  [
    body('amount').isFloat({ gt: 0 }).withMessage('Funding amount must be positive'),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: errors.array()[0].msg });

    try {
      const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinCheck.ok && !pinCheck.valid) {
        return res.status(pinCheck.status || 401).json({ success: false, message: pinCheck.message || 'Invalid transaction PIN' });
      }

      const { data: card } = await supabase
        .from('virtual_cards')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.user.id)
        .maybeSingle();

      if (!card || card.status !== 'active') {
        return res.status(400).json({ success: false, message: 'Only active cards can be funded' });
      }

      const settings = await virtualCards.getCardSettings();
      const amount = Number(req.body.amount);
      const charge = virtualCards.calculateNgnCharge({ amount, currency: card.currency, includeCreationFee: false, settings });
      const reference = ref('VCRF');

      const { data: debitRes, error: debitErr } = await supabase.rpc('execute_wallet_debit', {
        p_user_id: req.user.id,
        p_amount: charge.totalNgn,
        p_ref: reference,
        p_type: 'card_funding',
        p_category: 'card',
        p_description: `Fund ${card.currency} Card ••••${card.last4} (${card.currency} ${amount})`,
        p_metadata: { cardId: card.id, amount, currency: card.currency },
        p_details: {}
      });

      if (debitErr || !debitRes?.success) {
        return res.status(400).json({ success: false, message: debitErr?.message || 'Insufficient Naira wallet balance' });
      }

      try {
        await virtualCards.fundProviderCard(card.provider_card_id, amount, 'NGN');
        const nextBalance = Math.round((Number(card.balance || 0) + amount) * 100) / 100;
        const { data: updated } = await supabase
          .from('virtual_cards')
          .update({ balance: nextBalance, updated_at: new Date().toISOString() })
          .eq('id', card.id)
          .select()
          .single();

        await supabase.from('transactions').update({ status: 'completed', completed_at: new Date().toISOString() }).eq('id', debitRes.tx_id);
        res.json({ success: true, message: `Card funded with ${card.currency} ${amount.toLocaleString()}`, card: updated });
      } catch (providerErr) {
        await supabase.rpc('refund_wallet_debit', {
          p_tx_id: debitRes.tx_id,
          p_user_id: req.user.id,
          p_amount: charge.totalNgn,
          p_reason: providerErr.response?.data?.message || providerErr.message || 'Card funding failed'
        });
        return res.status(400).json({ success: false, message: providerErr.response?.data?.message || 'Card funding failed. Wallet refunded.' });
      }
    } catch (error) {
      logger.error('Fund virtual card error:', error);
      res.status(500).json({ success: false, message: 'Failed to fund virtual card' });
    }
  }
);

// @route   POST /api/v1/cards/:id/withdraw
router.post(
  '/:id/withdraw',
  auth,
  [
    body('amount').isFloat({ gt: 0 }).withMessage('Withdrawal amount must be positive'),
    body('transactionPin').isString().notEmpty().withMessage('Transaction PIN is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: errors.array()[0].msg });

    try {
      const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
      if (!pinCheck.ok && !pinCheck.valid) {
        return res.status(pinCheck.status || 401).json({ success: false, message: pinCheck.message || 'Invalid transaction PIN' });
      }

      const { data: card } = await supabase
        .from('virtual_cards')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', req.user.id)
        .maybeSingle();

      if (!card || card.status === 'terminated') {
        return res.status(404).json({ success: false, message: 'Card not found' });
      }

      const amount = Number(req.body.amount);
      if (amount > Number(card.balance || 0)) {
        return res.status(400).json({ success: false, message: 'Insufficient card balance' });
      }

      await virtualCards.withdrawProviderCard(card.provider_card_id, amount);

      const settings = await virtualCards.getCardSettings();
      const creditNgn = virtualCards.calculateNgnPayout({ amount, currency: card.currency, settings });
      const reference = ref('VCRW');

      await supabase.rpc('execute_wallet_credit', {
        p_user_id: req.user.id,
        p_amount: creditNgn,
        p_ref: reference,
        p_type: 'card_withdrawal',
        p_category: 'card',
        p_description: `Withdraw ${card.currency} ${amount} from Card ••••${card.last4}`
      });

      const nextBalance = Math.max(0, Math.round((Number(card.balance || 0) - amount) * 100) / 100);
      const { data: updated } = await supabase
        .from('virtual_cards')
        .update({ balance: nextBalance, updated_at: new Date().toISOString() })
        .eq('id', card.id)
        .select()
        .single();

      res.json({ success: true, message: `Withdrew ₦${creditNgn.toLocaleString()} to your Naira wallet`, card: updated });
    } catch (error) {
      logger.error('Withdraw virtual card error:', error.response?.data || error.message);
      res.status(400).json({ success: false, message: error.response?.data?.message || error.message || 'Failed to withdraw from card' });
    }
  }
);

// @route   POST /api/v1/cards/:id/freeze & /unfreeze
router.post('/:id/freeze', auth, async (req, res) => {
  try {
    const { data: card } = await supabase.from('virtual_cards').select('*').eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
    if (!card || card.status !== 'active') return res.status(400).json({ success: false, message: 'Card cannot be frozen' });
    await virtualCards.setProviderCardStatus(card.provider_card_id, 'block');
    const { data: updated } = await supabase.from('virtual_cards').update({ status: 'frozen', updated_at: new Date().toISOString() }).eq('id', card.id).select().single();
    res.json({ success: true, message: 'Card frozen', card: updated });
  } catch (error) {
    res.status(400).json({ success: false, message: error.response?.data?.message || 'Failed to freeze card' });
  }
});

router.post('/:id/unfreeze', auth, async (req, res) => {
  try {
    const { data: card } = await supabase.from('virtual_cards').select('*').eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
    if (!card || card.status !== 'frozen') return res.status(400).json({ success: false, message: 'Card is not frozen' });
    await virtualCards.setProviderCardStatus(card.provider_card_id, 'unblock');
    const { data: updated } = await supabase.from('virtual_cards').update({ status: 'active', updated_at: new Date().toISOString() }).eq('id', card.id).select().single();
    res.json({ success: true, message: 'Card unfrozen', card: updated });
  } catch (error) {
    res.status(400).json({ success: false, message: error.response?.data?.message || 'Failed to unfreeze card' });
  }
});

// @route   POST /api/v1/cards/:id/terminate
router.post('/:id/terminate', auth, [body('transactionPin').isString().notEmpty()], async (req, res) => {
  try {
    const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
    if (!pinCheck.ok && !pinCheck.valid) {
      return res.status(pinCheck.status || 401).json({ success: false, message: pinCheck.message || 'Invalid transaction PIN' });
    }
    const { data: card } = await supabase.from('virtual_cards').select('*').eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
    if (!card || card.status === 'terminated') return res.status(404).json({ success: false, message: 'Card not found' });
    await virtualCards.terminateProviderCard(card.provider_card_id);
    await supabase.from('virtual_cards').update({ status: 'terminated', balance: 0, updated_at: new Date().toISOString() }).eq('id', card.id);
    res.json({ success: true, message: 'Virtual card terminated permanently' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.response?.data?.message || 'Failed to terminate card' });
  }
});

// @route   GET /api/v1/cards/:id/transactions
router.get('/:id/transactions', auth, async (req, res) => {
  try {
    const { data: card } = await supabase.from('virtual_cards').select('*').eq('id', req.params.id).eq('user_id', req.user.id).maybeSingle();
    if (!card) return res.status(404).json({ success: false, message: 'Card not found' });
    const transactions = await virtualCards.getProviderCardTransactions(card.provider_card_id);
    res.json({ success: true, transactions });
  } catch (error) {
    res.status(400).json({ success: false, message: 'Unable to fetch card transactions right now' });
  }
});

module.exports = router;
