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

  const rawList = Array.isArray(response.data?.data) ? response.data.data : [];
  const requestedCountry = String(queryParams.country || 'NG').toUpperCase();
  const list = rawList.filter((item) => !item?.country || String(item.country).toUpperCase() === requestedCountry);
  billersCache.set(cacheKey, { data: list, expiresAt: Date.now() + CACHE_TTL_MS });
  return list;
}

function inferDataNetworkKey(biller) {
  const text = `${biller?.biller_name || ''} ${biller?.short_name || ''} ${biller?.name || ''}`.toUpperCase();
  if (text.includes('MTN')) return { key: 'mtn', label: 'MTN Nigeria Data' };
  if (text.includes('AIRTEL')) return { key: 'airtel', label: 'Airtel Nigeria Data' };
  if (text.includes('GLO')) return { key: 'glo', label: 'Glo Nigeria Data' };
  if (text.includes('9MOBILE') || text.includes('ETISALAT')) return { key: '9mobile', label: '9mobile Nigeria Data' };
  if (text.includes('SPECTRANET')) return { key: 'spectranet', label: 'Spectranet Data' };
  if (text.includes('SMILE')) return { key: 'smile', label: 'Smile Data' };
  const fallbackKey = String(biller?.biller_code || 'other').toLowerCase();
  return { key: fallbackKey, label: biller?.name || biller?.short_name || biller?.biller_name || 'Mobile Data' };
}

function formatNigeriaPhone(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '').trim();
  if (digits.startsWith('+234')) return digits;
  if (digits.startsWith('234') && digits.length >= 13) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 11) return `+234${digits.slice(1)}`;
  return digits;
}

function inferAirtimeNetwork(biller) {
  const text = `${biller?.short_name || ''} ${biller?.name || ''} ${biller?.biller_name || ''}`.toUpperCase();
  if (text.includes('MTN')) return { slug: 'mtn', label: 'MTN Nigeria' };
  if (text.includes('AIRTEL')) return { slug: 'airtel', label: 'Airtel Nigeria' };
  if (text.includes('GLO')) return { slug: 'glo', label: 'Glo Nigeria' };
  if (text.includes('9MOBILE') || text.includes('ETISALAT')) return { slug: '9mobile', label: '9mobile Nigeria' };
  return null;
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
  } else if (category === 'airtime') {
    raw = await fetchCategories({ airtime: 1, country });
  } else if (category === 'data') {
    raw = await fetchCategories({ data_bundle: 1, country });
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
    const rawBillerName = String(b.biller_name || b.name || b.short_name || '').trim();
    const isGenericLabel = /^(AIRTIME|MOBILEDATA|MOBILE DATA|DATA)$/i.test(rawBillerName);
    const displayName = isGenericLabel
      ? (b.short_name || b.name || rawBillerName)
      : rawBillerName;

    normalized.push({
      id: `flw:${b.biller_code}:${b.item_code}`,
      name: displayName,
      code: `flw:${b.biller_code}:${b.item_code}`,
      billerCode: b.biller_code,
      itemCode: b.item_code,
      billerName: b.biller_name || b.name,
      shortName: b.short_name || b.biller_name || b.name,
      labelName: b.label_name || null,
      serviceType: category === 'electricity' ? inferServiceType(b) : null,
      denominationType: fixedAmt > 0 ? 'FIXED' : 'RANGE',
      fixedAmount: fixedAmt > 0 ? fixedAmt : null,
      minAmount: category === 'airtime' ? 50 : (fixedAmt > 0 ? fixedAmt : 100),
      maxAmount: category === 'airtime' ? 50000 : (fixedAmt > 0 ? fixedAmt : 500000),
      suggestedAmounts: category === 'airtime' ? [100, 200, 500, 1000, 2000, 5000] : undefined,
      fee: Number.isFinite(fee) && fee >= 0 ? fee : 0,
      currency: 'NGN',
      requiresValidation: category !== 'airtime' && category !== 'data',
      isData: category === 'data',
      source: 'flutterwave'
    });
  }

  // Flutterwave Nigeria Airtime often returns generic "AIRTIME" biller_name (BIL099) for all networks.
  // Normalize to the 4 crisp Nigerian networks (MTN, Airtel, Glo, 9mobile) while preserving billerCode/itemCode.
  if (category === 'airtime' && country.toUpperCase() === 'NG' && normalized.length > 0) {
    const namedBySlug = new Map();
    for (const item of normalized) {
      const inferred = inferAirtimeNetwork({
        short_name: item.shortName,
        name: item.name,
        biller_name: item.billerName
      });
      if (inferred && !namedBySlug.has(inferred.slug)) {
        namedBySlug.set(inferred.slug, { ...item, name: inferred.label });
      }
    }

    const base = normalized.find((n) => n.billerCode === 'BIL099') || normalized[0];
    const ngNetworks = [
      { slug: 'mtn', label: 'MTN Nigeria' },
      { slug: 'airtel', label: 'Airtel Nigeria' },
      { slug: 'glo', label: 'Glo Nigeria' },
      { slug: '9mobile', label: '9mobile Nigeria' }
    ];

    return ngNetworks.map((net) => {
      if (namedBySlug.has(net.slug)) return namedBySlug.get(net.slug);
      return {
        ...base,
        id: `flw:${base.billerCode}:${base.itemCode}:${net.slug}`,
        code: `flw:${base.billerCode}:${base.itemCode}:${net.slug}`,
        name: net.label
      };
    });
  }

  return normalized;
}

