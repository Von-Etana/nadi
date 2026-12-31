jest.mock('../utils/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../middleware/auth', () => ({ auth: jest.fn() }));
jest.mock('../utils/pinGuard', () => ({ verifyUserTransactionPin: jest.fn() }));
jest.mock('../services/quidax', () => ({ getLiveRates: jest.fn() }));
jest.mock('../services/reloadly', () => ({
  getBillers: jest.fn(),
  payBill: jest.fn(),
  getBillTransactionByReference: jest.fn(),
}));
jest.mock('../services/flutterwaveBills', () => ({
  parseFlwProviderId: jest.fn(),
  findBillerByProviderId: jest.fn(),
  payBill: jest.fn(),
  getBillStatus: jest.fn(),
}));
jest.mock('../services/notification', () => ({ createNotification: jest.fn().mockResolvedValue({}) }));

const supabase = require('../utils/supabase');
const { verifyUserTransactionPin } = require('../utils/pinGuard');
const quidax = require('../services/quidax');
const reloadly = require('../services/reloadly');
const flutterwave = require('../services/flutterwaveBills');
const { reconcileAssistedBill } = require('../services/assistedCryptoBills');
const { adminRouter, customerRouter } = require('./assistedCrypto');

const createHandler = adminRouter.stack.find(layer => layer.route?.path === '/').route.stack[0].handle;
const approveHandler = customerRouter.stack.find(layer => layer.route?.path === '/:id/approve').route.stack[0].handle;

const orderId = '11111111-1111-4111-8111-111111111111';
const customerId = '22222222-2222-4222-8222-222222222222';
const adminId = '88888888-8888-4888-8888-888888888888';

const baseApproveReq = {
  user: { id: customerId },
  params: { id: orderId },
  body: { symbol: 'btc', quantity: '0.00001234', transactionPin: '1234' },
};
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

beforeEach(() => {
  jest.clearAllMocks();
  flutterwave.parseFlwProviderId.mockReturnValue(null);
});

test('creating a quote stores the order and leaves customer balance untouched', async () => {
  const userChain = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { id: customerId }, error: null }),
  };
  const orderChain = {
    insert: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue({
      data: {
        id: orderId,
        kind: 'bill',
        symbol: 'btc',
        quoted_quantity: '0.00001234',
        naira_amount: 1500,
        status: 'awaiting_approval',
      },
      error: null,
    }),
  };
  supabase.from.mockImplementation(table => (table === 'users' ? userChain : orderChain));
  flutterwave.parseFlwProviderId.mockReturnValue({ billerCode: 'BIL119', itemCode: 'UB159' });
  flutterwave.findBillerByProviderId.mockResolvedValue({
    id: 'flw:BIL119:UB159',
    name: 'Mock Power Co',
    minAmount: 100,
    maxAmount: 500000,
  });
  quidax.getLiveRates.mockResolvedValue({ btc: 121555915.72 });

  const req = {
    user: { id: adminId },
    body: {
      userId: customerId,
      kind: 'bill',
      symbol: 'btc',
      category: 'electricity',
      provider: 'flw:BIL119:UB159',
      customerReference: 'METER-12345',
      amount: 1500,
    },
  };
  const res = response();
  await createHandler(req, res);

  expect(res.status).toHaveBeenCalledWith(201);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
    success: true,
    order: expect.objectContaining({ id: orderId, status: 'awaiting_approval' }),
  }));
  // Creating a quote must never debit wallets or call any payment provider.
  expect(supabase.rpc).not.toHaveBeenCalled();
  expect(flutterwave.payBill).not.toHaveBeenCalled();
  expect(reloadly.payBill).not.toHaveBeenCalled();
});

