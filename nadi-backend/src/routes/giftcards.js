const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');

const { auth } = require('../middleware/auth');
const logger = require('../utils/logger');
const supabase = require('../utils/supabase');
const reloadly = require('../services/reloadly');
const crypto = require('crypto');
const { quoteGiftCard, settleGiftCard, reconcileGiftCard } = require('../services/giftcardPurchases');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { validateSafeAssetRef } = require('../utils/uploadGuard');

const FALLBACK_CARDS = [
  { id: 'amazon', name: 'Amazon', currencies: ['USD', 'GBP', 'EUR'], minValue: 10, maxValue: 500, provider: 'manual' },
  { id: 'itunes', name: 'iTunes/Apple', currencies: ['USD', 'GBP'], minValue: 10, maxValue: 200, provider: 'manual' },
  { id: 'google-play', name: 'Google Play', currencies: ['USD'], minValue: 10, maxValue: 200, provider: 'manual' },
  { id: 'steam', name: 'Steam', currencies: ['USD'], minValue: 10, maxValue: 100, provider: 'manual' },
  { id: 'xbox', name: 'Xbox', currencies: ['USD'], minValue: 10, maxValue: 100, provider: 'manual' },
  { id: 'playstation', name: 'PlayStation', currencies: ['USD'], minValue: 10, maxValue: 100, provider: 'manual' },
  { id: 'netflix', name: 'Netflix', currencies: ['USD'], minValue: 15, maxValue: 100, provider: 'manual' },
  { id: 'spotify', name: 'Spotify', currencies: ['USD'], minValue: 10, maxValue: 60, provider: 'manual' }
];

function normalizeProduct(product) {
  const minValue = product.minRecipientDenomination || product.minSenderDenomination || product.minValue || 1;
  const maxValue = product.maxRecipientDenomination || product.maxSenderDenomination || product.maxValue || minValue;
  const currency = product.recipientCurrencyCode || product.senderCurrencyCode || product.currency || 'USD';
  const senderCurrencyCode = product.senderCurrencyCode || product.currency || currency;
  const recipientCurrencyCode = product.recipientCurrencyCode || currency;

  return {
    id: String(product.productId || product.id),
    productId: product.productId || product.id,
    name: product.productName || product.name,
    brand: product.brand?.brandName || product.brandName || product.productName || product.name,
    currencies: [currency].filter(Boolean),
    minValue,
    maxValue,
    fixedValues: product.fixedRecipientDenominations || product.fixedSenderDenominations || [],
    senderCurrencyCode,
    recipientCurrencyCode,
    senderFee: product.senderFee || product.fee || 0,
    discountPercentage: product.discountPercentage || product.discount || 0,
    denominationType: product.denominationType || (product.fixedRecipientDenominations?.length ? 'FIXED' : 'RANGE'),
    provider: 'reloadly'
  };
}

function buildLiveProductRates(cards) {
  return cards.reduce((acc, card) => {
    acc[card.id] = {
      productId: card.productId,
      name: card.name,
      brand: card.brand,
      provider: card.provider,
      senderCurrency: card.senderCurrencyCode,
      recipientCurrency: card.recipientCurrencyCode,
      minValue: card.minValue,
      maxValue: card.maxValue,
      fixedValues: card.fixedValues,
      senderFee: card.senderFee,
      discountPercentage: card.discountPercentage,
      denominationType: card.denominationType,
      lastUpdated: new Date().toISOString()
    };
    return acc;
  }, {});
}

async function getGiftcardSettings() {
  const { data, error } = await supabase
    .from('operational_settings')
    .select('value')
    .eq('key', 'giftcards')
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data?.value || {};
}

function getRate(rates, cardType, currency) {
  const typeKey = String(cardType).toLowerCase();
  const currencyKey = String(currency).toUpperCase();
  const rate = Number(rates?.[typeKey]?.[currencyKey]);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('No sell rate configured for this card and currency');
  return rate;
}

