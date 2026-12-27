const axios = require('axios');
const supabase = require('../utils/supabase');
const logger = require('../utils/logger');

const FLUTTERWAVE_BASE_URL = 'https://api.flutterwave.com/v3';

const DEFAULT_CARD_SETTINGS = {
  enabled: true,
  creationFeeNgn: 2500,
  usdToNgnRate: 1600,
  fundingMarginPercent: 1.5,
  minFundUsd: 5,
  maxFundUsd: 5000,
  minFundNgn: 1000,
  maxFundNgn: 500000,
  maxCardsPerUser: 3,
  requireKyc: false
};

function getSecretKey() {
  const key = process.env.FLUTTERWAVE_SECRET_KEY?.trim();
  if (!key || key.startsWith('your_')) return null;
  return key;
}

function authHeaders() {
  const secret = getSecretKey();
  if (!secret) throw new Error('Card provider is not configured');
  return {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/json'
  };
}

function normalizeCardSettings(raw = {}) {
  const num = (v, fallback, min = 0) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_CARD_SETTINGS.enabled,
    creationFeeNgn: num(raw.creationFeeNgn, DEFAULT_CARD_SETTINGS.creationFeeNgn, 0),
    usdToNgnRate: num(raw.usdToNgnRate, DEFAULT_CARD_SETTINGS.usdToNgnRate, 1),
    fundingMarginPercent: num(raw.fundingMarginPercent, DEFAULT_CARD_SETTINGS.fundingMarginPercent, 0),
    minFundUsd: num(raw.minFundUsd, DEFAULT_CARD_SETTINGS.minFundUsd, 1),
    maxFundUsd: num(raw.maxFundUsd, DEFAULT_CARD_SETTINGS.maxFundUsd, 5),
    minFundNgn: num(raw.minFundNgn, DEFAULT_CARD_SETTINGS.minFundNgn, 100),
    maxFundNgn: num(raw.maxFundNgn, DEFAULT_CARD_SETTINGS.maxFundNgn, 1000),
    maxCardsPerUser: Math.max(1, Math.min(10, parseInt(raw.maxCardsPerUser, 10) || DEFAULT_CARD_SETTINGS.maxCardsPerUser)),
    requireKyc: raw.requireKyc === true
  };
}

async function getCardSettings() {
  try {
    const { data } = await supabase
      .from('operational_settings')
      .select('value')
      .eq('key', 'cards')
      .maybeSingle();
    return normalizeCardSettings(data?.value || {});
  } catch (err) {
    logger.warn('Failed to fetch card settings, using defaults:', err.message);
    return { ...DEFAULT_CARD_SETTINGS };
  }
}

function calculateNgnCharge({ amount, currency, includeCreationFee = false, settings }) {
  const cfg = normalizeCardSettings(settings);
  const amt = Number(amount);
  let baseNgn = amt;
  if (currency === 'USD') {
    baseNgn = amt * cfg.usdToNgnRate * (1 + cfg.fundingMarginPercent / 100);
  }
  const feeNgn = includeCreationFee ? cfg.creationFeeNgn : 0;
  return {
    baseNgn: Math.round(baseNgn * 100) / 100,
    feeNgn,
    totalNgn: Math.round((baseNgn + feeNgn) * 100) / 100
  };
}

function calculateNgnPayout({ amount, currency, settings }) {
  const cfg = normalizeCardSettings(settings);
  const amt = Number(amount);
  if (currency === 'USD') {
    return Math.round(amt * cfg.usdToNgnRate * 100) / 100;
  }
  return Math.round(amt * 100) / 100;
}

async function createProviderCard({ currency, amount, billingName, email, phone, address }) {
  const payload = {
    currency,
    amount: Number(amount),
    debit_currency: 'NGN',
    billing_name: billingName,
    billing_address: address?.street || '12 Marina Street',
    billing_city: address?.city || 'Lagos',
    billing_state: address?.state || 'LA',
    billing_postal_code: address?.zipCode || '100001',
    billing_country: currency === 'USD' ? 'US' : 'NG',
    first_name: billingName.split(' ')[0] || 'Kerma',
    last_name: billingName.split(' ').slice(1).join(' ') || 'User',
    email,
    phone: String(phone || '+2348000000000').replace(/\s+/g, ''),
    title: 'MR',
    gender: 'M'
  };

  const response = await axios.post(`${FLUTTERWAVE_BASE_URL}/virtual-cards`, payload, {
    headers: authHeaders(),
    timeout: 20000
  });

  if (response.data?.status !== 'success' || !response.data?.data) {
    throw new Error(response.data?.message || 'Unable to create virtual card');
  }
  return response.data.data;
}

async function getProviderCard(providerCardId) {
  const response = await axios.get(`${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}`, {
    headers: authHeaders(),
    timeout: 15000
  });
  if (response.data?.status !== 'success' || !response.data?.data) {
    throw new Error(response.data?.message || 'Unable to fetch virtual card details');
  }
  return response.data.data;
}

async function fundProviderCard(providerCardId, amount, debitCurrency = 'NGN') {
  const response = await axios.post(
    `${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}/fund`,
    { amount: Number(amount), debit_currency: debitCurrency },
    { headers: authHeaders(), timeout: 20000 }
  );
  if (response.data?.status !== 'success') {
    throw new Error(response.data?.message || 'Unable to fund virtual card');
  }
  return response.data.data;
}

async function withdrawProviderCard(providerCardId, amount) {
  const response = await axios.post(
    `${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}/withdraw`,
    { amount: Number(amount) },
    { headers: authHeaders(), timeout: 20000 }
  );
  if (response.data?.status !== 'success') {
    throw new Error(response.data?.message || 'Unable to withdraw from virtual card');
  }
  return response.data.data;
}

async function setProviderCardStatus(providerCardId, action) {
  const response = await axios.put(
    `${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}/status/${action}`,
    {},
    { headers: authHeaders(), timeout: 15000 }
  );
  if (response.data?.status !== 'success') {
    throw new Error(response.data?.message || `Unable to ${action} card`);
  }
  return response.data;
}

async function terminateProviderCard(providerCardId) {
  const response = await axios.put(
    `${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}/terminate`,
    {},
    { headers: authHeaders(), timeout: 15000 }
  );
  if (response.data?.status !== 'success') {
    throw new Error(response.data?.message || 'Unable to terminate card');
  }
  return response.data;
}

async function getProviderCardTransactions(providerCardId) {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const response = await axios.get(
    `${FLUTTERWAVE_BASE_URL}/virtual-cards/${encodeURIComponent(providerCardId)}/transactions`,
    {
      params: { from, to, index: 1, size: 30 },
      headers: authHeaders(),
      timeout: 15000
    }
  );
  return Array.isArray(response.data?.data) ? response.data.data : [];
}

module.exports = {
  DEFAULT_CARD_SETTINGS,
  normalizeCardSettings,
  getCardSettings,
  calculateNgnCharge,
  calculateNgnPayout,
  createProviderCard,
  getProviderCard,
  fundProviderCard,
  withdrawProviderCard,
  setProviderCardStatus,
  terminateProviderCard,
  getProviderCardTransactions
};