test('incorrect PIN cannot debit crypto or submit a bill', async () => {
  verifyUserTransactionPin.mockResolvedValue({ ok: false, status: 401, message: 'Invalid PIN' });
  const res = response();
  await approveHandler(baseApproveReq, res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(supabase.rpc).not.toHaveBeenCalled();
  expect(reloadly.payBill).not.toHaveBeenCalled();
  expect(flutterwave.payBill).not.toHaveBeenCalled();
});

test('bill submission charges exactly once and does not resubmit a replay', async () => {
  verifyUserTransactionPin.mockResolvedValue({ ok: true });
  supabase.rpc
    .mockResolvedValueOnce({
      data: {
        id: orderId,
        kind: 'bill',
        naira_amount: 1500,
        transaction_id: 'tx-1',
        details: { provider: '15', serviceType: 'water', customerReference: 'acct' },
      },
      error: null,
    })
    .mockResolvedValueOnce({ data: null, error: { message: 'Already processed' } });
  reloadly.payBill.mockResolvedValue({ status: 'PROCESSING' });
  reloadly.getBillTransactionByReference.mockResolvedValue({ status: 'PROCESSING' });

  const firstRes = response();
  await approveHandler({ ...baseApproveReq, body: { ...baseApproveReq.body, amount: 1, userId: 'not-owner' } }, firstRes);
  expect(firstRes.status).toHaveBeenCalledWith(202);
  expect(supabase.rpc).toHaveBeenCalledWith('approve_assisted_crypto_order', {
    p_id: orderId,
    p_user_id: customerId,
    p_symbol: 'btc',
    p_quantity: '0.00001234',
  });
  expect(reloadly.payBill).toHaveBeenCalledWith({
    billerId: 15,
    accountNumber: 'acct',
    amount: 1500,
    referenceId: 'ACO-' + orderId,
  });

  const replayRes = response();
  await approveHandler(baseApproveReq, replayRes);
  expect(replayRes.status).toHaveBeenCalledWith(409);
  expect(reloadly.payBill).toHaveBeenCalledTimes(1);
});

test('provider timeout leaves bill pending without resubmitting or refunding prematurely', async () => {
  verifyUserTransactionPin.mockResolvedValue({ ok: true });
  flutterwave.parseFlwProviderId.mockReturnValue({ billerCode: 'BIL119', itemCode: 'UB159' });
  supabase.rpc.mockResolvedValueOnce({
    data: {
      id: orderId,
      kind: 'bill',
      naira_amount: 1500,
      transaction_id: 'tx-timeout',
      details: { provider: 'flw:BIL119:UB159', serviceType: 'electricity', customerReference: 'METER-12345' },
    },
    error: null,
  });

  const timeoutError = new Error('timeout of 15000ms exceeded');
  timeoutError.code = 'ECONNABORTED';
  flutterwave.payBill.mockRejectedValueOnce(timeoutError);
  flutterwave.getBillStatus.mockRejectedValueOnce(timeoutError);

  const res = response();
  await approveHandler(baseApproveReq, res);

  expect(res.status).toHaveBeenCalledWith(202);
  expect(flutterwave.payBill).toHaveBeenCalledTimes(1);
  // Only approve_assisted_crypto_order was called; settle_assisted_crypto_bill was NOT called.
  expect(supabase.rpc).toHaveBeenCalledTimes(1);
  expect(supabase.rpc).toHaveBeenCalledWith('approve_assisted_crypto_order', expect.any(Object));
});

test('confirmed bill rejection triggers exact refund settlement; pending status stays open', async () => {
  flutterwave.parseFlwProviderId.mockReturnValue({ billerCode: 'BIL119', itemCode: 'UB159' });

  // Pending status does not settle or refund
  flutterwave.getBillStatus.mockResolvedValueOnce({ status: 'PENDING' });
  const pendingResult = await reconcileAssistedBill({
    id: 'tx-pending',
    reference: 'ACO-' + orderId,
    utility_details: { provider: 'flw:BIL119:UB159' },
  });
  expect(pendingResult).toBe(false);
  expect(supabase.rpc).not.toHaveBeenCalled();

  // Confirmed rejection settles with p_paid: false so DB refunds exact crypto amount
  flutterwave.getBillStatus.mockResolvedValueOnce({ status: 'FAILED' });
  supabase.rpc.mockResolvedValueOnce({ data: { status: 'refunded' }, error: null });
  const failedResult = await reconcileAssistedBill({
    id: 'tx-failed',
    reference: 'ACO-' + orderId,
    utility_details: { provider: 'flw:BIL119:UB159' },
  });
  expect(failedResult).toBe(true);
  expect(supabase.rpc).toHaveBeenCalledWith('settle_assisted_crypto_bill', {
    p_transaction_id: 'tx-failed',
    p_paid: false,
    p_token: null,
  });
});
