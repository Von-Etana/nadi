jest.mock('../utils/supabase', () => ({ rpc: jest.fn(), from: jest.fn() }));
jest.mock('../middleware/auth', () => ({ auth: (_req, _res, next) => next() }));
jest.mock('../services/notification', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/reloadly', () => ({ getBillers: jest.fn(), payBill: jest.fn() }));
jest.mock('../services/quidax', () => ({ getLiveRates: jest.fn() }));
jest.mock('../utils/pinGuard', () => ({ verifyUserTransactionPin: jest.fn().mockResolvedValue({ ok: true }) }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('express-validator', () => {
  const chain = (_req, _res, next) => next();
  for (const method of ['notEmpty', 'withMessage', 'isFloat', 'isIn', 'optional', 'trim']) chain[method] = () => chain;
  return { body: () => chain, validationResult: () => ({ isEmpty: () => true }) };
});

const router = require('./utilities');
const supabase = require('../utils/supabase');
const reloadly = require('../services/reloadly');
const handler = router.stack.find(layer => layer.route?.path === '/pay').route.stack.at(-1).handle;

describe('utility payment reconciliation', () => {
  let req;
  let res;
  beforeEach(() => {
    jest.resetAllMocks();
    req = { user: { id: 'user-1' }, body: { category: 'electricity', provider: '123', customerReference: '1234567890', amount: 1000, transactionPin: '1234' } };
    res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    require('../utils/pinGuard').verifyUserTransactionPin.mockResolvedValue({ ok: true });
    reloadly.getBillers.mockResolvedValue([]);
    supabase.rpc.mockResolvedValueOnce({ data: { success: true, tx_id: 'tx-1' } });
  });

  it('confirms a refund only after the refund RPC succeeds', async () => {
    reloadly.payBill.mockRejectedValue({ response: { status: 400 }, message: 'Rejected' });
    supabase.rpc.mockResolvedValueOnce({ data: { success: true } });
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Wallet refunded') }));
  });

  it('does not claim a refund if the refund RPC fails', async () => {
    reloadly.payBill.mockRejectedValue({ response: { status: 400 }, message: 'Rejected' });
    supabase.rpc.mockResolvedValueOnce({ error: { message: 'Database unavailable' } });
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reference: expect.any(String), message: expect.stringContaining('reconciled') }));
  });

  it('keeps an uncertain timeout pending without refunding', async () => {
    reloadly.payBill.mockRejectedValue(new Error('timeout'));
    await handler(req, res);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ transaction: expect.objectContaining({ status: 'pending' }) }));
  });

  it('does not report completed when provider succeeds but ledger update fails', async () => {
    reloadly.payBill.mockResolvedValue({});
    supabase.from.mockReturnValue({ update: () => ({ eq: async () => ({ error: { message: 'DB down' } }) }) });
    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ transaction: expect.objectContaining({ status: 'pending' }) }));
  });

  it('supports self-service crypto bill payment and refunds exact crypto amount on rejection', async () => {
    const quidax = require('../services/quidax');
    quidax.getLiveRates.mockResolvedValue({ usdt: 1600 });
    supabase.rpc.mockReset();
    supabase.rpc
      .mockResolvedValueOnce({ data: { success: true, tx_id: 'tx-crypto-1' }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    reloadly.payBill.mockRejectedValueOnce({ response: { status: 400 }, message: 'Invalid meter' });

    const cryptoReq = {
      ...req,
      body: { ...req.body, amount: 1600, paymentMethod: 'crypto', cryptoCoin: 'usdt' }
    };
    await handler(cryptoReq, res);

    expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'execute_crypto_debit', expect.objectContaining({
      p_user_id: 'user-1',
      p_symbol: 'usdt',
      p_amount_crypto: 1,
      p_amount_naira: 1600,
      p_type: 'utility_payment',
      p_category: 'utility'
    }));
    expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'refund_crypto_debit', expect.objectContaining({
      p_tx_id: 'tx-crypto-1',
      p_user_id: 'user-1',
      p_symbol: 'usdt',
      p_amount_crypto: 1
    }));
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('1 USDT refunded')
    }));
  });

  it('keeps self-service crypto bill payment pending on provider timeout without refunding', async () => {
    const quidax = require('../services/quidax');
    quidax.getLiveRates.mockResolvedValue({ usdt: 1600 });
    supabase.rpc.mockReset();
    supabase.rpc.mockResolvedValueOnce({ data: { success: true, tx_id: 'tx-crypto-2' }, error: null });
    reloadly.payBill.mockRejectedValueOnce(new Error('timeout of 15000ms exceeded'));

    const cryptoReq = {
      ...req,
      body: { ...req.body, amount: 1600, paymentMethod: 'crypto', cryptoCoin: 'usdt' }
    };
    await handler(cryptoReq, res);

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      transaction: expect.objectContaining({ status: 'pending' })
    }));
  });
});
