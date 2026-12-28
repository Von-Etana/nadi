const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');

const QRCode = require('qrcode');
const { auth } = require('../middleware/auth');
const logger = require('../utils/logger');
const supabase = require('../utils/supabase');
const quidaxService = require('../services/quidax');
const { createNotification } = require('../services/notification');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { getCryptoSettings, getResolvedMarketRates } = require('../services/cryptoPricing');
const {
  SUPPORTED_CRYPTO_SYMBOLS,
  CRYPTO_NETWORKS,
  getSupportedNetworks,
  resolveNetwork,
  validateCryptoAddress
} = require('../utils/cryptoNetworks');

// @route   GET /api/v1/crypto/networks
// @desc    Get supported deposit/withdrawal networks and validation hints per coin
// @access  Private
router.get('/networks', auth, (req, res) => {
  res.json({
    success: true,
    networks: CRYPTO_NETWORKS
  });
});

// @route   GET /api/v1/crypto/address-book
// @desc    Get user's saved trusted crypto withdrawal addresses
// @access  Private
router.get('/address-book', auth, async (req, res) => {
  try {
    const { data: userRow, error } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .maybeSingle();

    if (error) throw error;
    const list = Array.isArray(userRow?.preferences?.savedCryptoAddresses)
      ? userRow.preferences.savedCryptoAddresses
      : [];

    res.json({ success: true, addresses: list });
  } catch (error) {
    logger.error('Get crypto address book error:', error);
    res.status(500).json({ success: false, message: 'Failed to load saved addresses' });
  }
});

