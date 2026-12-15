const axios = require('axios');
const supabase = require('../utils/supabase');
const logger = require('../utils/logger');

class QuidaxService {
  constructor() {
    this.apiKey = process.env.QUIDAX_API_KEY;
    if (!this.apiKey) {
      logger.error('🔴 QUIDAX_API_KEY is missing from environment variables.');
    }
    
    this.client = axios.create({
      baseURL: process.env.QUIDAX_BASE_URL || 'https://openapi.quidax.io/exchange-open-api/api/v1',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 15000
    });
  }

  ensureConfigured() {
    if (!this.apiKey) {
      throw new Error('QUIDAX_API_KEY is not configured');
    }
  }

  async getExecutableRates() {
    this.ensureConfigured();
    const symbols = ['btc', 'eth', 'usdt'];
    const books = await Promise.all(symbols.map(symbol => this.client.get(`/markets/${symbol}ngn/order_book`, {
      params: { ask_limit: 1, bids_limit: 1 }
    })));
    return Object.fromEntries(books.map((response, index) => {
      const book = this.normalizeApiData(response);
      const ask = Number(book?.asks?.[0]?.price ?? book?.asks?.[0]?.[0]);
      const bid = Number(book?.bids?.[0]?.price ?? book?.bids?.[0]?.[0]);
      if (!Number.isFinite(ask) || ask <= 0 || !Number.isFinite(bid) || bid <= 0) {
        throw new Error(`Quidax order book unavailable for ${symbols[index]}`);
      }
      return [symbols[index], { ask, bid }];
    }));
  }

  normalizeApiData(response) {
    return response?.data?.data ?? response?.data;
  }

  extractAddress(payload) {
    if (!payload) return null;
    if (typeof payload === 'string') return payload;
    if (Array.isArray(payload)) {
      const itemWithAddress = payload.find(item => this.extractAddress(item));
      return this.extractAddress(itemWithAddress);
    }

    return payload.address
      || payload.wallet_address
      || payload.fund_uid
      || payload.deposit_address
      || this.extractAddress(payload.addresses)
      || this.extractAddress(payload.payment_addresses)
      || null;
  }

  /**
   * Retrieves or dynamically registers a Quidax subuser for Nadi transaction isolation
   */
  async getOrCreateSubuser(userId, email, firstName, lastName) {
    try {
      this.ensureConfigured();

      // 1. Fetch user from Nadi DB to check for existing quidaxUserId
      const { data: userProfile, error } = await supabase
        .from('users')
        .select('preferences')
        .eq('id', userId)
        .maybeSingle();

      if (error) throw error;

      let quidaxUserId = userProfile?.preferences?.quidaxUserId;
      if (quidaxUserId) {
        return quidaxUserId;
      }

      // 2. Call Quidax to create sub-user
      try {
        const createResponse = await this.client.post('/users', {
          email: email.toLowerCase(),
          first_name: firstName || 'Nadi',
          last_name: lastName || 'User'
        });
        
        if (createResponse.data?.status === 'success') {
          quidaxUserId = createResponse.data.data.id;
        }
      } catch (createError) {
        const status = createError.response?.status;
        const msg = createError.response?.data?.message || '';

        // If email is already taken / user exists in Quidax, fetch subusers list to locate ID
        if (status === 422 || msg.includes('taken') || msg.includes('exists')) {
          logger.info(`Sub-user already exists in Quidax for email: ${email}. Querying list...`);
          const listResponse = await this.client.get('/users');
          const matchingSubuser = (listResponse.data?.data || []).find(
            s => s.email.toLowerCase() === email.toLowerCase()
          );
          if (matchingSubuser) {
            quidaxUserId = matchingSubuser.id;
          }
        }
        
        if (!quidaxUserId) throw createError;
      }

      if (!quidaxUserId) throw new Error('Provider did not return a customer identifier');
      // 3. Save quidaxUserId to preferences in DB
      const preferences = userProfile?.preferences || {};
      preferences.quidaxUserId = quidaxUserId;

      const { error: saveError } = await supabase
        .from('users')
        .update({ preferences })
        .eq('id', userId);
      if (saveError) throw saveError;

      logger.info(`Registered Quidax sub-user ID ${quidaxUserId} for Nadi User ${userId}`);
      return quidaxUserId;
    } catch (err) {
      logger.error(`getOrCreateSubuser error: ${err.message}`);
      throw err;
    }
  }

  /**
   * Fetch deposit address for a specific currency
   */
  async getDepositAddress(quidaxUserId, currency) {
    this.ensureConfigured();

    const coin = currency.toLowerCase();

    try {
      const defaultRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/address`);
      const defaultAddress = this.extractAddress(this.normalizeApiData(defaultRes));
      if (defaultAddress) {
        return { address: defaultAddress, network: coin, status: 'active', message: 'Wallet address ready' };
      }
    } catch (err) {
      logger.warn(`Default deposit address unavailable for ${coin}: ${err.message}`);
    }

    try {
      const walletRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}`);
      const wallet = this.normalizeApiData(walletRes);
      const walletAddress = this.extractAddress(wallet);
      if (walletAddress) {
        return {
          address: walletAddress,
          network: wallet?.network || wallet?.currency || coin,
          status: 'active',
          providerAddressId: wallet?.id || null,
          providerResponse: wallet,
          message: 'Wallet address ready'
        };
      }
    } catch (err) {
      logger.warn(`Failed to fetch wallet for sub-user ${quidaxUserId} on ${coin}: ${err.message}`);
    }

