const axios = require('axios');
const logger = require('../utils/logger');

const CLIENT_ID = process.env.RELOADLY_CLIENT_ID;
const CLIENT_SECRET = process.env.RELOADLY_API_KEY; // The provided key
const IS_SANDBOX = process.env.RELOADLY_SANDBOX !== 'false'; // Default to sandbox/test

const TOPUPS_AUDIENCE = IS_SANDBOX ? 'https://topups-sandbox.reloadly.com' : 'https://topups.reloadly.com';
const UTILITIES_AUDIENCE = IS_SANDBOX ? 'https://utilities-sandbox.reloadly.com' : 'https://utilities.reloadly.com';
const GIFTCARDS_AUDIENCE = IS_SANDBOX ? 'https://giftcards-sandbox.reloadly.com' : 'https://giftcards.reloadly.com';
const AUTH_URL = 'https://auth.reloadly.com/oauth/token';

let tokenCache = {
  topups: null,
  utilities: null,
  giftcards: null,
  topupsExpiry: null,
  utilitiesExpiry: null,
  giftcardsExpiry: null
};

// Obtain OAuth2 token from Reloadly
async function getAccessToken(audienceType) {
  const now = Date.now();
  if (audienceType === 'topups' && tokenCache.topups && tokenCache.topupsExpiry > now) {
    return tokenCache.topups;
  }
  if (audienceType === 'utilities' && tokenCache.utilities && tokenCache.utilitiesExpiry > now) {
    return tokenCache.utilities;
  }
  if (audienceType === 'giftcards' && tokenCache.giftcards && tokenCache.giftcardsExpiry > now) {
    return tokenCache.giftcards;
  }

  if (!CLIENT_SECRET || !CLIENT_ID) {
    throw new Error('Service is temporarily unavailable');
  }

  const audienceMap = {
    topups: TOPUPS_AUDIENCE,
    utilities: UTILITIES_AUDIENCE,
    giftcards: GIFTCARDS_AUDIENCE
  };
  const audience = audienceMap[audienceType] || TOPUPS_AUDIENCE;

  try {
    const response = await axios.post(AUTH_URL, {
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'client_credentials',
      audience: audience
    }, {
      timeout: 15000,
      headers: { 'Content-Type': 'application/json' }
    });

    const token = response.data.access_token;
    const expiresIn = response.data.expires_in || 86400; // default 24h

    if (audienceType === 'topups') {
      tokenCache.topups = token;
      tokenCache.topupsExpiry = now + (expiresIn - 60) * 1000; // buffer of 1 minute
    } else if (audienceType === 'utilities') {
      tokenCache.utilities = token;
      tokenCache.utilitiesExpiry = now + (expiresIn - 60) * 1000;
    } else {
      tokenCache.giftcards = token;
      tokenCache.giftcardsExpiry = now + (expiresIn - 60) * 1000;
    }

    return token;
  } catch (error) {
    logger.error(`Failed to retrieve Reloadly access token for ${audienceType}:`, error.response?.data || error.message);
    throw new Error('Service authentication failed. Please try again later.');
  }
}

async function getGiftCardProducts(countryCode = 'NG') {
  try {
    const token = await getAccessToken('giftcards');
    const response = await axios.get(`${GIFTCARDS_AUDIENCE}/products`, {
      params: {
        countryCode,
        includeRange: true,
        size: 200
      },
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/com.reloadly.giftcards-v1+json'
      }
    });
    return response.data.content || response.data;
  } catch (error) {
    logger.error('Reloadly Gift Card Products Error:', error.response?.data || error.message);
    throw new Error(error.message === 'Service is temporarily unavailable' ? error.message : 'Failed to retrieve gift card products');
  }
}

async function orderGiftCard({ productId, quantity = 1, unitPrice, senderName, recipientEmail, recipientPhone, customIdentifier }) {
  try {
    const token = await getAccessToken('giftcards');
    const response = await axios.post(`${GIFTCARDS_AUDIENCE}/orders`, {
      productId,
      quantity,
      unitPrice,
      customIdentifier,
      senderName,
      recipientEmail,
      recipientPhoneDetails: recipientPhone
        ? {
            countryCode: 'NG',
            phoneNumber: recipientPhone.replace('+234', '').replace(/^0/, '')
          }
        : undefined
    }, {
      timeout: 15000,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/com.reloadly.giftcards-v1+json'
      }
    });
    return response.data;
  } catch (error) {
    logger.error('Reloadly Gift Card Order Error:', error.response?.data || error.message);
    const failure = new Error(error.response?.data?.message || 'Gift card order failed');
    failure.definitiveRejection = [400, 401, 403, 404, 422].includes(error.response?.status);
    throw failure;
  }
}

// Reloadly Topup APIs (Airtime/Data)
async function sendTopup({ operatorId, amount, phoneNumber, customIdentifier, useLocalAmount = true }) {
  try {
    const token = await getAccessToken('topups');
    const response = await axios.post(`${TOPUPS_AUDIENCE}/topups`, {
      operatorId,
      amount,
      useLocalAmount: Boolean(useLocalAmount),
      recipientPhone: {
        countryCode: 'NG',
        number: phoneNumber.replace('+234', '').replace(/^0/, '') // Local phone without country code prefix
      },
      customIdentifier
    }, {
      timeout: 15000,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/com.reloadly.topups-v1+json'
      }
    });
    return response.data;
  } catch (error) {
    logger.error('Reloadly Topup Error:', error.response?.data || error.message);
    const failure = new Error(error.response?.data?.message || 'Topup processing failed');
    failure.response = error.response;
    throw failure;
  }
}

