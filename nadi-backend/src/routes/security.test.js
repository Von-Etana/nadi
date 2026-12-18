const bcrypt = require('bcryptjs');

const mockFrom = jest.fn();
jest.mock('../utils/supabase', () => ({
  from: (...args) => mockFrom(...args)
}));

jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn()
}));

const mockReconcileGiftCard = jest.fn().mockResolvedValue({ settled: true });
jest.mock('../services/giftcardPurchases', () => ({
  reconcileGiftCard: (...args) => mockReconcileGiftCard(...args)
}));

const { validateSafeAssetRef } = require('../utils/uploadGuard');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const { reconcilePendingTransactions } = require('../services/reconciliation');

describe('Security Hardening Regression Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('uploadGuard.validateSafeAssetRef', () => {
    it('rejects javascript:, data:text/html, and SVG payloads', () => {
      expect(validateSafeAssetRef('javascript:alert(1)').ok).toBe(false);
      expect(validateSafeAssetRef('data:text/html,<script>alert(1)</script>', { allowDataImage: true }).ok).toBe(false);
      expect(
        validateSafeAssetRef(
          `data:image/svg+xml;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`,
          { allowDataImage: true }
        ).ok
      ).toBe(false);
    });

    it('rejects disguised image payloads with invalid magic bytes', () => {
      const fakePng = `data:image/png;base64,${Buffer.from('not-a-real-png').toString('base64')}`;
      expect(validateSafeAssetRef(fakePng, { allowDataImage: true }).ok).toBe(false);
    });

    it('accepts valid PNG magic-byte data URI and HTTPS URLs', () => {
      const validPngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const validPng = `data:image/png;base64,${validPngHeader.toString('base64')}`;
      expect(validateSafeAssetRef(validPng, { allowDataImage: true }).ok).toBe(true);
      expect(validateSafeAssetRef('https://cdn.example.com/receipt.png').ok).toBe(true);
    });
  });

  describe('pinGuard.verifyUserTransactionPin', () => {
    it('locks PIN after 5th failed attempt and rejects while locked', async () => {
      const hash = await bcrypt.hash('1234', 4);
      const updateEq = jest.fn().mockResolvedValue({ error: null });
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { transaction_pin: hash, preferences: { pinAttempts: 4 } },
              error: null
            })
          })
        }),
        update: (payload) => {
          expect(payload.preferences.pinAttempts).toBe(0);
          expect(payload.preferences.pinLockUntil).toBeTruthy();
          return { eq: updateEq };
        }
      });

      const failed = await verifyUserTransactionPin('user-1', '9999');
      expect(failed.ok).toBe(false);
      expect(failed.status).toBe(423);
      expect(updateEq).toHaveBeenCalled();

      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                transaction_pin: hash,
                preferences: { pinLockUntil: new Date(Date.now() + 60_000).toISOString() }
              },
              error: null
            })
          })
        })
      });
      const locked = await verifyUserTransactionPin('user-1', '1234');
      expect(locked.ok).toBe(false);
      expect(locked.status).toBe(423);
    });

    it('accepts valid PIN and resets attempt counter', async () => {
      const hash = await bcrypt.hash('1234', 4);
      const updateEq = jest.fn().mockResolvedValue({ error: null });
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { transaction_pin: hash, preferences: { pinAttempts: 2 } },
              error: null
            })
          })
        }),
        update: (payload) => {
          expect(payload.preferences.pinAttempts).toBe(0);
          expect(payload.preferences.pinLockUntil).toBeNull();
          return { eq: updateEq };
        }
      });

      const result = await verifyUserTransactionPin('user-1', '1234');
      expect(result.ok).toBe(true);
      expect(updateEq).toHaveBeenCalled();
    });
  });

  describe('reconciliation.reconcilePendingTransactions', () => {
    it('reconciles pending gift cards and reports stale pending transactions', async () => {
      mockFrom.mockImplementation((table) => {
        if (table === 'user_giftcards') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  lte: () => ({
                    limit: async () => ({ data: [{ id: 'gc-1' }], error: null })
                  })
                })
              })
            })
          };
        }
        if (table === 'transactions') {
          return {
            select: () => ({
              in: () => ({
                lte: () => ({
                  order: () => ({
                    limit: async () => ({ data: [{ id: 'tx-1', status: 'pending' }], error: null })
                  })
                })
              })
            })
          };
        }
        return {};
      });

      const summary = await reconcilePendingTransactions({ minAgeMinutes: 5 });
      expect(mockReconcileGiftCard).toHaveBeenCalledWith({ id: 'gc-1' });
      expect(summary.giftcardsReconciled).toBe(1);
      expect(summary.giftcardsFailed).toBe(0);
      expect(summary.stalePendingTransactions).toEqual([{ id: 'tx-1', status: 'pending' }]);
    });
  });
});