    try {
      const listRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/addresses`);
      const listed = this.normalizeApiData(listRes);
      const listedAddress = this.extractAddress(listed);
      if (listedAddress) {
        const firstAddress = Array.isArray(listed) ? listed.find(item => this.extractAddress(item)) : listed;
        return {
          address: listedAddress,
          network: firstAddress?.network || firstAddress?.currency || coin,
          status: 'active',
          providerAddressId: firstAddress?.id || null,
          providerResponse: firstAddress,
          message: 'Wallet address ready'
        };
      }
    } catch (err) {
      logger.warn(`Failed to list addresses for sub-user ${quidaxUserId} on ${coin}: ${err.message}`);
    }

    // Generate new deposit address
    logger.info(`Generating new ${coin} deposit address for sub-user ${quidaxUserId}`);
    const generateRes = await this.client.post(`/users/${quidaxUserId}/wallets/${coin}/addresses`);
    const generated = this.normalizeApiData(generateRes);
    const generatedAddress = this.extractAddress(generated);
    
    if (generateRes.data?.status === 'success') {
      return {
        address: generatedAddress,
        network: generated?.network || generated?.currency || coin,
        status: generatedAddress ? 'active' : 'pending',
        providerAddressId: generated?.id || null,
        providerResponse: generated,
        message: generatedAddress
          ? 'Wallet address generated successfully'
          : 'Wallet address generation has started. Please try again shortly.'
      };
    } else {
      throw new Error('Address generation failed on payment gateway');
    }
  }

  /**
   * Fetch live currency conversion rates for NGN/USD & 24h change
   */
  async getCoinGeckoRates() {
    const res = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
      params: {
        ids: 'bitcoin,ethereum,tether',
        vs_currencies: 'ngn,usd',
        include_24hr_change: 'true'
      },
      timeout: 10000
    });
    const d = res.data || {};
    const rates = {
      btc: Number(d.bitcoin?.ngn),
      eth: Number(d.ethereum?.ngn),
      usdt: Number(d.tether?.ngn),
      meta: {
        btc: { usd: Number(d.bitcoin?.usd) || null, change24h: Number.isFinite(Number(d.bitcoin?.ngn_24h_change)) ? Number(Number(d.bitcoin.ngn_24h_change).toFixed(2)) : null },
        eth: { usd: Number(d.ethereum?.usd) || null, change24h: Number.isFinite(Number(d.ethereum?.ngn_24h_change)) ? Number(Number(d.ethereum.ngn_24h_change).toFixed(2)) : null },
        usdt: { usd: Number(d.tether?.usd) || null, change24h: Number.isFinite(Number(d.tether?.ngn_24h_change)) ? Number(Number(d.tether.ngn_24h_change).toFixed(2)) : null }
      },
      source: 'coingecko'
    };
    if (![rates.btc, rates.eth, rates.usdt].every(r => Number.isFinite(r) && r > 0)) {
      throw new Error('CoinGecko returned incomplete market rates');
    }
    return rates;
  }

  /**
   * Fetch live currency conversion rates for NGN trading pairs (Quidax primary, CoinGecko fallback)
   */
  async getLiveRates() {
    let quidaxRates = null;
    if (this.apiKey) {
      try {
        const res = await this.client.get('/markets/tickers');
        const tickers = this.normalizeApiData(res) || {};
        const getLast = (pair) => {
          const ticker = tickers[pair]?.ticker || tickers[pair];
          const value = ticker?.last || ticker?.price || ticker?.close || ticker?.sell || ticker?.buy;
          return Number(value);
        };
        const getChange = (pair) => {
          const ticker = tickers[pair]?.ticker || tickers[pair];
          const open = Number(ticker?.open);
          const last = Number(ticker?.last || ticker?.price);
          if (Number.isFinite(open) && open > 0 && Number.isFinite(last) && last > 0) {
            return Number((((last - open) / open) * 100).toFixed(2));
          }
          return null;
        };

        const rates = {
          btc: getLast('btcngn'),
          eth: getLast('ethngn'),
          usdt: getLast('usdtngn'),
          meta: {
            btc: { usd: null, change24h: getChange('btcngn') },
            eth: { usd: null, change24h: getChange('ethngn') },
            usdt: { usd: null, change24h: getChange('usdtngn') }
          },
          source: 'quidax'
        };

        if ([rates.btc, rates.eth, rates.usdt].every(rate => Number.isFinite(rate) && rate > 0)) {
          quidaxRates = rates;
        }
      } catch (err) {
        logger.warn(`Quidax getLiveRates unavailable, falling back to CoinGecko: ${err.message}`);
      }
    }

    try {
      const cgRates = await this.getCoinGeckoRates();
      if (quidaxRates) {
        for (const sym of ['btc', 'eth', 'usdt']) {
          quidaxRates.meta[sym].usd = cgRates.meta[sym].usd;
          if (quidaxRates.meta[sym].change24h === null) {
            quidaxRates.meta[sym].change24h = cgRates.meta[sym].change24h;
          }
        }
        return quidaxRates;
      }
      return cgRates;
    } catch (cgErr) {
      if (quidaxRates) return quidaxRates;
      logger.error(`All crypto rate providers failed: ${cgErr.message}`);
      throw new Error('Failed to retrieve live crypto rates');
    }
  }

  /**
   * Request cryptocurrency payout to external address
   */
  async createWithdrawal(quidaxUserId, currency, amount, address) {
    try {
      this.ensureConfigured();

      const res = await this.client.post(`/users/${quidaxUserId}/withdraws`, {
        currency: currency.toLowerCase(),
        amount: amount,
        fund_uid: address,
        transaction_note: 'Nadi Crypto Withdrawal'
      });
      return res.data;
    } catch (err) {
      logger.error(`Quidax createWithdrawal error: ${err.response?.data || err.message}`);
      throw err;
    }
  }
}

module.exports = new QuidaxService();
