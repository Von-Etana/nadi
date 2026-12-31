// API Service for Nadi Digital Service Backend Integration
import { supabase } from '../lib/supabase';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'https://api.nadidigital.com/v1';

// HTTP Client
class HttpClient {
  private baseUrl: string;
  private token: string | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  setToken(token: string) {
    this.token = token;
    localStorage.setItem('nadi_token', token);
  }

  getToken(): string | null {
    if (!this.token) {
      this.token = localStorage.getItem('nadi_token');
    }
    return this.token;
  }

  clearToken() {
    this.token = null;
    localStorage.removeItem('nadi_token');
  }

  private async request<T = any>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<{ data?: T; error?: string; status: number }> {
    const url = `${this.baseUrl}${endpoint}`;
    const publicAuthEndpoints = [
      '/auth/login',
      '/auth/register',
      '/auth/forgot-password',
      '/auth/reset-password',
    ];
    const shouldAttachToken = !publicAuthEndpoints.includes(endpoint);
    
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };

    if (shouldAttachToken && !headers.Authorization) {
      const sessionRes = await supabase.auth.getSession();
      const token = sessionRes.data?.session?.access_token || this.getToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        return {
          error: data?.message || data?.error || 'An error occurred',
          status: response.status,
          data: data as any,
        };
      }