function validateAmountAgainstCard(card, amount) {
  if (!card) return null;
  if (amount < Number(card.minValue || 0)) return `Minimum card amount is ${card.minValue}`;
  if (amount > Number(card.maxValue || Number.MAX_SAFE_INTEGER)) return `Maximum card amount is ${card.maxValue}`;
  if (Array.isArray(card.fixedValues) && card.fixedValues.length > 0 && !card.fixedValues.map(Number).includes(Number(amount))) {
    return `Amount must be one of: ${card.fixedValues.join(', ')}`;
  }
  return null;
}

router.get('/available', auth, async (req, res) => {
  try {
    try {
      const products = await reloadly.getGiftCardProducts(process.env.GIFTCARD_COUNTRY_CODE || 'NG');
      const cards = (products || []).map(normalizeProduct).filter(card => card.id && card.name);
      return res.json({ success: true, cards, provider: 'reloadly' });
    } catch (providerError) {
      logger.warn('Using fallback gift card catalog:', providerError.message);
      return res.json({
        success: true,
        cards: FALLBACK_CARDS,
        provider: 'fallback',
        message: 'Gift card provider catalog is unavailable'
      });
    }
  } catch (error) {
    logger.error('Get available cards error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch gift cards' });
  }
});

router.get('/rates', auth, async (req, res) => {
  try {
    const settings = await getGiftcardSettings();
    let liveRates = {};
    let provider = 'unavailable';
    let catalogMessage = null;

    try {
      const products = await reloadly.getGiftCardProducts(process.env.GIFTCARD_COUNTRY_CODE || 'NG');
      const cards = (products || []).map(normalizeProduct).filter(card => card.id && card.name);
      liveRates = buildLiveProductRates(cards);
      provider = 'reloadly';
    } catch (providerError) {
      logger.warn('Gift card live product rates unavailable:', providerError.message);
      catalogMessage = providerError.message === 'Service is temporarily unavailable'
        ? 'Gift card purchases are temporarily unavailable. Please try again later.'
        : 'Live gift card catalog is unavailable. Please try again later.';
    }

    res.json({
      success: true,
      rates: settings.rates || {},
      liveRates,
      provider,
      catalogMessage,
      source: {
        sellRates: 'admin_settings',
        buyCatalog: provider
      },
      lastUpdated: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Get rates error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch rates' });
  }
});

router.post('/quote', auth, async (req, res) => {
  try {
    const quote = await quoteGiftCard(req.body.cardType, req.body.amount, req.body.currency, req.user.id);
    return res.json({ success: true, quote });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Price unavailable' });
  }
});

router.post('/buy', auth, async (req, res) => {
  try {
    const pinCheck = await verifyUserTransactionPin(req.user.id, req.body.transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    if (!req.body.quoteId) return res.status(400).json({ success: false, message: 'Request a current purchase quote first' });
    const { data: started, error } = await supabase.rpc('start_giftcard_purchase', {
      p_quote_id: req.body.quoteId, p_user_id: req.user.id
    });
    if (error || !started?.success) return res.status(400).json({ success: false, message: error?.message || 'Purchase could not start' });
    const card = started.card;
    if (!started.started) return res.json({ success: true, card, message: 'Existing order returned. No additional charge.' });
    try {
      const order = await reloadly.orderGiftCard({
        productId: Number(card.review.productId), unitPrice: Number(card.card_value),
        senderName: 'Nadi Digital', recipientEmail: req.user.email, customIdentifier: card.review.reference
      });
      const settled = await settleGiftCard(card, order);
      if (settled) return res.status(200).json({ ...settled, message: settled.card.status === 'completed' ? 'Gift card ready' : 'Purchase rejected and refunded' });
    } catch (providerError) {
      if (providerError.definitiveRejection) {
        const settled = await settleGiftCard(card, { status:'FAILED' });
        return res.status(400).json({ success:false, card: settled?.card || card, message:'Purchase rejected and refunded' });
      }
      logger.warn('Gift card awaiting reconciliation: ' + card.review.reference);
    }
    return res.status(202).json({ success:true, card, message:'Purchase is processing. Check your order history for updates.' });
  } catch (error) {
    logger.error('Gift card purchase error:', error);
    return res.status(500).json({ success:false, message:'Unable to complete the request. Check order history before retrying.' });
  }
});

router.post('/sell', auth, [
  body('cardType').notEmpty().withMessage('Card type is required'),
  body('amount').isFloat({ min: 1 }).withMessage('Amount is required'),
  body('currency').notEmpty().withMessage('Currency is required'),
  body('cardCode').notEmpty().withMessage('Card code is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { cardType, amount, currency, cardCode, cardPin, cardImage } = req.body;
    let safeCardImage = null;
    if (cardImage) {
      const imageCheck = validateSafeAssetRef(cardImage, { allowDataImage: true, maxBytes: 3 * 1024 * 1024 });
      if (!imageCheck.ok) {
        return res.status(400).json({ success: false, message: imageCheck.message });
      }
      safeCardImage = imageCheck.value;
    }
    const amountNum = Number(amount);
    const settings = await getGiftcardSettings();
    let rate;
    try {
      rate = getRate(settings.rates, cardType, currency);
    } catch (rateErr) {
      return res.status(400).json({ success: false, message: rateErr.message || 'Sell rate not configured for this gift card.' });
    }
    const payoutNaira = amountNum * rate;
    const reference = `GFT-SEL-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    const { data: userCard, error: insertError } = await supabase
      .from('user_giftcards')
      .insert({
        user_id: req.user.id,
        transaction_id: null,
        type: 'sell',
        card_type: cardType,
        card_value: amountNum,
        card_currency: currency,
        card_code: cardCode,
        card_pin: cardPin || null,
        card_image: safeCardImage,
        rate,
        payout_amount: payoutNaira,
        payout_currency: 'NGN',
        status: 'pending_review',
        review: {
          reference,
          reviewStatus: 'pending'
        }
      })
      .select()
      .single();

    if (insertError || !userCard) throw insertError || new Error('Failed to record gift card sale');

    res.status(201).json({
      success: true,
      message: `Gift card submitted for review. Estimated payout: NGN ${payoutNaira.toLocaleString()}.`,
      card: userCard
    });
  } catch (error) {
    logger.error('Sell gift card error:', error);
    res.status(500).json({ success: false, message: 'Sale submission failed' });
  }
});

router.post('/redeem', auth, async (req, res) => {
  const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
  if (!code || code.length > 200) return res.status(400).json({ success:false, message:'Invalid voucher code' });
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  const { data, error } = await supabase.rpc('redeem_nadi_voucher', { p_code_hash:hash, p_user_id:req.user.id });
  if (error || !data?.success) return res.status(400).json({ success:false, message:'Voucher is invalid, expired or already redeemed' });
  return res.json({ success:true, message:'Voucher redeemed successfully', amount:data.amount });
});

router.get('/my-cards', auth, async (req, res) => {
  try {
    const { data: cards, error } = await supabase
      .from('user_giftcards')
      .select('*')
      .eq('user_id', req.user.id)
      .eq('type', 'buy')
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ success: true, cards });
  } catch (error) {
    logger.error('Get my cards error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch cards' });
  }
});

router.get('/transactions', auth, async (req, res) => {
  try {
    const { data: transactions, error } = await supabase
      .from('user_giftcards')
      .select('*, amount:card_value')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const pending = (transactions || []).filter(card => card.type==='buy' && card.status==='processing' && card.review?.reference).slice(0,5);
    for (const card of pending) {
      try {
        const settled = await reconcileGiftCard(card);
        if (settled?.card) Object.assign(card, settled.card);
      } catch (error) { logger.warn('Gift card reconciliation deferred: ' + card.id); }
    }
    res.json({ success: true, transactions: transactions || [] });
  } catch (error) {
    logger.error('Get transactions error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch transactions' });
  }
});

module.exports = router;