// Get Reloadly Operators for topups/data
async function getOperators(countryCode = 'NG') {
  try {
    const token = await getAccessToken('topups');
    const response = await axios.get(`${TOPUPS_AUDIENCE}/operators/countries/${countryCode}`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/com.reloadly.topups-v1+json'
      }
    });
    return Array.isArray(response.data) ? response.data : response.data?.content || [];
  } catch (error) {
    logger.error('Reloadly Get Operators Error:', error.response?.data || error.message);
    throw new Error('Failed to retrieve mobile operators');
  }
}

// Reloadly Utilities APIs (Electricity/Cable/Water)
const billersCache = new Map();
const BILLERS_CACHE_TTL_MS = 30 * 60 * 1000;

async function getBillers(countryCode = 'NG') {
  const key = String(countryCode || 'NG').toUpperCase();
  const cached = billersCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  try {
    const token = await getAccessToken('utilities');
    const response = await axios.get(`${UTILITIES_AUDIENCE}/billers?countryCode=${encodeURIComponent(key)}`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/com.reloadly.utilities-v1+json'
      }
    });
    const list = Array.isArray(response.data) ? response.data : response.data?.content || [];
    billersCache.set(key, { data: list, expiresAt: Date.now() + BILLERS_CACHE_TTL_MS });
    return list;
  } catch (error) {
    logger.error('Reloadly Get Billers Error:', error.response?.data || error.message);
    throw new Error('Failed to retrieve utility billers');
  }
}

async function getTopupReportByCustomIdentifier(customIdentifier) {
  const token = await getAccessToken('topups');
  const response = await axios.get(`${TOPUPS_AUDIENCE}/topups/reports/transactions`, {
    params: { customIdentifier, size: 10 },
    timeout: 15000,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/com.reloadly.topups-v1+json'
    }
  });
  const rows = Array.isArray(response.data) ? response.data : response.data?.content || [];
  return rows.find(row => row.customIdentifier === customIdentifier) || null;
}

async function getBillTransactionByReference(referenceId) {
  const token = await getAccessToken('utilities');
  const response = await axios.get(`${UTILITIES_AUDIENCE}/transactions`, {
    params: { referenceId, size: 10 },
    timeout: 15000,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/com.reloadly.utilities-v1+json'
    }
  });
  const rows = Array.isArray(response.data) ? response.data : response.data?.content || [];
  return rows.find(row => row.referenceId === referenceId) || null;
}

async function validateBillerAccount({ billerId, accountNumber }) {
  try {
    const token = await getAccessToken('utilities');
    const response = await axios.post(`${UTILITIES_AUDIENCE}/billers/validate`, {
      billerId,
      subscriberAccountNumber: accountNumber
    }, {
      timeout: 15000,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/com.reloadly.utilities-v1+json'
      }
    });
    return response.data;
  } catch (error) {
    logger.error('Reloadly Account Validation Error:', error.response?.data || error.message);
    throw new Error(error.response?.data?.message || 'Verification failed');
  }
}

async function payBill({ billerId, amount, accountNumber, referenceId }) {
  try {
    const token = await getAccessToken('utilities');
    const response = await axios.post(`${UTILITIES_AUDIENCE}/transactions`, {
      subscriberAccountNumber: accountNumber,
      billerId,
      amount,
      useLocalAmount: true,
      referenceId
    }, {
      timeout: 15000,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/com.reloadly.utilities-v1+json'
      }
    });
    return response.data;
  } catch (error) {
    logger.error('Reloadly Bill Payment Error:', error.response?.data || error.message);
    const failure = new Error(error.response?.data?.message || 'Bill payment failed');
    failure.response = error.response;
    throw failure;
  }
}

async function getOperatorById(operatorId) {
  const normalizedId = String(operatorId || '').trim();
  if (!/^\d+$/.test(normalizedId)) {
    throw new Error('Invalid operator ID');
  }
  try {
    const token = await getAccessToken('topups');
    const response = await axios.get(`${TOPUPS_AUDIENCE}/operators/${normalizedId}`, {
      params: {
        suggestedAmountsMap: true,
        includeRange: true,
        includeData: true,
        includePin: true,
        includeBundles: true
      },
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/com.reloadly.topups-v1+json'
      }
    });
    return response.data;
  } catch (error) {
    logger.error(`Reloadly Get Operator By ID ${operatorId} Error:`, error.response?.data || error.message);
    throw new Error('Failed to retrieve operator details');
  }
}

module.exports = {
  async giftCardRequest(path, params) {
    const token = await getAccessToken('giftcards');
    const response = await axios.get(`${GIFTCARDS_AUDIENCE}${path}`, {
      params, timeout: 15000,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/com.reloadly.giftcards-v1+json' }
    });
    return response.data;
  },
  sendTopup,
  getOperators,
  getBillers,
  validateBillerAccount,
  payBill,
  getOperatorById,
  getGiftCardProducts,
  orderGiftCard,
  getTopupReportByCustomIdentifier,
  getBillTransactionByReference
};