// @route   POST /api/v1/crypto/address-book
// @desc    Save a validated crypto withdrawal address to the user's address book
// @access  Private
router.post('/address-book', auth, [
  body('label').trim().isLength({ min: 2, max: 60 }).withMessage('Label must be 2–60 characters'),
  body('crypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported cryptocurrency'),
  body('network').trim().notEmpty().withMessage('Network is required'),
  body('address').trim().notEmpty().withMessage('Wallet address is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: errors.array()[0]?.msg || 'Invalid address entry', errors: errors.array() });
    }

    const symbol = String(req.body.crypto).toLowerCase();
    const label = String(req.body.label).trim();
    const trimmedAddress = String(req.body.address).trim();
    const networkMeta = resolveNetwork(symbol, req.body.network);

    if (!networkMeta) {
      return res.status(400).json({ success: false, message: `Unsupported network for ${symbol.toUpperCase()}` });
    }

    const check = validateCryptoAddress(symbol, networkMeta.id, trimmedAddress);
    if (!check.valid) {
      return res.status(400).json({ success: false, message: check.message });
    }

    const { data: userRow, error: fetchErr } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .single();

    if (fetchErr) throw fetchErr;
    const prefs = userRow?.preferences && typeof userRow.preferences === 'object' ? { ...userRow.preferences } : {};
    const existing = Array.isArray(prefs.savedCryptoAddresses) ? [...prefs.savedCryptoAddresses] : [];

    if (existing.length >= 25) {
      return res.status(400).json({ success: false, message: 'Maximum of 25 saved addresses reached. Delete an older one first.' });
    }

    const duplicate = existing.find(
      (item) =>
        item.crypto === symbol &&
        item.network === networkMeta.id &&
        String(item.address).toLowerCase() === trimmedAddress.toLowerCase()
    );
    if (duplicate) {
      return res.status(409).json({ success: false, message: `This address is already saved as "${duplicate.label}".` });
    }

    const entry = {
      id: `addr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      crypto: symbol,
      network: networkMeta.id,
      networkLabel: networkMeta.label,
      address: trimmedAddress,
      createdAt: new Date().toISOString()
    };

    prefs.savedCryptoAddresses = [entry, ...existing];
    const { error: saveErr } = await supabase
      .from('users')
      .update({ preferences: prefs, updated_at: new Date().toISOString() })
      .eq('id', req.user.id);

    if (saveErr) throw saveErr;

    res.status(201).json({
      success: true,
      message: 'Address saved to your address book',
      entry,
      addresses: prefs.savedCryptoAddresses
    });
  } catch (error) {
    logger.error('Save crypto address book error:', error);
    res.status(500).json({ success: false, message: 'Failed to save address' });
  }
});

// @route   DELETE /api/v1/crypto/address-book/:id
// @desc    Delete a saved withdrawal address
// @access  Private
router.delete('/address-book/:id', auth, async (req, res) => {
  try {
    const targetId = String(req.params.id || '').trim();
    const { data: userRow, error: fetchErr } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .single();

    if (fetchErr) throw fetchErr;
    const prefs = userRow?.preferences && typeof userRow.preferences === 'object' ? { ...userRow.preferences } : {};
    const existing = Array.isArray(prefs.savedCryptoAddresses) ? prefs.savedCryptoAddresses : [];
    const next = existing.filter((item) => item.id !== targetId);

    prefs.savedCryptoAddresses = next;
    const { error: saveErr } = await supabase
      .from('users')
      .update({ preferences: prefs, updated_at: new Date().toISOString() })
      .eq('id', req.user.id);

    if (saveErr) throw saveErr;

    res.json({ success: true, message: 'Saved address removed', addresses: next });
  } catch (error) {
    logger.error('Delete crypto address book error:', error);
    res.status(500).json({ success: false, message: 'Failed to remove saved address' });
  }
});

const MAX_CRYPTO_TRADE_NGN = Number(process.env.MAX_CRYPTO_TRADE_NGN) || 5000000;

async function getTradeRates() {
  const rates = await quidaxService.getExecutableRates();
  if (!SUPPORTED_CRYPTO_SYMBOLS.every(symbol => Number.isFinite(rates[symbol]?.ask) && rates[symbol].ask > 0 && Number.isFinite(rates[symbol]?.bid) && rates[symbol].bid > 0)) {
    throw new Error('Executable provider prices unavailable');
  }
  return rates;
}

// @route   GET /api/v1/crypto/assets
// @desc    Get supported crypto assets and current balances
// @access  Private
router.get('/assets', auth, async (req, res) => {
  try {
    const { data: wallet, error } = await supabase
      .from('wallets')
      .select('crypto_balances, locked_crypto_balances')
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (error) throw error;

    const dbBalances = wallet?.crypto_balances || [];
    const lockedBalances = wallet?.locked_crypto_balances || [];
    
    // Supported Kerma assets
    const supportedAssets = [
      { symbol: 'btc', name: 'Bitcoin', icon: '₿', decimals: 8 },
      { symbol: 'eth', name: 'Ethereum', icon: 'Ξ', decimals: 18 },
      { symbol: 'usdt', name: 'Tether', icon: '₮', decimals: 6 },
      { symbol: 'usdc', name: 'USD Coin', icon: '$', decimals: 6 },
      { symbol: 'sol', name: 'Solana', icon: '◎', decimals: 9 },
      { symbol: 'bnb', name: 'BNB', icon: '◆', decimals: 18 },
    ];

    // Merge database balances into assets
    const assets = supportedAssets.map(asset => {
      const matching = dbBalances.find(b => b.symbol.toLowerCase() === asset.symbol.toLowerCase());
      const lockedMatch = lockedBalances.find(b => b.symbol.toLowerCase() === asset.symbol.toLowerCase());
      return {
        ...asset,
        balance: matching ? parseFloat(matching.balance) : 0.00,
        lockedBalance: lockedMatch ? parseFloat(lockedMatch.balance) : 0.00
      };
    });

    res.json({ success: true, assets });
  } catch (error) {
    logger.error('Get assets error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch assets' });
  }
});

// @route   GET /api/v1/crypto/prices
// @desc    Get crypto prices (NGN) with caching and dynamic admin margins
// @access  Private
router.get('/prices', auth, async (req, res) => {
  try {
    const cryptoSettings = await getCryptoSettings();
    const buyMargin = Number(cryptoSettings.buyMarginPercent ?? 1.5);
    const sellMargin = Number(cryptoSettings.sellMarginPercent ?? -1.5);

    if (!Number.isFinite(buyMargin) || !Number.isFinite(sellMargin) || buyMargin < 0 || sellMargin <= -100 || sellMargin > 0) {
      throw new Error('Invalid trading margins');
    }

    const { baseRates, meta, sources, lastUpdated } = await getResolvedMarketRates(cryptoSettings);
    const prices = Object.fromEntries(SUPPORTED_CRYPTO_SYMBOLS.map(symbol => {
      const base = baseRates[symbol];
      return [symbol.toUpperCase(), {
        ngn: base,
        buyPrice: base * (1 + buyMargin / 100),
        sellPrice: base * (1 + sellMargin / 100),
        usd: meta[symbol]?.usd ?? null,
        change24h: meta[symbol]?.change24h ?? null,
        source: sources[symbol]
      }];
    }));

    res.json({
      success: true,
      prices,
      margins: { buyMargin, sellMargin },
      lastUpdated
    });
  } catch (error) {
    logger.error('Get prices error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch prices' });
  }
});

// @route   GET /api/v1/crypto/wallet/:asset
// @desc    Get crypto wallet address for deposit on a specific blockchain network
// @access  Private
router.get('/wallet/:asset', auth, async (req, res) => {
  try {
    const { asset } = req.params;
    const forceRefresh = req.query.refresh === 'true';
    const requestedNetwork = req.query.network ? String(req.query.network).trim() : null;
    const symbol = asset.toLowerCase();
    
    if (!SUPPORTED_CRYPTO_SYMBOLS.includes(symbol)) {
      return res.status(400).json({ success: false, message: 'Unsupported cryptocurrency' });
    }

    const networkMeta = resolveNetwork(symbol, requestedNetwork);
    if (!networkMeta) {
      return res.status(400).json({
        success: false,
        message: `Unsupported network "${requestedNetwork}" for ${symbol.toUpperCase()}.`,
        availableNetworks: getSupportedNetworks(symbol)
      });
    }

    const cacheKey = `${symbol}:${networkMeta.id}`;
    const availableNetworks = getSupportedNetworks(symbol);

    // 1. Fetch user profile from DB to check for cached network-specific address
    const { data: userProfile } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .maybeSingle();

    const storedAddresses = userProfile?.preferences?.cryptoAddresses || {};
    const existing = storedAddresses[cacheKey] || (networkMeta.isDefault ? storedAddresses[symbol] : null);

    // Verify cached address still matches expected format for this network before serving
    const existingFormatValid = existing?.address
      ? validateCryptoAddress(symbol, networkMeta.id, existing.address).valid
      : false;

    if (existing?.address && existing.provider === 'quidax' && existing.verified === true && existingFormatValid && !forceRefresh) {
      let qrCodeUrl = null;
      try {
        qrCodeUrl = await QRCode.toDataURL(existing.address);
      } catch (qrErr) {
        logger.warn('Failed to generate QR code:', qrErr);
      }

      return res.json({
        success: true,
        address: existing.address,
        networkId: networkMeta.id,
        network: networkMeta.label,
        networkShortLabel: networkMeta.shortLabel,
        minDeposit: networkMeta.minDeposit,
        estimatedArrival: networkMeta.estimatedArrival,
        addressPrefixHint: networkMeta.addressPrefixHint,
        availableNetworks,
        qrCodeUrl,
        status: 'active',
        message: 'Wallet address ready'
      });
    }

    let addressResult = { address: null, network: networkMeta.id, status: 'pending' };

    try {
      // 2. Fetch or create the user's Quidax sub-user ID
      const quidaxUserId = await quidaxService.getOrCreateSubuser(
        req.user.id,
        req.user.email,
        req.user.first_name,
        req.user.last_name
      );

      // 3. Fetch/generate deposit address from Quidax for the requested network
      addressResult = await quidaxService.getDepositAddress(quidaxUserId, symbol, networkMeta.id);
    } catch (quidaxErr) {
      const providerAuthError = quidaxErr.response?.status === 401 || quidaxErr.response?.status === 403;
      const providerNotConfigured = quidaxErr.message === 'CRYPTO_PROVIDER_NOT_CONFIGURED';
      const providerUnsupportedNetwork = quidaxErr.response?.status === 400 || quidaxErr.response?.status === 422;
      if (providerAuthError) {
        logger.error(`Quidax rejected deposit-address credentials (${quidaxErr.response.status}). Check QUIDAX_API_KEY on the backend host.`);
      } else {
        logger.warn(`Crypto address generation unavailable for ${symbol}/${networkMeta.id}: ${quidaxErr.response?.data?.message || quidaxErr.message}`);
      }
      if (providerUnsupportedNetwork) {
        return res.status(400).json({
          success: false,
          code: 'NETWORK_UNAVAILABLE',
          availableNetworks,
          message: `${networkMeta.label} deposit addresses are not currently enabled on this account. Please choose another network.`
        });
      }
      return res.status(503).json({
        success: false,
        code: providerAuthError ? 'PROVIDER_AUTH_ERROR' : providerNotConfigured ? 'PROVIDER_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE',
        message: (providerAuthError || providerNotConfigured)
          ? 'Crypto deposits are unavailable. Please contact support.'
          : 'Deposit address is temporarily unavailable. Please try again shortly.'
      });
    }

    // Cache valid address under network-specific key (and legacy key if default)
    if (addressResult.address) {
      const { data: latestProfile, error: profileError } = await supabase.from('users').select('preferences').eq('id', req.user.id).single();
      if (profileError) throw profileError;
      const preferences = latestProfile.preferences || {};
      preferences.cryptoAddresses = preferences.cryptoAddresses || {};
      const record = {
        provider: 'quidax',
        verified: true,
        address: addressResult.address,
        networkId: networkMeta.id,
        network: networkMeta.label,
        updatedAt: new Date().toISOString()
      };
      preferences.cryptoAddresses[cacheKey] = record;
      if (networkMeta.isDefault) {
        preferences.cryptoAddresses[symbol] = record;
      }

      const { error: cacheError } = await supabase
        .from('users')
        .update({ preferences })
        .eq('id', req.user.id);
      if (cacheError) throw cacheError;
    }

    let qrCodeUrl = null;
    if (addressResult.address) {
      try {
        qrCodeUrl = await QRCode.toDataURL(addressResult.address);
      } catch (qrErr) {
        logger.warn('Failed to generate QR code:', qrErr);
      }
    }

    res.json({
      success: true,
      address: addressResult.address,
      networkId: networkMeta.id,
      network: networkMeta.label,
      networkShortLabel: networkMeta.shortLabel,
      minDeposit: networkMeta.minDeposit,
      estimatedArrival: networkMeta.estimatedArrival,
      addressPrefixHint: networkMeta.addressPrefixHint,
      availableNetworks,
      qrCodeUrl,
      status: addressResult.status || 'active',
      providerAddressId: addressResult.providerAddressId,
      message: addressResult.message || (addressResult.address ? 'Wallet address ready' : 'Wallet address generation is pending')
    });
  } catch (error) {
    logger.error('Get wallet address error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate wallet address. Please try again later.'
    });
  }
});

// @route   POST /api/v1/crypto/buy
// @desc    Buy crypto (Naira to Crypto conversion)
// @access  Private
router.post('/buy', auth, [
  body('crypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported cryptocurrency'),
  body('amount').isFloat({ min: 100 }).withMessage('Minimum purchase amount is ₦100'),
  body('paymentMethod').notEmpty()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { crypto, amount, transactionPin } = req.body; // amount is in NGN Naira
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const symbol = crypto.toLowerCase();

    if (Number(amount) > MAX_CRYPTO_TRADE_NGN) {
      return res.status(400).json({
        success: false,
        message: `Single trade limit is ₦${MAX_CRYPTO_TRADE_NGN.toLocaleString()}. Split larger orders or contact support.`
      });
    }

    // 1. Fetch current price to calculate coin quantity with buy margin
    const cryptoSettings = await getCryptoSettings();
    const buyMargin = Number(cryptoSettings.buyMarginPercent ?? 1.5);
    const baseRates = await getTradeRates();
    const basePrice = baseRates[symbol].ask;

    if (!Number.isFinite(buyMargin) || buyMargin < 0) throw new Error('Invalid buy margin');
    const effectiveBuyPrice = basePrice * (1 + buyMargin / 100);
    const cryptoQty = amount / effectiveBuyPrice;
    const reference = `CRY-BUY-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // 2. Call atomic DB stored procedure
    const { data: txResult, error: dbError } = await supabase.rpc('execute_crypto_purchase', {
      p_user_id: req.user.id,
      p_symbol: symbol,
      p_amount_naira: amount,
      p_crypto_qty: cryptoQty,
      p_ref: reference
    });

    if (dbError || !txResult?.success) {
      logger.error('Crypto purchase database error:', dbError);
      return res.status(400).json({
        success: false,
        message: dbError ? dbError.message : 'Purchase failed'
      });
    }

    await createNotification({
      user: req.user.id,
      type: 'transaction',
      title: `Bought ${symbol.toUpperCase()}`,
      message: `Purchased ${cryptoQty.toFixed(6)} ${symbol.toUpperCase()} for ₦${Number(amount).toLocaleString()} at ₦${Math.round(effectiveBuyPrice).toLocaleString()}/${symbol.toUpperCase()}.`,
      relatedTo: { table: 'transactions', id: txResult.tx_id }
    }).catch(() => undefined);

    res.json({
      success: true,
      message: 'Purchase completed successfully',
      transaction: {
        id: txResult.tx_id,
        reference,
        amount,
        cryptoQty,
        rate: effectiveBuyPrice,
        cryptoSymbol: symbol.toUpperCase()
      }
    });
  } catch (error) {
    logger.error('Buy crypto error:', error);
    res.status(500).json({ success: false, message: 'Purchase failed' });
  }
});