async function getDataNetworks(country = 'NG') {
  const raw = await fetchCategories({ data_bundle: 1, country });
  const byNetwork = new Map();

  for (const b of raw) {
    if (!b?.biller_code || !b?.item_code || Number(b.amount || 0) <= 0) continue;
    const { key, label } = inferDataNetworkKey(b);
    if (!byNetwork.has(key)) {
      byNetwork.set(key, {
        id: `flw-data:${key}`,
        name: label,
        code: `flw-data:${key}`,
        billerCode: b.biller_code,
        denominationType: 'FIXED',
        minAmount: 100,
        maxAmount: 100000,
        currency: 'NGN',
        isData: true,
        requiresValidation: false,
        source: 'flutterwave'
      });
    }
  }

  const order = ['mtn', 'airtel', 'glo', '9mobile', 'smile', 'spectranet'];
  return Array.from(byNetwork.values()).sort((a, b) => {
    const ka = a.id.replace('flw-data:', '');
    const kb = b.id.replace('flw-data:', '');
    const ia = order.indexOf(ka);
    const ib = order.indexOf(kb);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.name.localeCompare(b.name);
  });
}

async function getDataPlansByNetwork(networkId, country = 'NG') {
  const str = String(networkId || '').trim();
  if (!str.startsWith('flw-data:')) return [];
  const targetKey = str.slice('flw-data:'.length).toLowerCase();
  if (!targetKey) return [];

  const allData = await getBillersByCategory('data', country);
  return allData
    .filter((item) => {
      if (Number(item.fixedAmount || 0) <= 0) return false;
      const inferred = inferDataNetworkKey({
        biller_name: item.billerName,
        short_name: item.shortName,
        name: item.name,
        biller_code: item.billerCode
      });
      return inferred.key === targetKey || String(item.billerCode || '').toLowerCase() === targetKey;
    })
    .map((item) => ({
      code: item.id,
      name: item.name,
      price: Number(item.fixedAmount),
      currency: 'NGN',
      validity: null
    }))
    .sort((a, b) => a.price - b.price);
}

async function findBillerByProviderId(providerId, category) {
  const parsed = parseFlwProviderId(providerId);
  if (!parsed) return null;

  const categoriesToCheck = category ? [category] : ['airtime', 'data', 'electricity', 'cable', 'internet', 'water'];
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

async function getBillStatus(reference, { requireTransactionData = false } = {}) {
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
  return response.data?.data || (requireTransactionData ? null : response.data) || null;
}

module.exports = {
  isConfigured,
  parseFlwProviderId,
  formatNigeriaPhone,
  getBillersByCategory,
  getDataNetworks,
  getDataPlansByNetwork,
  findBillerByProviderId,
  validateCustomer,
  payBill,
  getBillStatus
};
