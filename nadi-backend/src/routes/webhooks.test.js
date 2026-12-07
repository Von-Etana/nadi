const crypto = require('crypto');
process.env.QUIDAX_WEBHOOK_SECRET = 'test-signing-secret';
process.env.FLUTTERWAVE_WEBHOOK_SECRET = 'test-flw-secret';
process.env.FLUTTERWAVE_SECRET_KEY = 'test-flw-key';
jest.mock('../utils/supabase', () => ({ rpc: jest.fn(), from: jest.fn() }));
jest.mock('../services/notification', () => ({ createNotification: jest.fn().mockResolvedValue({}) }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('axios');
const supabase = require('../utils/supabase');
const axios = require('axios');
const router = require('./webhooks');
const handler = path => router.stack.find(layer => layer.route?.path === path).route.stack[0].handle;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const signed = body => {
  const rawBody = Buffer.from(JSON.stringify(body));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = crypto.createHmac('sha256', process.env.QUIDAX_WEBHOOK_SECRET).update(timestamp + '.').update(rawBody).digest('hex');
  return { body, rawBody, headers: { 'quidax-signature': `t=${timestamp},v1=${signature}` } };
};
beforeEach(() => jest.clearAllMocks());
test('Quidax rejects missing or tampered signatures without money movement', async () => {
  const req = signed({ event: 'deposit.confirmed' });
  req.rawBody = Buffer.from('{}');
  const res = response();
  await handler('/quidax')(req, res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(supabase.rpc).not.toHaveBeenCalled();
  await handler('/quidax')({ headers: {}, body: {} }, res);
  expect(supabase.rpc).not.toHaveBeenCalled();
});
test('verified deposits use a stable provider identifier for atomic deduplication', async () => {
  supabase.rpc.mockResolvedValue({ data: { success: true } });
  const res = response();
  await handler('/quidax')(signed({ event: 'deposit.confirmed', data: { id: 'deposit-1', user: { id: 'provider-user' }, currency: 'btc', amount: '0.0001' } }), res);
  expect(supabase.rpc).toHaveBeenCalledWith('process_crypto_deposit', expect.objectContaining({ p_deposit_id: 'deposit-1', p_amount: 0.0001 }));
  expect(res.status).toHaveBeenCalledWith(200);
});
test('invalid deposit amounts never reach the credit RPC', async () => {
  const res = response();
  await handler('/quidax')(signed({ event: 'deposit.confirmed', data: { id: 'deposit-1', user: { id: 'provider-user' }, currency: 'btc', amount: -10 } }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(supabase.rpc).not.toHaveBeenCalled();
});
test('Flutterwave rejects an unverified charge before crediting', async () => {
  const chain = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), maybeSingle: jest.fn().mockResolvedValue({ data: null }) };
  supabase.from.mockReturnValue(chain);
  axios.get.mockResolvedValue({ data: { status: 'success', data: { id: 1, tx_ref: 'ref', currency: 'USD', status: 'successful' } } });
  const res = response();
  await handler('/flutterwave')({ headers: { 'verif-hash': 'test-flw-secret' }, body: { event: 'charge.completed', data: { id: 1, tx_ref: 'ref' } } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(supabase.rpc).not.toHaveBeenCalled();
});
