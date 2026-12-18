const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const { reconcileGiftCard } = require('./giftcardPurchases');

/**
 * Reconciles stale pending/processing transactions older than `minAgeMinutes`.
 * Currently reconciles pending gift-card purchases automatically and returns a summary
 * of any other stale pending transactions (utilities/withdrawals) requiring review.
 */
async function reconcilePendingTransactions({ minAgeMinutes = 5, limit = 50 } = {}) {
  const cutoffIso = new Date(Date.now() - minAgeMinutes * 60 * 1000).toISOString();
  const summary = {
    checkedAt: new Date().toISOString(),
    giftcardsReconciled: 0,
    giftcardsFailed: 0,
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
      .select('id, reference, type, category, amount, status, created_at')
      .in('status', ['pending', 'processing'])
      .lte('created_at', cutoffIso)
      .order('created_at', { ascending: true })
      .limit(limit);

    summary.stalePendingTransactions = staleTx || [];
  } catch (error) {
    logger.error('Pending transaction reconciliation error:', error);
    throw error;
  }

  return summary;
}

module.exports = { reconcilePendingTransactions };
