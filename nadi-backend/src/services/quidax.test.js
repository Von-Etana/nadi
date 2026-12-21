const axios = require('axios');

jest.mock('axios', () => ({ create: jest.fn() }));
jest.mock('../utils/supabase', () => ({}));
jest.mock('../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

describe('Quidax deposit address', () => {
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
});