// @route   POST /api/v1/crypto/sell
// @desc    Sell crypto (Crypto to Naira conversion)
// @access  Private
router.post('/sell', auth, [
  body('crypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported cryptocurrency'),
  body('amount').isFloat({ min: 0.000001 }).withMessage('Invalid crypto quantity'),
  body('destination').notEmpty()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { crypto, amount, transactionPin } = req.body; // amount is in Crypto coin quantity
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const symbol = crypto.toLowerCase();

    // 1. Fetch current price to calculate Naira payout with sell margin
    const cryptoSettings = await getCryptoSettings();
    const sellMargin = Number(cryptoSettings.sellMarginPercent ?? -1.5);
    const baseRates = await getTradeRates();
    const basePrice = baseRates[symbol].bid;

    if (!Number.isFinite(sellMargin) || sellMargin <= -100 || sellMargin > 0) throw new Error('Invalid sell margin');
    const effectiveSellPrice = basePrice * (1 + sellMargin / 100);
    const nairaCredit = amount * effectiveSellPrice;
    if (nairaCredit > MAX_CRYPTO_TRADE_NGN) {
      return res.status(400).json({
        success: false,
        message: `Single trade limit is ₦${MAX_CRYPTO_TRADE_NGN.toLocaleString()}. Split larger orders or contact support.`
      });
    }
    const reference = `CRY-SEL-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // 2. Call atomic DB stored procedure
    const { data: txResult, error: dbError } = await supabase.rpc('execute_crypto_sale', {
      p_user_id: req.user.id,
      p_symbol: symbol,
      p_crypto_qty: amount,
      p_naira_credit: nairaCredit,
      p_ref: reference
    });

    if (dbError || !txResult?.success) {
      logger.error('Crypto sale database error:', dbError);
      return res.status(400).json({
        success: false,
        message: dbError ? dbError.message : 'Sale failed'
      });
    }

    await createNotification({
      user: req.user.id,
      type: 'transaction',
      title: `Sold ${symbol.toUpperCase()}`,
      message: `Sold ${Number(amount).toFixed(6)} ${symbol.toUpperCase()} for ₦${Math.round(nairaCredit).toLocaleString()} at ₦${Math.round(effectiveSellPrice).toLocaleString()}/${symbol.toUpperCase()}.`,
      relatedTo: { table: 'transactions', id: txResult.tx_id }
    }).catch(() => undefined);

    res.json({
      success: true,
      message: 'Crypto sold successfully',
      transaction: {
        id: txResult.tx_id,
        reference,
        amount: nairaCredit,
        cryptoQty: amount,
        rate: effectiveSellPrice,
        cryptoSymbol: symbol.toUpperCase()
      }
    });
  } catch (error) {
    logger.error('Sell crypto error:', error);
    res.status(500).json({ success: false, message: 'Sale failed' });
  }
});

// @route   POST /api/v1/crypto/swap
// @desc    Swap crypto (Crypto A to Crypto B)
// @access  Private
router.post('/swap', auth, [
  body('fromCrypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported from cryptocurrency'),
  body('toCrypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported to cryptocurrency'),
  body('amount').isFloat({ min: 0.000001 }).withMessage('Invalid swap quantity')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { fromCrypto, toCrypto, amount, transactionPin } = req.body;
    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const fromSymbol = fromCrypto.toLowerCase();
    const toSymbol = toCrypto.toLowerCase();

    if (fromSymbol === toSymbol) {
      return res.status(400).json({ success: false, message: 'Cannot swap identical assets' });
    }

    // 1. Fetch resolved rates with configured margins
    const cryptoSettings = await getCryptoSettings();
    const buyMargin = Number(cryptoSettings.buyMarginPercent ?? 1.5);
    const sellMargin = Number(cryptoSettings.sellMarginPercent ?? -1.5);
    if (!Number.isFinite(buyMargin) || buyMargin < 0 || !Number.isFinite(sellMargin) || sellMargin <= -100 || sellMargin > 0) {
      throw new Error('Invalid swap margin configuration');
    }
    const baseRates = await getTradeRates();
    const fromPrice = baseRates[fromSymbol].bid * (1 + sellMargin / 100);
    const toPrice = baseRates[toSymbol].ask * (1 + buyMargin / 100);

    const toQty = amount * (fromPrice / toPrice);
    const reference = `CRY-SWP-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // 2. Call atomic DB stored procedure
    const { data: txResult, error: dbError } = await supabase.rpc('execute_crypto_swap', {
      p_user_id: req.user.id,
      p_from_symbol: fromSymbol,
      p_to_symbol: toSymbol,
      p_from_qty: amount,
      p_to_qty: toQty,
      p_ref: reference
    });

    if (dbError || !txResult?.success) {
      logger.error('Crypto swap database error:', dbError);
      return res.status(400).json({
        success: false,
        message: dbError ? dbError.message : 'Swap failed'
      });
    }

    await createNotification({
      user: req.user.id,
      type: 'transaction',
      title: `Swapped ${fromSymbol.toUpperCase()} to ${toSymbol.toUpperCase()}`,
      message: `Swapped ${Number(amount).toFixed(6)} ${fromSymbol.toUpperCase()} for ${toQty.toFixed(6)} ${toSymbol.toUpperCase()}.`,
      relatedTo: { table: 'transactions', id: txResult.tx_id }
    }).catch(() => undefined);

    res.json({
      success: true,
      message: 'Swap completed successfully',
      transaction: {
        id: txResult.tx_id,
        reference,
        fromCrypto: fromSymbol.toUpperCase(),
        toCrypto: toSymbol.toUpperCase(),
        fromQty: amount,
        toQty
      }
    });
  } catch (error) {
    logger.error('Swap crypto error:', error);
    res.status(500).json({ success: false, message: 'Swap failed' });
  }
});

