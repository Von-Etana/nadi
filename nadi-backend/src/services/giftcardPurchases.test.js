jest.mock('./reloadly', () => ({ giftCardRequest: jest.fn() }));
jest.mock('../utils/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
const reloadly = require('./reloadly');
const supabase = require('../utils/supabase');
const { quoteGiftCard, settleGiftCard, reconcileGiftCard } = require('./giftcardPurchases');
beforeEach(() => jest.clearAllMocks());
test('a quote uses actual denomination mapping, FX, fees and configured margin', async () => {
  reloadly.giftCardRequest.mockImplementation(async path => path.startsWith('/products/') ? {
    productName: 'Test', status: 'ACTIVE', recipientCurrencyCode: 'USD', senderCurrencyCode: 'USD',
    denominationType: 'FIXED', fixedRecipientDenominations: [10], fixedRecipientToSenderDenominationsMap: [{ 10: 10 }],
    discountPercentage: 10, senderFee: 1, senderFeePercentage: 0
  } : { senderCurrency: 'USD', recipientCurrency: 'NGN', recipientAmount: 1, senderAmount: 0.001 });
  let inserted;
  supabase.from.mockImplementation(table => table === 'operational_settings' ? {
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { value: { buyMarginPercent: 5 } } }) }) })
  } : { insert: row => { inserted = row; return { select: () => ({ single: async () => ({ data: { id: 'quote-1', ...row } }) }) }; } });
  const quote = await quoteGiftCard('123', 10, 'USD', 'user-1');
  expect(quote.total).toBe(10500);
  expect(inserted.total).toBe(10500);
  await expect(quoteGiftCard('123', 11, 'USD', 'user-1')).rejects.toThrow('denomination');
  await expect(quoteGiftCard('123', 10, 'EUR', 'user-1')).rejects.toThrow('currency');
});
test('successful order without provider credentials stays pending', async () => {
  reloadly.giftCardRequest.mockResolvedValue([]);
  expect(await settleGiftCard({ id: 'card' }, { status: 'SUCCESSFUL', transactionId: 123 })).toBeNull();
  expect(supabase.rpc).not.toHaveBeenCalled();
});
test('provider lookup absence is not proof of rejection and does not refund', async () => {
  reloadly.giftCardRequest.mockResolvedValue({ content: [] });
  expect(await reconcileGiftCard({ review: { reference: 'purchase' } })).toBeNull();
  expect(supabase.rpc).not.toHaveBeenCalled();
});
test('only actual provider credentials are persisted', async () => {
  reloadly.giftCardRequest.mockResolvedValue([{ cardNumber: 'real-card', pinCode: 'real-pin' }]);
  supabase.rpc.mockResolvedValue({ data: { success: true } });
  await settleGiftCard({ id: 'card' }, { status: 'SUCCESSFUL', transactionId: 123 });
  expect(supabase.rpc).toHaveBeenCalledWith('settle_giftcard_purchase', {
    p_card_id: 'card', p_status: 'completed', p_provider_id: '123', p_credentials: { cardNumber: 'real-card', pinCode: 'real-pin' }
  });
});
