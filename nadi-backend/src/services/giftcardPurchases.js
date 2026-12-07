const reloadly = require('./reloadly');
const supabase = require('../utils/supabase');

function positive(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(label + ' is unavailable');
  return n;
}
async function quoteGiftCard(productId, amount, currency, userId) {
  amount = positive(amount, 'Amount');
  if (!/^\d+$/.test(String(productId))) throw new Error('Select a provider product');
  const product = await reloadly.giftCardRequest('/products/' + productId);
  if (product.status !== 'ACTIVE' || currency !== product.recipientCurrencyCode) throw new Error('Product or currency unavailable');
  const fixed = (product.fixedRecipientDenominations || []).map(Number);
  if (product.denominationType === 'FIXED') {
    if (!fixed.includes(amount)) throw new Error('Choose an available denomination');
  } else if (amount < Number(product.minRecipientDenomination) || amount > Number(product.maxRecipientDenomination)) {
    throw new Error('Amount outside the available range');
  }
  const mapping = Object.assign({}, ...(Array.isArray(product.fixedRecipientToSenderDenominationsMap)
    ? product.fixedRecipientToSenderDenominationsMap : [product.fixedRecipientToSenderDenominationsMap || {}]));
  const mapped = Object.entries(mapping).find(([key]) => Number(key) === amount)?.[1];
  let senderAmount = mapped === undefined ? null : positive(mapped, 'Product price');
  if (senderAmount === null) {
    const fx = await reloadly.giftCardRequest('/fx-rate', { currencyCode: currency, amount });
    if (fx.senderCurrency !== product.senderCurrencyCode || fx.recipientCurrency !== currency ||
        Number(fx.recipientAmount) !== amount) throw new Error('Provider returned inconsistent FX data');
    senderAmount = positive(fx.senderAmount, 'FX price');
  }
  const discount = Number(product.discountPercentage ?? 0);
  const fee = Number(product.senderFee ?? 0);
  const feePercent = Number(product.senderFeePercentage ?? 0);
  if (![discount,fee,feePercent].every(Number.isFinite) || discount<0 || discount>=100 || fee<0 || feePercent<0) throw new Error('Invalid provider fees');
  const providerCost = senderAmount * (1 - discount/100) + fee + senderAmount*feePercent/100;
  let ngnRate = 1;
  if (product.senderCurrencyCode !== 'NGN') {
    const fx = await reloadly.giftCardRequest('/fx-rate', { currencyCode: 'NGN', amount: 1 });
    if (fx.senderCurrency !== product.senderCurrencyCode || fx.recipientCurrency !== 'NGN' || Number(fx.recipientAmount)!==1) throw new Error('NGN conversion unavailable');
    ngnRate = 1 / positive(fx.senderAmount, 'NGN exchange rate');
  }
  const { data: settings, error: settingsError } = await supabase.from('operational_settings').select('value').eq('key','giftcards').maybeSingle();
  if (settingsError) throw settingsError;
  const margin = Number(settings?.value?.buyMarginPercent ?? 0);
  if (!Number.isFinite(margin) || margin<0 || margin>100) throw new Error('Invalid purchase margin');
  const total = Math.ceil(providerCost * ngnRate * (1+margin/100) * 100)/100;
  positive(total, 'Total');
  const { data, error } = await supabase.from('giftcard_quotes').insert({
    user_id:userId, product_id:String(productId), product_name:product.productName,
    amount, currency, total, expires_at:new Date(Date.now()+60000).toISOString()
  }).select().single();
  if (error) throw error;
  return { id:data.id, total, currency:'NGN', amount, denominationCurrency:currency, expiresAt:data.expires_at, source:'reloadly' };
}

async function settleGiftCard(card, providerOrder) {
  const status = providerOrder.status;
  if (!['SUCCESSFUL','FAILED','REFUNDED'].includes(status)) return null;
  let credentials = null;
  if (status === 'SUCCESSFUL') {
    if (!providerOrder.transactionId) throw new Error('Provider transaction ID missing');
    const raw = await reloadly.giftCardRequest('/orders/transactions/'+providerOrder.transactionId+'/cards');
    credentials = Array.isArray(raw) ? raw[0] : raw;
    if (!credentials || !(credentials.cardNumber || credentials.pinCode || credentials.redemptionUrl)) return null;
  }
  const { data, error } = await supabase.rpc('settle_giftcard_purchase', {
    p_card_id:card.id, p_status:status==='SUCCESSFUL'?'completed':'failed',
    p_provider_id:String(providerOrder.transactionId || ''), p_credentials:credentials || {}
  });
  if (error) throw error;
  return data;
}
async function reconcileGiftCard(card) {
  const raw = await reloadly.giftCardRequest('/reports/transactions', { customIdentifier:card.review.reference, size:10 });
  const rows = Array.isArray(raw) ? raw : raw.content || [];
  const order = rows.find(row => row.customIdentifier===card.review.reference);
  if (!order) return null; // Absence is not proof that an order was rejected.
  return settleGiftCard(card, order);
}
module.exports = { quoteGiftCard, settleGiftCard, reconcileGiftCard };
