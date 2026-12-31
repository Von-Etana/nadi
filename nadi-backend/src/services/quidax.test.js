const axios = require('axios');

jest.mock('axios', () => ({ create: jest.fn() }));
jest.mock('../utils/supabase', () => ({}));
jest.mock('../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

describe('Quidax wallet API', () => {
  let client;
  let quidax;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.QUIDAX_API_KEY = 'test-quidax-key';
    client = { get: jest.fn(), post: jest.fn() };
    axios.create.mockReturnValue(client);
    quidax = require('./quidax');
    quidax.client = client;
    quidax.apiKey = process.env.QUIDAX_API_KEY;
  });

  it('stops on provider authentication failure without trying other address endpoints', async () => {
    const unauthorized = { response: { status: 401 } };
    client.get.mockRejectedValueOnce(unauthorized);

    await expect(quidax.getDepositAddress('subuser-1', 'btc')).rejects.toBe(unauthorized);

    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.post).not.toHaveBeenCalled();
  });

  it('sends withdrawals from the specified sub-account with the network and reference', async () => {
    const response = { status: 'success', data: { id: 'CW-test' } };
    client.post.mockResolvedValueOnce({ data: response });

    await expect(quidax.createWithdrawal('subuser-1', 'usdt', 2.5, 'test-address', {
      network: 'trc20', reference: 'test-reference'
    })).resolves.toEqual(response);

    expect(client.post).toHaveBeenCalledWith('/users/subuser-1/withdraws', expect.objectContaining({
      currency: 'usdt', amount: '2.5', fund_uid: 'test-address', network: 'trc20', reference: 'test-reference'
    }));
    expect(client.post).toHaveBeenCalledTimes(1);
  });
});
