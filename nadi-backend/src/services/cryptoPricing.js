const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const quidaxService = require('./quidax');
const { SUPPORTED_CRYPTO_SYMBOLS } = require('../utils/cryptoNetworks');

const DEFAULT_CRYPTO_WITHDRAWAL_LIMITS = {
  btc: { min: 0.0002, maxPerTx: 0.5, dailyMax: 2 },
  eth: { min: 0.005, maxPerTx: 5, dailyMax: 20 },
  usdt: { min: 5, maxPerTx: 10000, dailyMax: 50000 },
  usdc: { min: 5, maxPerTx: 10000, dailyMax: 50000 },
  sol: { min: 0.05, maxPerTx: 100, dailyMax: 500 },
  bnb: { min: 0.01, maxPerTx: 20, dailyMax: 100 }
};

const DEFAULT_CRYPTO_SETTINGS = {
  buyMarginPercent: 1.5,
  sellMarginPercent: -1.5,
  withdrawalsEnabled: true,
  customPrices: {},
  withdrawalLimits: DEFAULT_CRYPTO_WITHDRAWAL_LIMITS
};

function getEffectiveWithdrawalLimits(cryptoSettings = {}) {
  const configured = cryptoSettings?.withdrawalLimits && typeof cryptoSettings.withdrawalLimits === 'object'
    ? cryptoSettings.withdrawalLimits
    : {};

  const result = {};
  for (const sym of SUPPORTED_CRYPTO_SYMBOLS) {
    const def = DEFAULT_CRYPTO_WITHDRAWAL_LIMITS[sym] || { min: 0.00001, maxPerTx: 0, dailyMax: 0 };
    const raw = configured[sym] && typeof configured[sym] === 'object' ? configured[sym] : {};
    const min = Number(raw.min);
    const maxPerTx = Number(raw.maxPerTx);
    const dailyMax = Number(raw.dailyMax);
    result[sym] = {
      min: Number.isFinite(min) && min >= 0 ? min : def.min,
      maxPerTx: Number.isFinite(maxPerTx) && maxPerTx >= 0 ? maxPerTx : def.maxPerTx,
      dailyMax: Number.isFinite(dailyMax) && dailyMax >= 0 ? dailyMax : def.dailyMax
    };
  }
  return result;
}

let priceCache = null;
let priceCacheExpiry = 0;

function clearPriceCache() {
  priceCache = null;
  priceCacheExpiry = 0;
}

async function getCryptoSettings() {
  try {
    const { data } = await supabase
      .from('operational_settings')
      .select('value')
      .eq('key', 'crypto')
      .maybeSingle();
    return data?.value || {};
  } catch (err) {
    logger.warn('Failed to fetch crypto settings:', err);
    return {};
  }
}

async function getResolvedMarketRates(cryptoSettings = {}) {
  const customPrices = cryptoSettings.customPrices || {};
  const allCustomValid = SUPPORTED_CRYPTO_SYMBOLS.every((sym) => {
    const val = Number(customPrices[sym]);
    return Number.isFinite(val) && val > 0;
  });

  if (!priceCache || Date.now() > priceCacheExpiry) {
    try {
      priceCache = await quidaxService.getLiveRates();
      priceCacheExpiry = Date.now() + 30000;
    } catch (err) {
      if (!allCustomValid && !priceCache) {
        throw err;
      }
      logger.warn('Live crypto rates fetch failed, using cached/admin override rates:', err.message);
    }
  }

  const baseRates = {};
  const meta = {};
  const sources = {};

  for (const symbol of SUPPORTED_CRYPTO_SYMBOLS) {
    const override = Number(customPrices[symbol]);
    const hasOverride = Number.isFinite(override) && override > 0;
    const marketRate = Number(priceCache?.[symbol]);
    const resolved = hasOverride ? override : marketRate;

    if (!Number.isFinite(resolved) || resolved <= 0) {
      throw new Error(`Market rate unavailable for ${symbol.toUpperCase()}`);
    }

    baseRates[symbol] = resolved;
    meta[symbol] = priceCache?.meta?.[symbol] || { usd: null, change24h: null };
    sources[symbol] = hasOverride ? 'admin_override' : (priceCache?.source || 'quidax');
  }

  return {
    baseRates,
    meta,
    sources,
    lastUpdated: new Date(Math.max(0, priceCacheExpiry - 30000) || Date.now()).toISOString()
  };
}

module.exports = {
  DEFAULT_CRYPTO_WITHDRAWAL_LIMITS,
  DEFAULT_CRYPTO_SETTINGS,
  getEffectiveWithdrawalLimits,
  getCryptoSettings,
  getResolvedMarketRates,
  clearPriceCache
};
