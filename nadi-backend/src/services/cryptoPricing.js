const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const quidaxService = require('./quidax');
const { SUPPORTED_CRYPTO_SYMBOLS } = require('../utils/cryptoNetworks');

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
  getCryptoSettings,
  getResolvedMarketRates,
  clearPriceCache
};
