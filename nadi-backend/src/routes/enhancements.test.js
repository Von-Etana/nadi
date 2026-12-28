const express = require('express');

const mockSendEmail = jest.fn().mockResolvedValue(true);
const mockSendSMS = jest.fn().mockResolvedValue(true);

jest.mock('../services/email', () => ({ sendEmail: (...args) => mockSendEmail(...args) }));
jest.mock('../services/sms', () => ({ sendSMS: (...args) => mockSendSMS(...args) }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('qrcode', () => ({ toDataURL: jest.fn().mockResolvedValue('data:image/png;base64,MOCKQR') }));

const mockAuthUser = {
  id: 'user-1',
  email: 'user1@example.com',
  first_name: 'Nadi',
  last_name: 'Customer',
  role: 'admin',
  is_active: true,
  is_email_verified: false,
  kyc_status: 'pending',
  kyc_documents: [],
  preferences: {}
};

jest.mock('../middleware/auth', () => ({
  auth: (req, _res, next) => {
    req.user = { ...mockAuthUser };
    next();
  },
  authorize: (...roles) => (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    next();
  }
}));

const mockFrom = jest.fn();
jest.mock('../utils/supabase', () => ({
  from: (...args) => mockFrom(...args),
  rpc: jest.fn()
}));

const mockAxiosGet = jest.fn();
jest.mock('axios', () => ({
  create: () => ({
    get: jest.fn().mockRejectedValue(new Error('Quidax offline')),
    post: jest.fn().mockRejectedValue(new Error('Quidax offline'))
  }),
  get: (...args) => mockAxiosGet(...args),
  post: jest.fn()
}));

function makeReq(app, method, url, body = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body)
      })
        .then(async (res) => {
          const data = await res.json();
          server.close(() => resolve({ status: res.status, data }));
        })
        .catch((err) => server.close(() => reject(err)));
    });
  });
}

