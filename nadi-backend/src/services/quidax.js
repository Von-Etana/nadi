const axios = require('axios');
const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const { SUPPORTED_CRYPTO_SYMBOLS, normalizeNetworkId, resolveNetwork } = require('../utils/cryptoNetworks');

class QuidaxService {
  constructor() {
    this.apiKey = process.env.QUIDAX_API_KEY?.trim();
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
    if (!this.apiKey || this.apiKey.startsWith('your_')) {
      throw new Error('CRYPTO_PROVIDER_NOT_CONFIGURED');
    }
  }

  async getExecutableRates() {
    this.ensureConfigured();
    const symbols = SUPPORTED_CRYPTO_SYMBOLS;
    const books = await Promise.allSettled(symbols.map(symbol => this.client.get(`/markets/${symbol}ngn/order_book`, {
      params: { ask_limit: 20, bids_limit: 20 }
    })));
    const isActiveLevel = (entry) => {
      const price = Number(entry?.price ?? entry?.[0]);
      const volume = Number(entry?.volume ?? entry?.[1]);
      const state = typeof entry?.state === 'string' ? entry.state.toUpperCase() : null;
      const openState = !state || ['WAIT', 'NEW', 'NEW_', 'OPEN', 'PARTIAL'].includes(state);
      return openState && Number.isFinite(price) && price > 0 && Number.isFinite(volume) && volume > 0;
    };
    const parsedEntries = books.map((settled, index) => {
      if (settled.status !== 'fulfilled') {
        return [symbols[index], { ask: NaN, bid: NaN, askDepth: 0, bidDepth: 0 }];
      }
      const book = this.normalizeApiData(settled.value);
      const asks = (Array.isArray(book?.asks) ? book.asks : [])
        .filter(isActiveLevel)
        .sort((a, b) => Number(a?.price ?? a?.[0]) - Number(b?.price ?? b?.[0]));
      const bids = (Array.isArray(book?.bids) ? book.bids : [])
        .filter(isActiveLevel)
        .sort((a, b) => Number(b?.price ?? b?.[0]) - Number(a?.price ?? a?.[0]));
      const ask = asks.length ? Number(asks[0]?.price ?? asks[0]?.[0]) : NaN;
      const bid = bids.length ? Number(bids[0]?.price ?? bids[0]?.[0]) : NaN;
      const askDepth = asks.reduce((sum, entry) => sum + Number(entry?.volume ?? entry?.[1]), 0);
      const bidDepth = bids.reduce((sum, entry) => sum + Number(entry?.volume ?? entry?.[1]), 0);
      return [symbols[index], { ask, bid, askDepth, bidDepth }];
    });

    const missing = parsedEntries.some(([, v]) => !Number.isFinite(v.ask) || v.ask <= 0 || !Number.isFinite(v.bid) || v.bid <= 0);
    if (missing) {
      const tickerRates = await this.getLiveRates();
      return Object.fromEntries(parsedEntries.map(([symbol, v]) => {
        const ref = Number(tickerRates?.[symbol]);
        return [symbol, {
          ask: Number.isFinite(v.ask) && v.ask > 0 ? v.ask : ref,
          bid: Number.isFinite(v.bid) && v.bid > 0 ? v.bid : ref,
          askDepth: v.askDepth || 0,
          bidDepth: v.bidDepth || 0
        }];
      }));
    }
    return Object.fromEntries(parsedEntries);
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

        // If email is already taken / user exists in Quidax, paginate through subusers list to locate ID
        if (status === 422 || msg.includes('taken') || msg.includes('exists')) {
          logger.info(`Sub-user already exists for email: ${email}. Querying list...`);
          for (let page = 1; page <= 10; page += 1) {
            const listResponse = await this.client.get('/users', { params: { page, per_page: 100 } });
            const rows = Array.isArray(listResponse.data?.data) ? listResponse.data.data : [];
            const matchingSubuser = rows.find(
              s => typeof s?.email === 'string' && s.email.toLowerCase() === email.toLowerCase()
            );
            if (matchingSubuser) {
              quidaxUserId = matchingSubuser.id;
              break;
            }
            if (rows.length < 100) break;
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
   * Fetch or generate deposit address for a specific currency and blockchain network
   */
  async getDepositAddress(quidaxUserId, currency, requestedNetwork = null) {
    this.ensureConfigured();

    const coin = currency.toLowerCase();
    const resolvedMeta = resolveNetwork(coin, requestedNetwork);
    const targetNetwork = resolvedMeta?.quidaxCode || normalizeNetworkId(requestedNetwork) || (coin === 'usdt' ? 'trc20' : coin);
    const isDefaultNetwork = !requestedNetwork || Boolean(resolvedMeta?.isDefault);

    const matchesRequestedNetwork = (item) => {
      if (!item) return false;
      const itemNet = normalizeNetworkId(item.network || item.protocol || item.currency);
      if (!itemNet) return isDefaultNetwork;
      if (itemNet === targetNetwork) return true;
      if (coin === 'eth' && targetNetwork === 'erc20' && itemNet === 'eth') return true;
      if (coin === 'btc' && targetNetwork === 'btc' && itemNet === 'btc') return true;
      return false;
    };

    // 1. Check all existing generated addresses for this currency and pick exact network match
    try {
      const listRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/addresses`);
      const listed = this.normalizeApiData(listRes);
      const listArr = Array.isArray(listed) ? listed : (listed ? [listed] : []);
      const matched = listArr.find((item) => this.extractAddress(item) && matchesRequestedNetwork(item));
      if (matched) {
        return {
          address: this.extractAddress(matched),
          network: normalizeNetworkId(matched.network) || targetNetwork,
          status: 'active',
          providerAddressId: matched.id || null,
          providerResponse: matched,
          message: 'Wallet address ready'
        };
      }
    } catch (err) {
      if (err.response?.status === 401 || err.response?.status === 403) throw err;
      logger.warn(`Failed to list addresses for sub-user ${quidaxUserId} on ${coin}/${targetNetwork}: ${err.message}`);
    }

    // 2. For the default network only, check the default wallet/address endpoints as a fast fallback
    if (isDefaultNetwork) {
      try {
        const defaultRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/address`);
        const defaultPayload = this.normalizeApiData(defaultRes);
        const defaultAddress = this.extractAddress(defaultPayload);
        if (defaultAddress && matchesRequestedNetwork(typeof defaultPayload === 'object' ? defaultPayload : { network: targetNetwork })) {
          return {
            address: defaultAddress,
            network: normalizeNetworkId(defaultPayload?.network) || targetNetwork,
            status: 'active',
            message: 'Wallet address ready'
          };
        }
      } catch (err) {
        if (err.response?.status === 401 || err.response?.status === 403) throw err;
        logger.warn(`Default deposit address unavailable for ${coin}: ${err.message}`);
      }

      try {
        const walletRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}`);
        const wallet = this.normalizeApiData(walletRes);
        const walletAddress = this.extractAddress(wallet);
        if (walletAddress && matchesRequestedNetwork(wallet)) {
          return {
            address: walletAddress,
            network: normalizeNetworkId(wallet?.network) || targetNetwork,
            status: 'active',
            providerAddressId: wallet?.id || null,
            providerResponse: wallet,
            message: 'Wallet address ready'
          };
        }
      } catch (err) {
        if (err.response?.status === 401 || err.response?.status === 403) throw err;
        logger.warn(`Failed to fetch wallet for sub-user ${quidaxUserId} on ${coin}: ${err.message}`);
      }
    }

    // 3. Generate a new deposit address explicitly for the requested network
    logger.info(`Generating new ${coin} (${targetNetwork}) deposit address for sub-user ${quidaxUserId}`);
    const networkParam = coin === 'btc' ? undefined : { params: { network: targetNetwork } };
    const generateRes = await this.client.post(
      `/users/${quidaxUserId}/wallets/${coin}/addresses`,
      undefined,
      networkParam
    );
    const generated = this.normalizeApiData(generateRes);
    let generatedAddress = this.extractAddress(generated);
    let resolvedNetwork = normalizeNetworkId(generated?.network) || targetNetwork;
    let resolvedAddressId = generated?.id || null;

    // Provider generates addresses asynchronously — poll briefly for the requested network
    if (generateRes.data?.status === 'success' && !generatedAddress) {
      for (const delayMs of [1500, 2000, 2500]) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        try {
          const pollListRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/addresses`);
          const polledList = this.normalizeApiData(pollListRes);
          const arr = Array.isArray(polledList) ? polledList : (polledList ? [polledList] : []);
          const matchedPolled = arr.find((item) => this.extractAddress(item) && matchesRequestedNetwork(item));
          if (matchedPolled) {
            generatedAddress = this.extractAddress(matchedPolled);
            resolvedNetwork = normalizeNetworkId(matchedPolled.network) || targetNetwork;
            resolvedAddressId = matchedPolled.id || resolvedAddressId;
            break;
          }
          if (isDefaultNetwork) {
            const pollRes = await this.client.get(`/users/${quidaxUserId}/wallets/${coin}/address`);
            const polled = this.normalizeApiData(pollRes);
            const polledAddr = this.extractAddress(polled);
            if (polledAddr) {
              generatedAddress = polledAddr;
              resolvedNetwork = normalizeNetworkId(polled?.network) || targetNetwork;
              resolvedAddressId = polled?.id || resolvedAddressId;
              break;
            }
          }
        } catch {
          // Continue polling
        }
      }
    }

    if (generateRes.data?.status === 'success') {
      return {
        address: generatedAddress,
        network: resolvedNetwork,
        status: generatedAddress ? 'active' : 'pending',
        providerAddressId: resolvedAddressId,
        providerResponse: generated,
        message: generatedAddress
          ? 'Wallet address generated successfully'
          : 'Wallet address generation has started. Please wait a moment while we finalize it.'
      };
    } else {
      throw new Error('Address generation failed. Please try again.');
    }
  }

  /**
   * Fetch live currency conversion rates for NGN/USD & 24h change
   */
  async getCoinGeckoRates() {
    const cgMap = {
      btc: 'bitcoin',
      eth: 'ethereum',
      usdt: 'tether',
      usdc: 'usd-coin',
      sol: 'solana',
      bnb: 'binancecoin'
    };
    const res = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
      params: {
        ids: Object.values(cgMap).join(','),
        vs_currencies: 'ngn,usd',
        include_24hr_change: 'true'
      },
      timeout: 10000
    });
    const d = res.data || {};
    const rates = { meta: {}, source: 'coingecko' };
    for (const [sym, cgId] of Object.entries(cgMap)) {
      rates[sym] = Number(d[cgId]?.ngn);
      const changeVal = Number(d[cgId]?.ngn_24h_change);
      rates.meta[sym] = {
        usd: Number(d[cgId]?.usd) || null,
        change24h: Number.isFinite(changeVal) ? Number(changeVal.toFixed(2)) : null
      };
    }
    if (!SUPPORTED_CRYPTO_SYMBOLS.every(sym => Number.isFinite(rates[sym]) && rates[sym] > 0)) {
      throw new Error('CoinGecko returned incomplete market rates');
    }
    return rates;
  }

  /**
   * Fetch live currency conversion rates for NGN trading pairs (Quidax primary, CoinGecko fallback/supplement)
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

        const usdtNgn = getLast('usdtngn');
        const rates = { meta: {}, source: 'quidax' };
        for (const sym of SUPPORTED_CRYPTO_SYMBOLS) {
          let ngnVal = getLast(`${sym}ngn`);
          let change = getChange(`${sym}ngn`);
          if ((!Number.isFinite(ngnVal) || ngnVal <= 0) && Number.isFinite(usdtNgn) && usdtNgn > 0) {
            const usdtVal = getLast(`${sym}usdt`);
            if (Number.isFinite(usdtVal) && usdtVal > 0) {
              ngnVal = usdtVal * usdtNgn;
              change = change ?? getChange(`${sym}usdt`);
            } else if (sym === 'usdc') {
              ngnVal = usdtNgn;
            }
          }
          rates[sym] = ngnVal;
          rates.meta[sym] = { usd: null, change24h: change };
        }

        if (['btc', 'eth', 'usdt'].every(sym => Number.isFinite(rates[sym]) && rates[sym] > 0)) {
          quidaxRates = rates;
        }
      } catch (err) {
        logger.warn(`Quidax getLiveRates unavailable, falling back to CoinGecko: ${err.message}`);
      }
    }

    try {
      const cgRates = await this.getCoinGeckoRates();
      if (quidaxRates) {
        for (const sym of SUPPORTED_CRYPTO_SYMBOLS) {
          if (!Number.isFinite(quidaxRates[sym]) || quidaxRates[sym] <= 0) {
            quidaxRates[sym] = cgRates[sym];
          }
          quidaxRates.meta[sym] = quidaxRates.meta[sym] || { usd: null, change24h: null };
          quidaxRates.meta[sym].usd = cgRates.meta[sym].usd;
          if (quidaxRates.meta[sym].change24h === null) {
            quidaxRates.meta[sym].change24h = cgRates.meta[sym].change24h;
          }
        }
        return quidaxRates;
      }
      return cgRates;
    } catch (cgErr) {
      if (quidaxRates && SUPPORTED_CRYPTO_SYMBOLS.every(sym => Number.isFinite(quidaxRates[sym]) && quidaxRates[sym] > 0)) {
        return quidaxRates;
      }
      logger.error(`All crypto rate providers failed: ${cgErr.message}`);
      throw new Error('Failed to retrieve live crypto rates');
    }
  }

  /**
   * Request cryptocurrency payout to external address
   */
  async createWithdrawal(quidaxUserId, currency, amount, address, { network, reference } = {}) {
    try {
      this.ensureConfigured();

      const coin = currency.toLowerCase();
      const resolvedNetwork = network ? String(network).toLowerCase() : (coin === 'usdt' ? 'trc20' : undefined);
      const payload = {
        currency: coin,
        amount: String(amount),
        fund_uid: address,
        transaction_note: 'Kerma Crypto Withdrawal',
        ...(resolvedNetwork ? { network: resolvedNetwork } : {}),
        ...(reference ? { reference } : {})
      };

      const res = await this.client.post(`/users/${quidaxUserId}/withdraws`, payload);
      return res.data;
    } catch (err) {
      logger.error(
        `Quidax createWithdrawal error (${err.response?.status || 'no-status'}): ${JSON.stringify(err.response?.data || err.message)}`
      );
      throw err;
    }
  }

  /**
   * Fetch recent withdrawals for a Quidax sub-user
   */
  async getWithdrawals(quidaxUserId, { currency } = {}) {
    this.ensureConfigured();
    const params = currency ? { currency: String(currency).toLowerCase() } : {};
    const res = await this.client.get(`/users/${quidaxUserId}/withdraws`, { params });
    const data = this.normalizeApiData(res);
    return Array.isArray(data) ? data : [];
  }

  /**
   * Fetch recent deposits for a Quidax sub-user (queries each supported currency so Quidax never omits altcoins like BNB/SOL/USDC)
   */
  async getDeposits(quidaxUserId, { currency } = {}) {
    this.ensureConfigured();
    const currenciesToQuery = currency
      ? [String(currency).toLowerCase()]
      : SUPPORTED_CRYPTO_SYMBOLS;

    const requests = [
      ...currenciesToQuery.map((sym) =>
        this.client.get(`/users/${quidaxUserId}/deposits`, {
          params: { currency: sym }
        })
      ),
      ...currenciesToQuery.map((sym) =>
        this.client.get(`/users/${quidaxUserId}/deposits`, {
          params: { currency: sym, state: 'accepted' }
        })
      ),
      ...currenciesToQuery.map((sym) =>
        this.client.get(`/users/${quidaxUserId}/deposits`, {
          params: { currency: sym, state: 'done' }
        })
      )
    ];

    if (!currency) {
      requests.push(this.client.get(`/users/${quidaxUserId}/deposits`));
    }

    const settled = await Promise.allSettled(requests);
    const byId = new Map();

    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled') continue;
      const data = this.normalizeApiData(outcome.value);
      const rows = Array.isArray(data) ? data : (Array.isArray(data?.deposits) ? data.deposits : []);
      for (const dep of rows) {
        if (dep && dep.id && !byId.has(String(dep.id))) {
          byId.set(String(dep.id), dep);
        }
      }
    }

    return Array.from(byId.values());
  }

  /**
   * Fetch live wallet balances for a Quidax sub-user
   */
  async getWallets(quidaxUserId) {
    this.ensureConfigured();
    const res = await this.client.get(`/users/${quidaxUserId}/wallets`);
    const data = this.normalizeApiData(res);
    return Array.isArray(data) ? data : [];
  }

  /**
   * Fetch status of a specific withdrawal for reconciliation
   */
  async getWithdrawal(quidaxUserId, withdrawalId) {
    this.ensureConfigured();
    const res = await this.client.get(`/users/${quidaxUserId}/withdraws/${encodeURIComponent(withdrawalId)}`);
    return this.normalizeApiData(res);
  }
}

module.exports = new QuidaxService();