// @route   POST /api/v1/crypto/withdraw
// @desc    Withdraw crypto to external wallet
// @access  Private
router.post('/withdraw', auth, [
  body('crypto').isIn(SUPPORTED_CRYPTO_SYMBOLS).withMessage('Unsupported cryptocurrency'),
  body('amount').isFloat({ min: 0.00001 }).withMessage('Invalid amount'),
  body('address').notEmpty().withMessage('Recipient address is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    const { crypto, amount, address, network, transactionPin } = req.body;
    const symbol = crypto.toLowerCase();
    const trimmedAddress = String(address || '').trim();
    const networkMeta = resolveNetwork(symbol, network);

    if (!networkMeta) {
      return res.status(400).json({
        success: false,
        message: `Unsupported withdrawal network "${network}" for ${symbol.toUpperCase()}.`
      });
    }

    const addrCheck = validateCryptoAddress(symbol, networkMeta.id, trimmedAddress);
    if (!addrCheck.valid) {
      return res.status(400).json({
        success: false,
        code: addrCheck.mismatch ? 'NETWORK_ADDRESS_MISMATCH' : 'INVALID_ADDRESS',
        suggestedNetworks: addrCheck.suggestedNetworks,
        message: addrCheck.message
      });
    }

    const pinCheck = await verifyUserTransactionPin(req.user.id, transactionPin);
    if (!pinCheck.ok) {
      return res.status(pinCheck.status).json({
        success: false,
        ...(pinCheck.requiresPinSetup ? { requiresPinSetup: true } : {}),
        message: pinCheck.message
      });
    }
    const reference = `CRY-WTH-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    // 1. Execute DB transaction atomically (checks balance and debits)
    const { data: txResult, error: dbErr } = await supabase.rpc('execute_crypto_withdrawal', {
      p_user_id: req.user.id,
      p_symbol: symbol,
      p_amount: amount,
      p_ref: reference,
      p_address: trimmedAddress
    });

    if (dbErr || !txResult?.success) {
      logger.error('Crypto withdrawal DB init failed:', dbErr);
      return res.status(400).json({
        success: false,
        message: dbErr ? dbErr.message : 'Withdrawal failed'
      });
    }

    const txId = txResult.tx_id;

    try {
      // 2. Fetch sub-user ID
      const quidaxUserId = await quidaxService.getOrCreateSubuser(
        req.user.id,
        req.user.email,
        req.user.first_name,
        req.user.last_name
      );

      // 3. Trigger crypto withdrawal with explicit validated network and reference
      const quidaxResponse = await quidaxService.createWithdrawal(
        quidaxUserId,
        symbol,
        amount,
        trimmedAddress,
        { network: networkMeta.quidaxCode, reference }
      );

      if (quidaxResponse.status === 'success') {
        // Update transaction reference, network & on-chain txid if returned
        await supabase
          .from('transactions')
          .update({
            provider: {
              name: 'quidax',
              reference: String(quidaxResponse.data.id),
              network: networkMeta.id,
              txid: quidaxResponse.data?.txid || quidaxResponse.data?.hash || null
            },
            metadata: {
              network: networkMeta.id,
              networkLabel: networkMeta.label,
              address: trimmedAddress,
              symbol,
              txid: quidaxResponse.data?.txid || quidaxResponse.data?.hash || null
            }
          })
          .eq('id', txId);

        await createNotification({
          user: req.user.id,
          type: 'transaction',
          title: `${symbol.toUpperCase()} Withdrawal Initiated`,
          message: `Your withdrawal of ${Number(amount).toFixed(6)} ${symbol.toUpperCase()} (${networkMeta.label}) to ${trimmedAddress} is being processed.`,
          relatedTo: { table: 'transactions', id: txId }
        }).catch(() => undefined);

        res.json({
          success: true,
          message: 'Crypto withdrawal initiated',
          transaction: {
            id: txId,
            reference,
            amount,
            status: 'pending'
          }
        });
      } else {
        throw new Error('Quidax returned failure status');
      }
    } catch (quidaxError) {
      logger.error('Quidax payout error, triggering refund:', quidaxError.response?.data || quidaxError.message);

      // Check if it was an explicit client/validation rejection from Quidax
      const hasResponse = !!quidaxError.response;
      const flwStatus = quidaxError.response?.status;
      const errMsg = quidaxError.response?.data?.message || quidaxError.message || 'Payment gateway failed';

      if (hasResponse && flwStatus >= 400 && flwStatus < 500) {
        logger.info(`Refunding crypto withdrawal ${txId} due to explicit rejection (${flwStatus})`);
        
        await supabase.rpc('refund_crypto_withdrawal', {
          p_tx_id: txId,
          p_user_id: req.user.id,
          p_symbol: symbol,
          p_amount: amount,
          p_reason: errMsg
        });

        return res.status(400).json({
          success: false,
          message: `Withdrawal failed: ${errMsg}. Crypto refunded.`
        });
      }

      // Keep it pending if it is a network timeout or unknown 5xx server state
      logger.warn(`Keep crypto withdrawal ${txId} in pending status due to uncertain network state`);
      
      res.json({
        success: true,
        message: 'Crypto withdrawal is processing. We are verifying the transaction state on the blockchain.',
        transaction: {
          id: txId,
          reference,
          amount,
          status: 'pending'
        }
      });
    }
  } catch (error) {
    logger.error('Crypto withdrawal error:', error);
    res.status(500).json({ success: false, message: 'Withdrawal failed' });
  }
});

// @route   POST /api/v1/crypto/sync-deposits
// @desc    Reconcile confirmed Quidax deposits that may have missed a webhook
// @access  Private
router.post('/sync-deposits', auth, async (req, res) => {
  try {
    const { data: userProfile, error: userErr } = await supabase
      .from('users')
      .select('preferences')
      .eq('id', req.user.id)
      .maybeSingle();

    if (userErr) throw userErr;

    const quidaxUserId = userProfile?.preferences?.quidaxUserId;
    if (!quidaxUserId) {
      return res.json({
        success: true,
        creditedCount: 0,
        message: 'No crypto deposit wallet initialized yet.'
      });
    }

    const deposits = await quidaxService.getDeposits(quidaxUserId);
    const confirmedStates = new Set(['accepted', 'completed', 'confirmed', 'done', 'successful', 'checked']);

    logger.info(
      `Crypto deposit sync for user ${req.user.id} (quidax ${quidaxUserId}): found ${deposits.length} provider deposits`,
      {
        summary: deposits.slice(0, 10).map((d) => ({
          id: d?.id,
          currency: d?.currency,
          amount: d?.amount,
          status: d?.status || d?.state
        }))
      }
    );

    let creditedCount = 0;
    let pendingCount = 0;
    const credited = [];
    const pendingDeposits = [];
    const errors = [];

    for (const dep of deposits) {
      const symbol = String(dep?.currency || '').trim().toLowerCase();
      const amount = Number(dep?.amount);
      const depositId = dep?.id ? String(dep.id) : null;
      const state = String(dep?.status || dep?.state || '').trim().toLowerCase();
      const txHash = dep?.txid || dep?.hash || dep?.transaction_hash || null;

      if (!SUPPORTED_CRYPTO_SYMBOLS.includes(symbol)) continue;
      if (!Number.isFinite(amount) || amount <= 0 || !depositId) continue;

      if (state && !confirmedStates.has(state)) {
        pendingCount += 1;
        pendingDeposits.push({ depositId, symbol: symbol.toUpperCase(), amount, status: state });
        continue;
      }

      const { data: result, error: rpcErr } = await supabase.rpc('process_crypto_deposit', {
        p_provider_user_id: String(quidaxUserId),
        p_deposit_id: depositId,
        p_symbol: symbol,
        p_amount: amount,
        p_hash: txHash ? String(txHash) : null
      });

      if (rpcErr || !result?.success) {
        logger.warn(`Crypto deposit sync failed for deposit ${depositId} (${symbol}): ${rpcErr?.message || 'RPC rejected'}`);
        errors.push({ depositId, symbol, message: rpcErr?.message || 'Could not credit deposit' });
        continue;
      }

      if (!result.already_processed) {
        creditedCount += 1;
        credited.push({ depositId, symbol: symbol.toUpperCase(), amount, txHash });
        await createNotification({
          user: req.user.id,
          type: 'transaction',
          title: `${symbol.toUpperCase()} Deposit Credited`,
          message: `Your deposit of ${amount} ${symbol.toUpperCase()} has been credited to your Kerma crypto wallet.`,
          relatedTo: result.tx_id ? { table: 'transactions', id: result.tx_id } : undefined
        }).catch(() => undefined);
      }
    }

    res.json({
      success: true,
      creditedCount,
      pendingCount,
      checkedCount: deposits.length,
      credited,
      ...(pendingDeposits.length > 0 ? { pendingDeposits } : {}),
      ...(errors.length > 0 ? { warnings: errors } : {}),
      message:
        creditedCount > 0
          ? `Credited ${creditedCount} new crypto deposit${creditedCount > 1 ? 's' : ''}!`
          : pendingCount > 0
            ? `Found ${pendingCount} incoming deposit${pendingCount > 1 ? 's' : ''} still awaiting blockchain confirmations.`
            : 'Your crypto deposits are up to date.'
    });
  } catch (error) {
    logger.error('Sync crypto deposits error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to sync crypto deposits. Please try again shortly.'
    });
  }
});

// @route   GET /api/v1/crypto/transactions
// @desc    Get user's crypto transactions
// @access  Private
router.get('/transactions', auth, async (req, res) => {
  try {
    const { data: transactions, error } = await supabase
      .from('transactions')
      .select('*')
      .eq('user_id', req.user.id)
      .eq('category', 'crypto')
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ success: true, transactions });
  } catch (error) {
    logger.error('Get crypto transactions error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch transactions' });
  }
});

module.exports = router;
