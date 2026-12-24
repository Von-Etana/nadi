jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
}));

jest.mock('../services/notification', () => ({
  createNotification: jest.fn().mockResolvedValue(true)
}));

jest.mock('../utils/pinGuard', () => ({
  verifyUserTransactionPin: jest.fn()
}));

jest.mock('../services/cryptoPricing', () => ({
  getCryptoSettings: jest.fn().mockResolvedValue({}),
  getResolvedMarketRates: jest.fn().mockResolvedValue({
    baseRates: { btc: 100000000, eth: 5000000, usdt: 1500 },
    sources: { btc: 'quidax', eth: 'quidax', usdt: 'quidax' },
    lastUpdated: '2026-12-24T00:00:00.000Z'
  })
}));

jest.mock('../utils/supabase', () => ({
  from: jest.fn(),
  rpc: jest.fn()
}));

const supabase = require('../utils/supabase');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { createNotification } = require('../services/notification');
const {
  computeLoanQuote,
  enrichLoanWithLiveMetrics,
  shouldAutoApproveLoan,
  validateLoanSettingsInput,
  checkLoanMarginCalls
} = require('../services/loanMonitor');
const loansRouter = require('./loans');

const getRouteHandler = (path, method = 'post') => {
  const layer = loansRouter.stack.find((r) => r.route?.path === path && r.route?.methods[method]);
  if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

const createRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis()
});

function mockSettingsRow(settingsValue) {
  return {
    select: jest.fn(() => ({
      eq: jest.fn(() => ({
        maybeSingle: jest.fn().mockResolvedValue({ data: settingsValue ? { value: settingsValue } : null, error: null })
      }))
    }))
  };
}

