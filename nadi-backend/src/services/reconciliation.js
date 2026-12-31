const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const { reconcileGiftCard } = require('./giftcardPurchases');
const reloadly = require('./reloadly');
const flutterwaveBills = require('./flutterwaveBills');
const quidaxService = require('./quidax');
const { reconcileAssistedBill } = require('./assistedCryptoBills');

async function refundUtilityDebit(tx, reason) {
  const symbol = String(tx.crypto_details?.symbol || '').toLowerCase();
  const cryptoQty = Number(tx.crypto_details?.quantity || 0);
  if (symbol && Number.isFinite(cryptoQty) && cryptoQty > 0) {
    await supabase.rpc('refund_crypto_debit', {
      p_tx_id: tx.id,
      p_user_id: tx.user_id,
      p_symbol: symbol,
      p_amount_crypto: cryptoQty,
      p_reason: reason
    });
    return;
  }
  await supabase.rpc('refund_wallet_debit', {
    p_tx_id: tx.id,
    p_user_id: tx.user_id,
    p_amount: Number(tx.amount),
    p_reason: reason
  });
}

/**
 * Reconciles stale pending/processing transactions older than `minAgeMinutes`.
 * Covers gift card purchases, Reloadly topups/utility bills, and Quidax crypto withdrawals.
 */
async function reconcilePendingTransactions({ minAgeMinutes = 5, limit = 50 } = {}) {
  const cutoffIso = new Date(Date.now() - minAgeMinutes * 60 * 1000).toISOString();
  const summary = {
    checkedAt: new Date().toISOString(),
    giftcardsReconciled: 0,
    giftcardsFailed: 0,
    utilitiesReconciled: 0,
    cryptoWithdrawalsReconciled: 0,
    stalePendingTransactions: []
  };

  try {
    const { data: pendingGiftcards } = await supabase
      .from('user_giftcards')
      .select('*')
      .eq('type', 'buy')
      .eq('status', 'pending')
      .lte('created_at', cutoffIso)
      .limit(limit);

    for (const card of pendingGiftcards || []) {
      try {
        await reconcileGiftCard(card);
        summary.giftcardsReconciled += 1;
      } catch (err) {
        summary.giftcardsFailed += 1;
        logger.warn(`Gift card reconciliation failed for ${card.id}:`, err.message);
      }
    }

    const { data: staleTx } = await supabase
      .from('transactions')
      .select('id, user_id, reference, type, category, amount, status, provider, utility_details, crypto_details, created_at')
      .in('status', ['pending', 'processing'])
      .lte('created_at', cutoffIso)
      .order('created_at', { ascending: true })
      .limit(limit);

    const remaining = [];
    for (const tx of staleTx || []) {
      try {
        if ((tx.type === 'airtime' || tx.type === 'data') && typeof reloadly.getTopupReportByCustomIdentifier === 'function') {
          const report = await reloadly.getTopupReportByCustomIdentifier(tx.reference);
          const status = String(report?.status || '').toUpperCase();
          if (status === 'SUCCESSFUL') {
            await supabase.from('transactions').update({ status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', tx.id);
            summary.utilitiesReconciled += 1;
            continue;
          }
          if (['FAILED', 'REFUNDED'].includes(status)) {
            await refundUtilityDebit(tx, 'Topup rejected on reconciliation');
            summary.utilitiesReconciled += 1;
            continue;
          }
        } else if (tx.type === 'utility_payment' && tx.reference.startsWith('ACO-')) {
          if (await reconcileAssistedBill(tx)) {
            summary.utilitiesReconciled += 1;
            continue;
          }
        } else if (tx.type === 'utility_payment') {
          const isFlw = Boolean(flutterwaveBills.parseFlwProviderId(tx.utility_details?.provider));
          if (isFlw && typeof flutterwaveBills.getBillStatus === 'function') {
            const report = await flutterwaveBills.getBillStatus(tx.reference);
            const status = String(report?.status || '').toUpperCase();
            if (status === 'SUCCESSFUL' || status === 'SUCCESS') {
              await supabase.from('transactions').update({ status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', tx.id);
              summary.utilitiesReconciled += 1;
              continue;
            }
            if (['FAILED', 'REFUNDED', 'ERROR'].includes(status)) {
              await refundUtilityDebit(tx, 'Bill payment rejected on reconciliation');
              summary.utilitiesReconciled += 1;
              continue;
            }
          } else if (typeof reloadly.getBillTransactionByReference === 'function') {
            const report = await reloadly.getBillTransactionByReference(tx.reference);
            const status = String(report?.status || '').toUpperCase();
            if (status === 'SUCCESSFUL') {
              await supabase.from('transactions').update({ status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', tx.id);
              summary.utilitiesReconciled += 1;
              continue;
            }
            if (['FAILED', 'REFUNDED'].includes(status)) {
              await refundUtilityDebit(tx, 'Bill payment rejected on reconciliation');
              summary.utilitiesReconciled += 1;
              continue;
            }
          }
        } else if (tx.type === 'withdrawal' && tx.provider?.name === 'quidax' && tx.provider?.reference && typeof quidaxService.getWithdrawal === 'function') {
          const { data: profile } = await supabase.from('users').select('preferences').eq('id', tx.user_id).maybeSingle();
          const quidaxUserId = profile?.preferences?.quidaxUserId;
          if (quidaxUserId) {
            const withdrawal = await quidaxService.getWithdrawal(quidaxUserId, tx.provider.reference);
            const status = String(withdrawal?.status || '').toLowerCase();
            if (['done', 'completed', 'confirmed', 'successful'].includes(status)) {
              await supabase.from('transactions').update({ status: 'completed', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', tx.id);
              summary.cryptoWithdrawalsReconciled += 1;
              continue;
            }
            if (['failed', 'rejected', 'cancelled', 'reversed'].includes(status)) {
              const symbol = String(tx.crypto_details?.symbol || '').toLowerCase();
              const cryptoAmount = Number(tx.crypto_details?.quantity || tx.amount);
              if (['btc', 'eth', 'usdt'].includes(symbol) && Number.isFinite(cryptoAmount) && cryptoAmount > 0) {
                await supabase.rpc('refund_crypto_withdrawal', {
                  p_tx_id: tx.id,
                  p_user_id: tx.user_id,
                  p_symbol: symbol,
                  p_amount: cryptoAmount,
                  p_reason: 'Withdrawal failed on reconciliation'
                });
                summary.cryptoWithdrawalsReconciled += 1;
                continue;
              }
            }
          }
        }
      } catch (itemErr) {
        logger.warn(`Reconciliation check skipped for tx ${tx.reference}:`, itemErr.message);
      }
      remaining.push({
        id: tx.id,
        reference: tx.reference,
        type: tx.type,
        category: tx.category,
        amount: tx.amount,
        status: tx.status,
        created_at: tx.created_at
      });
    }

    summary.stalePendingTransactions = remaining;
  } catch (error) {
    logger.error('Pending transaction reconciliation error:', error);
    throw error;
  }

  return summary;
}

module.exports = { reconcilePendingTransactions };
