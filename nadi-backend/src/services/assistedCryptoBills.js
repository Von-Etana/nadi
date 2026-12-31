const supabase = require('../utils/supabase');
const flutterwave = require('./flutterwaveBills');
const reloadly = require('./reloadly');

async function reconcileAssistedBill(tx) {
  const isFlutterwave = Boolean(flutterwave.parseFlwProviderId(tx.utility_details?.provider));
  const report = isFlutterwave
    ? await flutterwave.getBillStatus(tx.reference, { requireTransactionData:true })
    : await reloadly.getBillTransactionByReference(tx.reference);
  const status = String(report?.status || '').toUpperCase();
  const paid = ['SUCCESSFUL', 'SUCCESS'].includes(status);
  if (!paid && !['FAILED', 'REFUNDED', 'REJECTED'].includes(status)) return false;
  const { data, error } = await supabase.rpc('settle_assisted_crypto_bill', {
    p_transaction_id: tx.id, p_paid: paid, p_token: report.token || report.recharge_token || report.pinCode || null
  });
  if (error || !data) throw error || new Error('Assisted bill settlement not recorded');
  return true;
}

module.exports = { reconcileAssistedBill };