describe('Crypto Loan Service & Routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('computeLoanQuote & settings validation', () => {
    test('calculates max 80% LTV, pro-rata interest, and total repayable accurately', () => {
      const quote = computeLoanQuote({
        collateralSymbol: 'usdt',
        collateralAmount: 100,
        requestedPrincipalNgn: 120000,
        tenureDays: 30,
        unitPriceNgn: 1500,
        settings: { monthlyInterestRatePercent: 5, maxLtvPercent: 80, approvalMode: 'automatic' }
      });

      expect(quote.collateralValueNgn).toBe(150000);
      expect(quote.maxBorrowableNgn).toBe(120000);
      expect(quote.initialLtvPercent).toBe(80);
      expect(quote.interestNgn).toBe(6000);
      expect(quote.totalRepayableNgn).toBe(126000);
    });

    test('validates admin loan settings correctly', () => {
      expect(validateLoanSettingsInput({ approvalMode: 'manual', monthlyInterestRatePercent: 4, maxLtvPercent: 80 })).toEqual([]);
      expect(validateLoanSettingsInput({ maxLtvPercent: 85 }).length).toBeGreaterThan(0);
      expect(validateLoanSettingsInput({ approvalMode: 'instant' }).length).toBeGreaterThan(0);
    });

    test('enriches active loan with margin_call and liquidatable health statuses', () => {
      const baseLoan = {
        id: 'loan-1',
        status: 'active',
        collateral_symbol: 'usdt',
        collateral_amount: 100,
        collateral_price_ngn: 1500,
        total_repayable_ngn: 126000,
        amount_repaid_ngn: 0,
        due_date: new Date(Date.now() + 86400000 * 10).toISOString()
      };

      const marginCall = enrichLoanWithLiveMetrics(baseLoan, { usdt: 1450 });
      expect(marginCall.healthStatus).toBe('margin_call');
      expect(marginCall.currentLtvPercent).toBe(86.9);

      const liquidatable = enrichLoanWithLiveMetrics(baseLoan, { usdt: 1300 });
      expect(liquidatable.healthStatus).toBe('liquidatable');
      expect(liquidatable.currentLtvPercent).toBe(96.92);
    });
  });

  describe('POST /api/v1/loans', () => {
    test('rejects loan request exceeding 80% LTV', async () => {
      verifyUserTransactionPin.mockResolvedValue({ valid: true });
      supabase.from.mockImplementation((table) => {
        if (table === 'operational_settings') {
          return mockSettingsRow({ enabled: true, approvalMode: 'automatic', maxLtvPercent: 80, monthlyInterestRatePercent: 5, allowedTenuresDays: [30], minLoanNgn: 10000, maxLoanNgn: 5000000, maxActiveLoansPerUser: 3 });
        }
        if (table === 'crypto_loans') {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                in: jest.fn().mockResolvedValue({ count: 0, error: null })
              }))
            }))
          };
        }
        return mockSettingsRow(null);
      });

      const handler = getRouteHandler('/', 'post');
      const req = {
        user: { id: 'user-1', kyc_status: 'verified' },
        body: {
          collateralSymbol: 'usdt',
          collateralAmount: 100,
          principalNgn: 130000, // 86.67% LTV > 80%
          tenureDays: 30,
          transactionPin: '1234'
        },
        app: { get: () => null }
      };
      const res = createRes();

      await handler(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        success: false,
        message: expect.stringContaining('80% LTV')
      }));
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    test('auto-approves and calls request_crypto_loan RPC with p_auto_approve = true', async () => {
      verifyUserTransactionPin.mockResolvedValue({ valid: true });
      supabase.from.mockImplementation((table) => {
        if (table === 'operational_settings') {
          return mockSettingsRow({ enabled: true, approvalMode: 'automatic', maxLtvPercent: 80, monthlyInterestRatePercent: 5, allowedTenuresDays: [30], minLoanNgn: 10000, maxLoanNgn: 5000000, maxActiveLoansPerUser: 3 });
        }
        if (table === 'crypto_loans') {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                in: jest.fn().mockResolvedValue({ count: 0, error: null })
              }))
            }))
          };
        }
        return mockSettingsRow(null);
      });
      supabase.rpc.mockResolvedValue({
        data: {
          success: true,
          loan: {
            id: 'loan-1',
            reference: 'LN-TEST',
            collateral_symbol: 'usdt',
            collateral_amount: 100,
            principal_ngn: 100000,
            total_repayable_ngn: 105000,
            amount_repaid_ngn: 0,
            status: 'active',
            approval_mode: 'automatic'
          }
        },
        error: null
      });

      const handler = getRouteHandler('/', 'post');
      const req = {
        user: { id: 'user-1', kyc_status: 'verified' },
        body: {
          collateralSymbol: 'usdt',
          collateralAmount: 100,
          principalNgn: 100000,
          tenureDays: 30,
          transactionPin: '1234'
        },
        app: { get: () => null }
      };
      const res = createRes();

      await handler(req, res);

      expect(supabase.rpc).toHaveBeenCalledWith('request_crypto_loan', expect.objectContaining({
        p_auto_approve: true,
        p_principal_ngn: 100000,
        p_collateral_symbol: 'usdt',
        p_collateral_amount: 100
      }));
      expect(res.status).toHaveBeenCalledWith(201);
      expect(createNotification).toHaveBeenCalled();
    });

    test('queues for manual review when approvalMode is manual', async () => {
      verifyUserTransactionPin.mockResolvedValue({ valid: true });
      supabase.from.mockImplementation((table) => {
        if (table === 'operational_settings') {
          return mockSettingsRow({ enabled: true, approvalMode: 'manual', maxLtvPercent: 80, monthlyInterestRatePercent: 5, allowedTenuresDays: [30], minLoanNgn: 10000, maxLoanNgn: 5000000, maxActiveLoansPerUser: 3 });
        }
        if (table === 'crypto_loans') {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                in: jest.fn().mockResolvedValue({ count: 0, error: null })
              }))
            }))
          };
        }
        return mockSettingsRow(null);
      });
      supabase.rpc.mockResolvedValue({
        data: {
          success: true,
          loan: {
            id: 'loan-2',
            reference: 'LN-MANUAL',
            collateral_symbol: 'usdt',
            collateral_amount: 100,
            principal_ngn: 90000,
            total_repayable_ngn: 94500,
            amount_repaid_ngn: 0,
            status: 'pending_approval',
            approval_mode: 'manual'
          }
        },
        error: null
      });

      const handler = getRouteHandler('/', 'post');
      const req = {
        user: { id: 'user-1', kyc_status: 'verified' },
        body: {
          collateralSymbol: 'usdt',
          collateralAmount: 100,
          principalNgn: 90000,
          tenureDays: 30,
          transactionPin: '1234'
        },
        app: { get: () => null }
      };
      const res = createRes();

      await handler(req, res);

      expect(supabase.rpc).toHaveBeenCalledWith('request_crypto_loan', expect.objectContaining({
        p_auto_approve: false
      }));
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  describe('checkLoanMarginCalls', () => {
    test('sends alert when LTV crosses margin call threshold and respects cooldown', async () => {
      const updateEq = jest.fn().mockResolvedValue({ error: null });
      supabase.from.mockImplementation((table) => {
        if (table === 'operational_settings') {
          return mockSettingsRow({ marginCallLtvPercent: 85, liquidationLtvPercent: 92 });
        }
        if (table === 'crypto_loans') {
          return {
            select: jest.fn(() => ({
              eq: jest.fn().mockResolvedValue({
                data: [
                  {
                    id: 'loan-alert',
                    user_id: 'user-1',
                    reference: 'LN-ALERT',
                    status: 'active',
                    collateral_symbol: 'usdt',
                    collateral_amount: 100, // 100 * 1500 = 150k
                    total_repayable_ngn: 130000, // 86.67% LTV
                    amount_repaid_ngn: 0,
                    last_margin_call_at: null
                  },
                  {
                    id: 'loan-cooldown',
                    user_id: 'user-2',
                    reference: 'LN-COOL',
                    status: 'active',
                    collateral_symbol: 'usdt',
                    collateral_amount: 100,
                    total_repayable_ngn: 130000,
                    amount_repaid_ngn: 0,
                    last_margin_call_at: new Date().toISOString()
                  }
                ],
                error: null
              })
            })),
            update: jest.fn(() => ({ eq: updateEq }))
          };
        }
        return mockSettingsRow(null);
      });

      const summary = await checkLoanMarginCalls();
      expect(summary.checked).toBe(2);
      expect(summary.marginCallsSent).toBe(1);
      expect(summary.skipped).toBe(1);
      expect(createNotification).toHaveBeenCalledTimes(1);
    });

    test('hybrid auto-approval cap routes loans above cap to manual review', () => {
      const cfg = { approvalMode: 'automatic', autoApprovalMaxNgn: 500000 };
      expect(shouldAutoApproveLoan(cfg, 400000)).toBe(true);
      expect(shouldAutoApproveLoan(cfg, 500000)).toBe(true);
      expect(shouldAutoApproveLoan(cfg, 500001)).toBe(false);
    });

    test('computes overdue grace period and late penalty accurately', () => {
      const twoDaysOverdue = {
        id: 'loan-g',
        status: 'active',
        collateral_symbol: 'usdt',
        collateral_amount: 100,
        collateral_price_ngn: 1500,
        total_repayable_ngn: 100000,
        amount_repaid_ngn: 0,
        due_date: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
      };
      const inGrace = enrichLoanWithLiveMetrics(twoDaysOverdue, { usdt: 1500 }, { gracePeriodDays: 3, latePenaltyPercentPerDay: 0.5 });
      expect(inGrace.inGracePeriod).toBe(true);
      expect(inGrace.estimatedLatePenaltyNgn).toBe(0);
      expect(inGrace.healthStatus).toBe('margin_call');

      const fiveDaysOverdue = {
        ...twoDaysOverdue,
        due_date: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString()
      };
      const pastGrace = enrichLoanWithLiveMetrics(fiveDaysOverdue, { usdt: 1500 }, { gracePeriodDays: 3, latePenaltyPercentPerDay: 0.5 });
      expect(pastGrace.inGracePeriod).toBe(false);
      expect(pastGrace.estimatedLatePenaltyNgn).toBe(1000); // 2 penalty days * 0.5% * 100,000
      expect(pastGrace.healthStatus).toBe('liquidatable');
    });
  });
});
