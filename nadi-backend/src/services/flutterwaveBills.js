const axios = require('axios');
const logger = require('../utils/logger');

const FLUTTERWAVE_BASE_URL = 'https://api.flutterwave.com/v3';
const CACHE_TTL_MS = 30 * 60 * 1000;
const billersCache = new Map();

function getSecretKey() {
  const key = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!key || key.startsWith('your_')) return null;
  return key;
}

function isConfigured() {
  return Boolean(getSecretKey());
}

function parseFlwProviderId(provider) {
  const str = String(provider || '').trim();
  if (!str.startsWith('flw:')) return null;
  const parts = str.split(':');
  if (parts.length < 3 || !parts[1] || !parts[2]) return null;
  return {
    billerCode: parts[1],
    itemCode: parts[2]
  };
}

function inferServiceType(biller) {
  const text = `${biller?.biller_name || ''} ${biller?.name || ''} ${biller?.short_name || ''}`.toUpperCase();
  if (text.includes('POSTPAID')) return 'POSTPAID';
  if (text.includes('PREPAID')) return 'PREPAID';
  return null;
}

async function fetchCategories(queryParams = {}) {
  const secret = getSecretKey();
  if (!secret) throw new Error('Flutterwave Bills API is not configured');

  const cacheKey = JSON.stringify(queryParams);
  const cached = billersCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const response = await axios.get(`${FLUTTERWAVE_BASE_URL}/bill-categories`, {
    params: { country: 'NG', ...queryParams },
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json'
    },
    timeout: 15000
  });

  if (response.data?.status !== 'success') {
    throw new Error(response.data?.message || 'Failed to retrieve Flutterwave bill categories');
  }

  const list = Array.isArray(response.data?.data) ? response.data.data : [];
  billersCache.set(cacheKey, { data: list, expiresAt: Date.now() + CACHE_TTL_MS });
  return list;
}

async function getBillersByCategory(category, country = 'NG') {
  let raw = [];
  if (category === 'electricity') {
    raw = await fetchCategories({ power: 1, country });
  } else if (category === 'cable') {
    raw = await fetchCategories({ cable: 1, country });
  } else if (category === 'internet') {
    raw = await fetchCategories({ internet: 1, country });
  } else if (category === 'water') {
    const all = await fetchCategories({ country });
    raw = all.filter((b) => /water/i.test(`${b.biller_name || ''} ${b.name || ''} ${b.short_name || ''}`));
  } else {
    return [];
  }

  // Deduplicate by biller_code + item_code
  const seen = new Set();
  const normalized = [];

  for (const b of raw) {
    if (!b?.biller_code || !b?.item_code) continue;
    const key = `${b.biller_code}:${b.item_code}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const fixedAmt = Number(b.amount || 0);
    const fee = Number(b.fee || 0);

    normalized.push({
      id: `flw:${b.biller_code}:${b.item_code}`,
      name: b.biller_name || b.name || b.short_name,
      code: `flw:${b.biller_code}:${b.item_code}`,
      billerCode: b.biller_code,
      itemCode: b.item_code,
      billerName: b.biller_name || b.name,
      shortName: b.short_name || b.biller_name || b.name,
      labelName: b.label_name || null,
      serviceType: category === 'electricity' ? inferServiceType(b) : null,
      denominationType: fixedAmt > 0 ? 'FIXED' : 'RANGE',
      fixedAmount: fixedAmt > 0 ? fixedAmt : null,
      minAmount: fixedAmt > 0 ? fixedAmt : 100,
      maxAmount: fixedAmt > 0 ? fixedAmt : 500000,
      fee: Number.isFinite(fee) && fee >= 0 ? fee : 0,
      currency: 'NGN',
      requiresValidation: true,
      source: 'flutterwave'
    });
  }

  return normalized;
}

async function findBillerByProviderId(providerId, category) {
  const parsed = parseFlwProviderId(providerId);
  if (!parsed) return null;

  const categoriesToCheck = category ? [category] : ['electricity', 'cable', 'internet', 'water'];
  for (const cat of categoriesToCheck) {
    try {
      const list = await getBillersByCategory(cat, 'NG');
      const match = list.find(
        (b) => b.billerCode === parsed.billerCode && b.itemCode === parsed.itemCode
      );
      if (match) return match;
    } catch (err) {
      logger.warn(`Flutterwave biller lookup failed for ${cat}:`, err.message);
    }
  }
  return null;
}

async function validateCustomer({ providerId, customer }) {
  const secret = getSecretKey();
  if (!secret) throw new Error('Bill validation provider is not configured');

  const parsed = parseFlwProviderId(providerId);
  if (!parsed) throw new Error('Invalid biller identifier');

  try {
    const response = await axios.get(
      `${FLUTTERWAVE_BASE_URL}/bill-items/${encodeURIComponent(parsed.itemCode)}/validate`,
      {
        params: {
          code: parsed.billerCode,
          customer: String(customer || '').trim()
        },
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );

    if (response.data?.status !== 'success' || !response.data?.data) {
      throw new Error(response.data?.message || 'Customer account validation failed');
    }

    const d = response.data.data;
    return {
      name: d.name || d.customer || 'Verified Customer',
      address: d.address || 'N/A',
      customerReference: d.customer || customer,
      billerCode: d.biller_code || parsed.billerCode
    };
  } catch (error) {
    logger.warn('Flutterwave bill validation error:', error.response?.data || error.message);
    throw new Error(error.response?.data?.message || error.message || 'Account validation failed');
  }
}

async function payBill({ providerId, category, customer, amount, reference }) {
  const secret = getSecretKey();
  if (!secret) throw new Error('Bill payment provider is not configured');

  const biller = await findBillerByProviderId(providerId, category);
  if (!biller) {
    const err = new Error('Selected biller is no longer available');
    err.response = { status: 400 };
    throw err;
  }

  try {
    const response = await axios.post(
      `${FLUTTERWAVE_BASE_URL}/bills`,
      {
        country: 'NG',
        customer: String(customer || '').trim(),
        amount: Number(amount),
        recurrence: 'ONCE',
        type: biller.billerName,
        reference,
        biller_name: biller.billerName
      },
      {
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      }
    );

    if (response.data?.status !== 'success') {
      const err = new Error(response.data?.message || 'Bill payment rejected');
      err.response = { status: 400, data: response.data };
      throw err;
    }

    const d = response.data?.data || {};
    return {
      billerName: biller.name,
      flwRef: d.flw_ref || null,
      txRef: d.tx_ref || reference,
      token: d.token || d.extra || null,
      raw: d
    };
  } catch (error) {
    logger.error('Flutterwave bill payment error:', error.response?.data || error.message);
    const failure = new Error(error.response?.data?.message || error.message || 'Bill payment failed');
    failure.response = error.response;
    throw failure;
  }
}

async function getBillStatus(reference) {
  const secret = getSecretKey();
  if (!secret) throw new Error('Bill payment provider is not configured');
  const response = await axios.get(
    `${FLUTTERWAVE_BASE_URL}/bills/${encodeURIComponent(String(reference || '').trim())}`,
    {
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json'
      },
      timeout: 15000
    }
  );
  return response.data?.data || response.data || null;
}

module.exports = {
  isConfigured,
  parseFlwProviderId,
  getBillersByCategory,
  findBillerByProviderId,
  validateCustomer,
  payBill,
  getBillStatus
};