describe('Notification, Crypto, Auth KYC/Email, and Admin Enhancements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthUser.role = 'admin';
    mockAuthUser.is_email_verified = false;
  });

  test('createNotification normalizes user_id and object user and selects email, phone', async () => {
    const inserted = [];
    let selectedCols = null;

    mockFrom.mockImplementation((table) => {
      if (table === 'notification_preferences') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
      }
      if (table === 'notifications') {
        return { insert: async (row) => { inserted.push(row); return { error: null }; } };
      }
      if (table === 'users') {
        return {
          select: (cols) => {
            selectedCols = cols;
            return { eq: () => ({ maybeSingle: async () => ({ data: { email: 'a@b.com', phone: '+234800' } }) }) };
          }
        };
      }
      return {};
    });

    const { createNotification } = require('../services/notification');
    const r1 = await createNotification({ user_id: 'u-100', type: 'account', title: 'Hi', message: 'Test' });
    const r2 = await createNotification({ user: { id: 'u-200' }, type: 'account', title: 'Hi', message: 'Test', channels: { inApp: true, email: true, sms: true } });

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(inserted[0].user_id).toBe('u-100');
    expect(inserted[1].user_id).toBe('u-200');
    expect(selectedCols).toBe('email, phone');
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendSMS).toHaveBeenCalledTimes(1);
  });

  test('crypto GET /prices reports informational fallback rates while wallet address fails closed', async () => {
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        bitcoin: { ngn: 150000000, usd: 95000, ngn_24h_change: 2.345 },
        ethereum: { ngn: 5000000, usd: 3200, ngn_24h_change: -1.1 },
        tether: { ngn: 1650, usd: 1, ngn_24h_change: 0.05 },
        'usd-coin': { ngn: 1650, usd: 1, ngn_24h_change: 0.01 },
        solana: { ngn: 310000, usd: 190, ngn_24h_change: 4.2 },
        binancecoin: { ngn: 1050000, usd: 640, ngn_24h_change: 1.5 }
      }
    });

    mockFrom.mockImplementation((table) => {
      if (table === 'operational_settings') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  value: {
                    buyMarginPercent: 2,
                    sellMarginPercent: -2,
                    customPrices: { usdt: 1700 }
                  }
                }
              })
            })
          })
        };
      }
      if (table === 'users') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { preferences: {} } })
            })
          })
        };
      }
      return {};
    });

    const cryptoRouter = require('./crypto');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/crypto', cryptoRouter);

    const priceRes = await makeReq(app, 'GET', '/api/v1/crypto/prices');
    expect(priceRes.status).toBe(200);
    expect(priceRes.data.prices.BTC.ngn).toBe(150000000);
    expect(priceRes.data.prices.BTC.source).toBe('coingecko');
    expect(priceRes.data.prices.BTC.change24h).toBe(2.35);
    expect(priceRes.data.prices.USDT.ngn).toBe(1700);
    expect(priceRes.data.prices.USDT.source).toBe('admin_override');

    const walletRes = await makeReq(app, 'GET', '/api/v1/crypto/wallet/btc');
    expect(walletRes.status).toBe(503);
    expect(walletRes.data.address).toBeUndefined();
  });

  test('admin broadcast, audit-logs, and reset-pin endpoints work cleanly', async () => {
    const bulkInserted = [];
    const auditInserted = [];

    mockFrom.mockImplementation((table) => {
      if (table === 'users') {
        return {
          select: () => ({
            eq: () => {
              const p = Promise.resolve({ data: [{ id: 'u1' }, { id: 'u2' }], error: null });
              p.maybeSingle = async () => ({ data: { id: 'u1', role: 'user' }, error: null });
              return p;
            }
          }),
          update: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({ data: { id: 'u1', email: 'u1@example.com' }, error: null })
              })
            })
          })
        };
      }
      if (table === 'notifications') {
        return {
          insert: async (rows) => {
            bulkInserted.push(rows);
            return { error: null };
          }
        };
      }
      if (table === 'notification_preferences') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
      }
      if (table === 'admin_audit_logs') {
        return {
          insert: async (row) => {
            auditInserted.push(row);
            return { error: null };
          },
          select: () => ({
            order: () => ({
              limit: async () => ({ data: [{ id: 'log-1', action: 'user.pin_reset', admin_email: 'user1@example.com' }], error: null })
            })
          })
        };
      }
      return {};
    });

    const adminRouter = require('./admin');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/admin', adminRouter);

    const bcRes = await makeReq(app, 'POST', '/api/v1/admin/notifications/broadcast', {
      title: 'Maintenance',
      message: 'Brief maintenance tonight',
      segment: 'active'
    });
    expect(bcRes.status).toBe(200);
    expect(bcRes.data.count).toBe(2);
    expect(bulkInserted[0]).toHaveLength(2);

    const pinRes = await makeReq(app, 'POST', '/api/v1/admin/users/u1/reset-pin', {});
    expect(pinRes.status).toBe(200);
    expect(pinRes.data.success).toBe(true);

    const auditRes = await makeReq(app, 'GET', '/api/v1/admin/audit-logs');
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.logs).toHaveLength(1);
    expect(auditInserted.length).toBeGreaterThanOrEqual(2);
  });

  test('auth KYC BVN & email verification round-trip succeeds', async () => {
    process.env.EMAIL_VERIFICATION_SECRET = 'test-email-secret-key';
    mockFrom.mockImplementation((table) => {
      if (table === 'users') {
        return {
          update: () => ({
            eq: async () => ({ error: null })
          })
        };
      }
      if (table === 'notifications') {
        return { insert: async () => ({ error: null }) };
      }
      if (table === 'notification_preferences') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
      }
      return {};
    });

    const authRouter = require('./auth');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', authRouter);

    const bvnRes = await makeReq(app, 'POST', '/api/v1/auth/kyc/bvn', { bvn: '12345678901' });
    expect(bvnRes.status).toBe(200);
    expect(bvnRes.data.kycStatus).toBe('in_review');

    const sendRes = await makeReq(app, 'POST', '/api/v1/auth/email/send-verification', {});
    expect(sendRes.status).toBe(200);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);

    const verifyUrl = mockSendEmail.mock.calls[0][0].data.verifyUrl;
    const token = new URL(verifyUrl).searchParams.get('verifyEmail');
    const verifyRes = await makeReq(app, 'POST', '/api/v1/auth/email/verify', { token });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.data.isEmailVerified).toBe(true);
  });
});