      return { data, status: response.status };
    } catch {
      return {
        error: 'Network error. Please check your connection.',
        status: 0,
      };
    }
  }

  get<T = any>(endpoint: string) {
    return this.request<T>(endpoint, { method: 'GET' });
  }

  getWithToken<T = unknown>(endpoint: string, token: string) {
    return this.request<T>(endpoint, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
  }

  post<T = any>(endpoint: string, body: any) {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  put<T = any>(endpoint: string, body: any) {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  patch<T = any>(endpoint: string, body: any) {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  delete<T = any>(endpoint: string) {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}

export const httpClient = new HttpClient(API_BASE_URL);

// Auth API
export const authApi = {
  async register(data: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    password: string;
  }) {
    return httpClient.post('/auth/register', data);
  },

  async registerDriver(data: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    password: string;
    vehicleType: string;
    vehiclePlate: string;
    zone?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    licensePhotoUrl?: string;
    profilePhotoUrl?: string;
    acceptedAgreement: boolean;
  }) {
    return httpClient.post('/auth/register-driver', data);
  },

  async login(data: { email: string; password: string }) {
    const response = await httpClient.post<{ token: string; user: any }>('/auth/login', data);
    if (response.data?.token) {
      httpClient.setToken(response.data.token);
    }
    return response;
  },

  async logout() {
    const response = await httpClient.post('/auth/logout', {});
    httpClient.clearToken();
    return response;
  },

  async forgotPassword(email: string) {
    return httpClient.post('/auth/forgot-password', { email });
  },

  async resetPassword(token: string, password: string, refreshToken?: string) {
    return httpClient.post('/auth/reset-password', { token, password, refreshToken });
  },

  async getProfile() {
    return httpClient.get('/auth/profile');
  },

  async updateProfile(data: any) {
    return httpClient.put('/auth/profile', data);
  },

  async changePassword(data: { currentPassword: string; newPassword: string }) {
    return httpClient.post('/auth/change-password', data);
  },

  async setup2FA() {
    return httpClient.post('/auth/2fa/setup', {});
  },

  async verify2FA(code: string) {
    return httpClient.post('/auth/2fa/verify', { code });
  },

  async disable2FA(code: string, password: string) {
    return httpClient.post('/auth/2fa/disable', { code, password });
  },

  async updateTransactionPin(data: { currentPin?: string; newPin: string }) {
    return httpClient.post('/auth/transaction-pin', data);
  },

  async getTransactionPinStatus() {
    return httpClient.get('/auth/transaction-pin/status');
  },

  async verifyTransactionPin(pin: string) {
    return httpClient.post('/auth/transaction-pin/verify', { pin });
  },

  async requestPinReset() {
    return httpClient.post('/auth/transaction-pin/reset-request', {});
  },

  async confirmPinReset(data: { otp: string; newPin: string }) {
    return httpClient.post('/auth/transaction-pin/reset-confirm', data);
  },

  async submitBvn(bvn: string) {
    return httpClient.post('/auth/kyc/bvn', { bvn });
  },

  async uploadKycDocument(data: { fileName: string; mimeType: string; content: string }) {
    return httpClient.post('/auth/kyc/upload', data);
  },
  async submitKyc(data: { idType: string; idNumber: string; documentPath: string }) {
    return httpClient.post('/auth/kyc/submit', data);
  },

  async sendEmailVerification() {
    return httpClient.post('/auth/email/send-verification', {});
  },

  async verifyEmail(token: string) {
    return httpClient.post('/auth/email/verify', { token });
  },
};

// Wallet API
export const walletApi = {
  async getBalance() {
    return httpClient.get('/wallet/balance');
  },

  async getVirtualAccount() {
    return httpClient.get('/wallet/virtual-account');
  },

  async getTransactions(params?: { page?: number; limit?: number; type?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/wallet/transactions?${query}`);
  },

  async fundWallet(data: {
    amount: number;
    method: 'card' | 'bank_transfer' | 'ussd' | 'crypto';
    provider?: string;
  }) {
    // Create transaction record and initialize payment on the backend
    return httpClient.post('/wallet/fund', data);
  },

  async verifyFunding(data: { txRef: string; transactionId?: string }) {
    return httpClient.post('/wallet/fund/verify', data);
  },

  async syncDeposits() {
    return httpClient.post('/wallet/sync-deposits', {});
  },

  async transfer(data: {
    recipient: string;
    amount: number;
    narration?: string;
    transactionPin: string;
  }) {
    return httpClient.post('/wallet/transfer', data);
  },

  async withdraw(data: {
    amount: number;
    bankCode: string;
    accountNumber: string;
    accountName: string;
    transactionPin: string;
  }) {
    return httpClient.post('/wallet/withdraw', data);
  },

  async getBanks() {
    return httpClient.get('/wallet/banks');
  },

  async verifyAccount(data: { bankCode: string; accountNumber: string }) {
    return httpClient.post('/wallet/verify-account', data);
  },

  async getCards() {
    return httpClient.get('/wallet/cards');
  },

  async deleteCard(cardId: string) {
    return httpClient.delete(`/wallet/cards/${cardId}`);
  },
};

// Utility Payments API
export const utilitiesApi = {
  async getCategories() {
    return httpClient.get('/utilities/categories');
  },

  async getProviders(category: string) {
    return httpClient.get(`/utilities/providers?category=${encodeURIComponent(category)}`);
  },

  async validateMeter(data: {
    provider: string;
    meterNumber: string;
    meterType: 'prepaid' | 'postpaid';
  }) {
    return httpClient.post('/utilities/validate-meter', data);
  },

  async validateDecoder(data: {
    provider: string;
    smartCardNumber: string;
  }) {
    return httpClient.post('/utilities/validate-meter', {
      provider: data.provider,
      meterNumber: data.smartCardNumber
    });
  },

  async payBill(data: {
    category: string;
    provider: string;
    customerReference: string;
    amount: number;
    metadata?: any;
    transactionPin?: string;
    paymentMethod?: 'wallet' | 'crypto';
    cryptoCoin?: string;
  }) {
    return httpClient.post('/utilities/pay', data);
  },

  async buyAirtime(data: {
    network: string;
    phoneNumber: string;
    amount: number;
    transactionPin?: string;
    paymentMethod?: 'wallet' | 'crypto';
    cryptoCoin?: string;
  }) {
    return httpClient.post('/utilities/airtime', data);
  },

  async buyData(data: {
    network: string;
    phoneNumber: string;
    planCode: string;
    transactionPin?: string;
    paymentMethod?: 'wallet' | 'crypto';
    cryptoCoin?: string;
  }) {
    return httpClient.post('/utilities/data', data);
  },

  async getDataPlans(network: string) {
    return httpClient.get(`/utilities/data-plans?network=${encodeURIComponent(network)}`);
  },

  async getTransactionHistory() {
    return httpClient.get('/utilities/history');
  },
};

// Gift Cards API
export const giftCardsApi = {
  async getQuote(data: { cardType:string; amount:number; currency:string }) {
    return httpClient.post('/giftcards/quote', data);
  },
  async getAvailableCards() {
    return httpClient.get('/giftcards/available');
  },

  async getRates() {
    return httpClient.get('/giftcards/rates');
  },

  async buyCard(data: {
    quoteId: string;
    cardType: string;
    amount: number;
    currency: string;
    transactionPin?: string;
  }) {
    return httpClient.post('/giftcards/buy', data);
  },

  async sellCard(data: {
    cardType: string;
    amount: number;
    currency: string;
    cardCode: string;
    cardPin?: string;
    cardImage?: string;
  }) {
    return httpClient.post('/giftcards/sell', data);
  },

  async redeemCard(data: {
    code: string;
  }) {
    return httpClient.post('/giftcards/redeem', data);
  },

  async getMyCards() {
    return httpClient.get('/giftcards/my-cards');
  },

  async getTransactions() {
    return httpClient.get('/giftcards/transactions');
  },
};

// Crypto API
export const cryptoApi = {
  async getAssets() {
    return httpClient.get('/crypto/assets');
  },

  async getPrices() {
    return httpClient.get('/crypto/prices');
  },

  async getNetworks() {
    return httpClient.get('/crypto/networks');
  },

  async getAddressBook() {
    return httpClient.get('/crypto/address-book');
  },

  async saveAddressBookEntry(data: { label: string; crypto: string; network: string; address: string }) {
    return httpClient.post('/crypto/address-book', data);
  },

  async deleteAddressBookEntry(id: string) {
    return httpClient.delete(`/crypto/address-book/${encodeURIComponent(id)}`);
  },

  async getWalletAddress(
    crypto: string,
    options?: boolean | { network?: string; refresh?: boolean }
  ) {
    const params = new URLSearchParams();
    if (typeof options === 'boolean') {
      if (options) params.set('refresh', 'true');
    } else if (options) {
      if (options.network) params.set('network', options.network);
      if (options.refresh) params.set('refresh', 'true');
    }
    const qs = params.toString();
    return httpClient.get(`/crypto/wallet/${encodeURIComponent(crypto)}${qs ? `?${qs}` : ''}`);
  },

  async buy(data: {
    crypto: string;
    amount: number;
    paymentMethod: string;
    transactionPin?: string;
  }) {
    return httpClient.post('/crypto/buy', data);
  },

  async sell(data: {
    crypto: string;
    amount: number;
    destination: string;
    transactionPin?: string;
  }) {
    return httpClient.post('/crypto/sell', data);
  },

  async swap(data: {
    fromCrypto: string;
    toCrypto: string;
    amount: number;
    transactionPin?: string;
  }) {
    return httpClient.post('/crypto/swap', data);
  },

  async getTransactions() {
    return httpClient.get('/crypto/transactions');
  },

  async syncDeposits() {
    return httpClient.post('/crypto/sync-deposits', {});
  },

  async withdraw(data: {
    crypto: string;
    amount: number;
    address: string;
    network?: string;
    transactionPin?: string;
  }) {
    return httpClient.post('/crypto/withdraw', data);
  },
};

// Logistics API
export const logisticsApi = {
  async getPlaceSuggestions(query: string) {
    return httpClient.get(`/logistics/place-suggestions?q=${encodeURIComponent(query)}`);
  },
  async createShipment(data: {
    pickupAddress: string;
    deliveryAddress: string;
    recipientName: string;
    recipientPhone: string;
    itemDescription: string;
    weight: number;
    serviceType?: 'standard' | 'express' | 'sameDay';
    paymentMethod?: 'wallet' | 'crypto';
    cryptoCoin?: 'btc' | 'eth' | 'usdt' | 'usdc' | 'sol' | 'bnb';
    deliveryCategory?: 'parcel' | 'document' | 'business';
    deliveryMode?: 'door_to_door' | 'interstate';
    scheduledDate?: string | null;
    itemValue?: number;
    transactionPin?: string;
  }) {
    return httpClient.post('/logistics/shipments', data);
  },

  async trackShipment(trackingNumber: string) {
    return httpClient.get(`/logistics/track/${encodeURIComponent(trackingNumber)}`);
  },

  async getShipments() {
    return httpClient.get('/logistics/shipments');
  },

  async calculateRate(data: {
    pickupLocation: string;
    deliveryLocation: string;
    weight: number;
    serviceType?: 'standard' | 'express' | 'sameDay';
    deliveryCategory?: 'parcel' | 'document' | 'business';
    deliveryMode?: 'door_to_door' | 'interstate';
  }) {
    return httpClient.post('/logistics/calculate-rate', data);
  },

  async cancelShipment(shipmentId: string) {
    return httpClient.post(`/logistics/shipments/${encodeURIComponent(shipmentId)}/cancel`, {});
  },
};

// Fuel & Gas API
export const fuelApi = {
  async getPrices() {
    return httpClient.get('/fuel/prices');
  },

  async createOrder(data: {
    type: 'fuel' | 'gas';
    subtype: 'pms' | 'ago' | string;
    quantity: number;
    deliveryAddress: string;
    phoneNumber: string;
    priority?: 'normal' | 'high';
    scheduledDate?: string;
    customerNotes?: string;
    transactionPin?: string;
  }) {
    return httpClient.post('/fuel/orders', data);
  },

  async getOrders() {
    return httpClient.get('/fuel/orders');
  },

  async trackOrder(orderId: string) {
    return httpClient.get(`/fuel/orders/${orderId}/track`);
  },

  async cancelOrder(orderId: string) {
    return httpClient.post(`/fuel/orders/${orderId}/cancel`, {});
  },
};

// Notifications API
export const notificationsApi = {
  async getAll() {
    return httpClient.get('/notifications');
  },

  async markAsRead(id: string) {
    return httpClient.patch(`/notifications/${id}/read`, {});
  },

  async markAllAsRead() {
    return httpClient.post('/notifications/read-all', {});
  },

  async delete(id: string) {
    return httpClient.delete(`/notifications/${id}`);
  },

  async getPreferences() {
    return httpClient.get('/notifications/preferences');
  },

  async updatePreferences(data: any) {
    return httpClient.put('/notifications/preferences', data);
  },
};

// Support API
export const supportApi = {
  async createTicket(data: {
    subject: string;
    message: string;
    category: string;
    attachments?: string[];
  }) {
    return httpClient.post('/support/tickets', data);
  },

  async getTickets() {
    return httpClient.get('/support/tickets');
  },

  async getTicket(id: string) {
    return httpClient.get(`/support/tickets/${id}`);
  },

  async replyToTicket(id: string, message: string) {
    return httpClient.post(`/support/tickets/${id}/reply`, { message });
  },

  async closeTicket(id: string) {
    return httpClient.post(`/support/tickets/${id}/close`, {});
  },

  async getFAQs() {
    return httpClient.get('/support/faqs');
  },

  async searchFAQs(query: string) {
    return httpClient.get(`/support/faqs/search?q=${encodeURIComponent(query)}`);
  },

  async getChatSession() {
    return httpClient.get('/support/chat/session');
  },

  async sendChatMessage(data: { message: string; ticketId?: string }) {
    return httpClient.post('/support/chat/send', data);
  },
};

// Admin API (for admin dashboard)
export const adminApi = {
  // Users
  async getUsers(params?: { page?: number; limit?: number; search?: string; status?: string; kycStatus?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/users?${query}`);
  },

  async getUser(id: string) {
    return httpClient.get(`/admin/users/${id}`);
  },

  async updateUser(id: string, data: any) {
    return httpClient.put(`/admin/users/${id}`, data);
  },

  async suspendUser(id: string, reason: string) {
    return httpClient.post(`/admin/users/${id}/suspend`, { reason });
  },

  async adjustUserWallet(id: string, data: { type: 'credit' | 'debit'; amount: number; reason: string }) {
    return httpClient.post(`/admin/users/${id}/wallet-adjust`, data);
  },

  async resetUserPin(id: string) {
    return httpClient.post(`/admin/users/${id}/reset-pin`, {});
  },

  async sendUserNotification(id: string, data: { title: string; message: string; type?: string; sendEmail?: boolean; sendSms?: boolean }) {
    return httpClient.post(`/admin/users/${id}/notify`, data);
  },

  // Transactions
  async getTransactions(params?: { page?: number; limit?: number; status?: string; type?: string; category?: string; search?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/transactions?${query}`);
  },

  async getTransaction(id: string) {
    return httpClient.get(`/admin/transactions/${id}`);
  },

  async updateTransactionStatus(id: string, data: { status: string; note?: string }) {
    return httpClient.patch(`/admin/transactions/${id}/status`, data);
  },

  async syncUserCryptoDeposits(userId: string) {
    return httpClient.post(`/admin/users/${encodeURIComponent(userId)}/sync-crypto-deposits`, {});
  },

  // Rider / Driver Fleet
  async getDrivers() {
    return httpClient.get('/admin/drivers');
  },

  async createDriver(data: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    password: string;
    vehicleType?: string;
    vehiclePlate?: string;
    zone?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    licensePhotoUrl?: string;
  }) {
    return httpClient.post('/admin/drivers', data);
  },

  async updateDriver(id: string, data: {
    vehicleType?: string;
    vehiclePlate?: string;
    zone?: string;
    availabilityStatus?: 'online' | 'busy' | 'offline';
    isActive?: boolean;
    phone?: string;
  }) {
    return httpClient.patch(`/admin/drivers/${encodeURIComponent(id)}`, data);
  },

  // Gift Cards
  async getGiftCardSales(params?: { status?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/giftcards/sales?${query}`);
  },

  async createGiftCardSale(data: {
    userId: string;
    cardType: string;
    cardValue: number;
    cardCurrency: string;
    rate?: number;
    cardCode?: string;
    cardPin?: string;
    cardImage?: string;
    note?: string;
  }) {
    return httpClient.post('/admin/giftcards/sales', data);
  },

  async updateGiftCardRate(cardType: string, rate: number) {
    return httpClient.put(`/admin/giftcards/rates/${cardType}`, { rate });
  },

  async approveGiftCardSale(id: string) {
    return httpClient.post(`/admin/giftcards/sales/${id}/approve`, {});
  },

  async rejectGiftCardSale(id: string, reason?: string) {
    return httpClient.post(`/admin/giftcards/sales/${id}/reject`, { note: reason, reason });
  },

  async getOperationOrders() {
    return httpClient.get('/admin/orders');
  },

  async getFuelOrders(params?: { status?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/fuel/orders?${query}`);
  },

  async createFuelOrder(data: {
    userId: string;
    type: string;
    subtype: string;
    quantity: number;
    deliveryAddress: string;
    phoneNumber: string;
    priority?: string;
    scheduledDate?: string;
    customerNotes?: string;
    assignedTo?: string;
  }) {
    return httpClient.post('/admin/fuel/orders', data);
  },

  async updateFuelOrderStatus(id: string, data: { status: string; note?: string; assignedTo?: string; proofUrl?: string }) {
    return httpClient.patch(`/admin/fuel/orders/${id}/status`, data);
  },

  async createShipment(data: {
    userId: string;
    pickupAddress: string;
    deliveryAddress: string;
    recipientName: string;
    recipientPhone: string;
    itemDescription: string;
    weight: number;
    serviceType?: string;
    deliveryCategory?: string;
    deliveryMode?: string;
    scheduledDate?: string;
    assignedTo?: string;
    notes?: string;
  }) {
    return httpClient.post('/admin/logistics/shipments', data);
  },

  async assignShipment(id: string, data: { assignedTo: string; note?: string }) {
    return httpClient.post(`/logistics/shipments/${id}/assign`, {
      assignedTo: data.assignedTo,
      notes: data.note
    });
  },

  async updateShipmentStatus(id: string, data: { status: string; note?: string; proofUrl?: string }) {
    return httpClient.patch(`/logistics/shipments/${id}/status`, {
      status: data.status,
      notes: data.note,
      proof: data.proofUrl || undefined
    });
  },

  // Support
  async getSupportTickets(params?: { status?: string; priority?: string; category?: string; search?: string; limit?: number }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/support/tickets?${query}`);
  },

  async updateSupportTicket(id: string, data: { status?: string; priority?: string; assignedTo?: string; adminNotes?: string }) {
    return httpClient.patch(`/admin/support/tickets/${id}`, data);
  },

  async replySupportTicket(id: string, data: { message: string; status?: string; assignedTo?: string }) {
    return httpClient.post(`/admin/support/tickets/${id}/reply`, data);
  },

  async transferSupportTicket(id: string, data: { staffId: string; note?: string; notifyCustomer?: boolean }) {
    return httpClient.post(`/admin/support/tickets/${id}/transfer`, data);
  },

  // Settings
  async getSettings() {
    return httpClient.get('/admin/settings');
  },

  async updateSettings(data: any) {
    return httpClient.put('/admin/settings', data);
  },

  // Export
  getExportUrl(type: 'transactions' | 'users' | 'operations') {
    return `${API_BASE_URL}/admin/export?type=${encodeURIComponent(type)}`;
  },

  // Broadcast & Audit Logs
  async broadcastNotification(data: { title: string; message: string; segment?: string; type?: string }) {
    return httpClient.post('/admin/notifications/broadcast', data);
  },

  async getAuditLogs(params?: { limit?: number; action?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/audit-logs?${query}`);
  },

  // Analytics
  async getDashboardStats() {
    return httpClient.get('/admin/analytics/dashboard');
  },

  async getRevenueReport(params?: { startDate?: string; endDate?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/analytics/revenue?${query}`);
  },

  async getReportsOverview(params?: { days?: number }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/reports/overview?${query}`);
  },

  // Crypto Loans
  async getLoans(params?: { status?: string; limit?: number }) {
    const query = new URLSearchParams(params as any).toString();
    return httpClient.get(`/admin/loans${query ? `?${query}` : ''}`);
  },

  async approveLoan(id: string, note?: string) {
    return httpClient.post(`/admin/loans/${id}/approve`, { note });
  },

  async rejectLoan(id: string, reason?: string) {
    return httpClient.post(`/admin/loans/${id}/reject`, { reason });
  },

  async liquidateLoan(id: string, data?: { reason?: string; force?: boolean }) {
    return httpClient.post(`/admin/loans/${id}/liquidate`, data || {});
  },
};

export const loansApi = {
  async getConfig() {
    return httpClient.get('/loans/config');
  },

  async getQuote(data: {
    collateralSymbol: string;
    collateralAmount: number;
    tenureDays: number;
    requestedPrincipalNgn?: number;
  }) {
    return httpClient.post('/loans/quote', data);
  },

  async getMyLoans() {
    return httpClient.get('/loans');
  },

  async apply(data: {
    collateralSymbol: string;
    collateralAmount: number;
    principalNgn: number;
    tenureDays: number;
    transactionPin: string;
  }) {
    return httpClient.post('/loans', data);
  },

  async cancel(id: string, reason?: string) {
    return httpClient.post(`/loans/${id}/cancel`, { reason });
  },

  async repay(id: string, data: { amountNgn: number; transactionPin: string }) {
    return httpClient.post(`/loans/${id}/repay`, data);
  },

  async topUpCollateral(id: string, data: { amount: number; transactionPin: string }) {
    return httpClient.post(`/loans/${id}/top-up`, data);
  },
};

export const cardsApi = {
  async getConfig() {
    return httpClient.get('/cards/config');
  },
  async getCards() {
    return httpClient.get('/cards');
  },
  async createCard(data: { currency: 'USD' | 'NGN'; amount: number; label?: string; transactionPin: string }) {
    return httpClient.post('/cards', data);
  },
  async revealCard(id: string, transactionPin: string) {
    return httpClient.post(`/cards/${id}/reveal`, { transactionPin });
  },
  async fundCard(id: string, data: { amount: number; transactionPin: string }) {
    return httpClient.post(`/cards/${id}/fund`, data);
  },
  async withdrawCard(id: string, data: { amount: number; transactionPin: string }) {
    return httpClient.post(`/cards/${id}/withdraw`, data);
  },
  async freezeCard(id: string) {
    return httpClient.post(`/cards/${id}/freeze`, {});
  },
  async unfreezeCard(id: string) {
    return httpClient.post(`/cards/${id}/unfreeze`, {});
  },
  async terminateCard(id: string, transactionPin: string) {
    return httpClient.post(`/cards/${id}/terminate`, { transactionPin });
  },
  async getTransactions(id: string) {
    return httpClient.get(`/cards/${id}/transactions`);
  },
};

// WebSocket for real-time updates
export class WebSocketService {
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private listeners: Map<string, ((data: any) => void)[]> = new Map();

  connect(token: string) {
    const wsUrl = import.meta.env.VITE_WS_URL || 'wss://api.nadidigital.com/ws';
    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      this.ws?.send(JSON.stringify({ type: 'auth', token }));
      console.log('WebSocket connected');
      this.reconnectAttempts = 0;
    };

    this.ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      this.emit(data.type, data.payload);
    };

    this.ws.onclose = () => {
      if (this.reconnectAttempts < this.maxReconnectAttempts) {
        setTimeout(() => {
          this.reconnectAttempts++;
          this.connect(token);
        }, 3000 * this.reconnectAttempts);
      }
    };

    this.ws.onerror = (error) => {
      console.error('WebSocket error:', error);
    };
  }

  disconnect() {
    this.ws?.close();
    this.ws = null;
  }

  on(event: string, callback: (data: any) => void) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)?.push(callback);
  }

  off(event: string, callback: (data: any) => void) {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      const index = callbacks.indexOf(callback);
      if (index > -1) {
        callbacks.splice(index, 1);
      }
    }
  }

  private emit(event: string, data: any) {
    const callbacks = this.listeners.get(event);
    callbacks?.forEach((callback) => callback(data));
  }

  send(type: string, payload: any) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type, payload }));
    }
  }
}

export const driverApi = {
  async getTasks() {
    return httpClient.get('/logistics/driver/tasks');
  },

  async getProfile() {
    return httpClient.get('/logistics/driver/profile');
  },

  async updateProfile(data: {
    availabilityStatus?: 'online' | 'busy' | 'offline';
    vehicleType?: string;
    vehiclePlate?: string;
    zone?: string;
  }) {
    return httpClient.patch('/logistics/driver/profile', data);
  },

  async updateTask(id: string, data: { status: string; note?: string; proofUrl?: string; module?: 'logistics' | 'fuel' }) {
    return httpClient.patch(`/logistics/driver/tasks/${id}`, data);
  },

  async declineTask(id: string, data: { module: 'logistics' | 'fuel'; reason?: string }) {
    return httpClient.post(`/logistics/driver/tasks/${id}/decline`, data);
  },

  async completeOnboarding(data: {
    currentPassword?: string;
    newPassword?: string;
    phone: string;
    vehicleType: string;
    vehiclePlate: string;
    zone?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    licensePhotoUrl?: string;
    profilePhotoUrl?: string;
    acceptedAgreement: boolean;
  }) {
    return httpClient.post('/logistics/driver/onboarding/complete', data);
  }
};

export const wsService = new WebSocketService();

// Export all APIs
export const api = {
  auth: authApi,
  wallet: walletApi,
  utilities: utilitiesApi,
  giftCards: giftCardsApi,
  crypto: cryptoApi,
  loans: loansApi,
  logistics: logisticsApi,
  fuel: fuelApi,
  driver: driverApi,
  notifications: notificationsApi,
  support: supportApi,
  admin: adminApi,
  ws: wsService,
  http: httpClient,
};

export default api;
