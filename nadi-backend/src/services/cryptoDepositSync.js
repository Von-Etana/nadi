const supabase = require('../utils/supabase');
const logger = require('../utils/logger');
const quidaxService = require('./quidax');
const { createNotification } = require('./notification');
const { SUPPORTED_CRYPTO_SYMBOLS } = require('../utils/cryptoNetworks');

const CONFIRMED_STATES = new Set([
  'accepted',
  'completed',
  'confirmed',
  'done',
  'successful',
  'checked'
]);

/**
 * Reconcile confirmed Quidax deposits (and sub-account wallet balances if a manual/sweep credit
 * did not emit a deposit record) for a Kerma user. Idempotent via process_crypto_deposit.
 */
async function syncUserCryptoDeposits(userId) {
  const { data: userProfile, error: userErr } = await supabase
    .from('users')
    .select('preferences')
    .eq('id', userId)
    .maybeSingle();

  if (userErr) throw userErr;

  const quidaxUserId = userProfile?.preferences?.quidaxUserId;
  if (!quidaxUserId) {
    return {
      success: true,
      creditedCount: 0,
      pendingCount: 0,
      checkedCount: 0,
      credited: [],
      message: 'No crypto deposit wallet initialized yet.'
    };
  }

  const [depositsRes, walletsRes] = await Promise.allSettled([
    quidaxService.getDeposits(quidaxUserId),
    quidaxService.getWallets(quidaxUserId)
  ]);

  const deposits = depositsRes.status === 'fulfilled' ? depositsRes.value : [];
  const providerWallets = walletsRes.status === 'fulfilled' ? walletsRes.value : [];

  const providerBalances = {};
  for (const w of providerWallets) {
    const sym = String(w?.currency || '').trim().toLowerCase();
    const bal = Number(w?.balance || 0);
    if (SUPPORTED_CRYPTO_SYMBOLS.includes(sym) && Number.isFinite(bal) && bal > 0) {
      providerBalances[sym] = bal;
    }
  }

  logger.info(
    `Crypto deposit sync for user ${userId} (quidax ${quidaxUserId}): ${deposits.length} deposits, positive provider wallets: ${JSON.stringify(providerBalances)}`
  );

  let creditedCount = 0;
  let pendingCount = 0;
  const credited = [];
  const pendingDeposits = [];
  const errors = [];

  // 1. Reconcile explicit deposit records from Quidax /deposits
  for (const dep of deposits) {
    const symbol = String(dep?.currency || '').trim().toLowerCase();
    const amount = Number(dep?.amount);
    const depositId = dep?.id ? String(dep.id) : null;
    const state = String(dep?.status || dep?.state || '').trim().toLowerCase();
    const txHash = dep?.txid || dep?.hash || dep?.transaction_hash || null;
    const hasDoneAt = Boolean(dep?.done_at || dep?.completed_at);

    if (!SUPPORTED_CRYPTO_SYMBOLS.includes(symbol)) continue;
    if (!Number.isFinite(amount) || amount <= 0 || !depositId) continue;

    if (state && !CONFIRMED_STATES.has(state) && !hasDoneAt) {
      pendingCount += 1;
      pendingDeposits.push({ depositId, symbol: symbol.toUpperCase(), amount, status: state });
      continue;
    }

    const { data: result, error: rpcErr } = await supabase.rpc('process_crypto_deposit', {
      p_provider_user_id: String(quidaxUserId),
      p_deposit_id: depositId,
      p_symbol: symbol,
      p_amount: amount,
      p_hash: txHash ? String(txHash) : null
    });

    if (rpcErr || !result?.success) {
      logger.warn(`Crypto deposit sync failed for deposit ${depositId} (${symbol}): ${rpcErr?.message || 'RPC rejected'}`);
      errors.push({ depositId, symbol, message: rpcErr?.message || 'Could not credit deposit' });
      continue;
    }

    if (!result.already_processed) {
      creditedCount += 1;
      credited.push({ depositId, symbol: symbol.toUpperCase(), amount, txHash });
      await createNotification({
        user: userId,
        type: 'transaction',
        title: `${symbol.toUpperCase()} Deposit Credited`,
        message: `Your deposit of ${amount} ${symbol.toUpperCase()} has been credited to your Kerma crypto wallet.`,
        relatedTo: result.tx_id ? { table: 'transactions', id: result.tx_id } : undefined
      }).catch(() => undefined);
    }
  }

  // 2. Fallback: if Quidax sub-account wallet holds a positive balance for a coin that still has
  //    0 balance and 0 prior crypto transactions on Kerma (e.g. manual Quidax credit / sweep),
  //    reconcile it safely with a deterministic idempotency key.
  if (Object.keys(providerBalances).length > 0) {
    const { data: kermaWallet } = await supabase
      .from('wallets')
      .select('crypto_balances, locked_crypto_balances')
      .eq('user_id', userId)
      .maybeSingle();

    const kermaAvail = Array.isArray(kermaWallet?.crypto_balances) ? kermaWallet.crypto_balances : [];
    const kermaLocked = Array.isArray(kermaWallet?.locked_crypto_balances) ? kermaWallet.locked_crypto_balances : [];

    for (const [sym, providerBal] of Object.entries(providerBalances)) {
      const avail = Number(kermaAvail.find((c) => String(c.symbol).toLowerCase() === sym)?.balance || 0);
      const locked = Number(kermaLocked.find((c) => String(c.symbol).toLowerCase() === sym)?.balance || 0);
      if (avail + locked > 0) continue;

      const { data: existingCoinTxs } = await supabase
        .from('transactions')
        .select('id')
        .eq('user_id', userId)
        .eq('category', 'crypto')
        .or(`crypto_details->>symbol.eq.${sym},metadata->>symbol.eq.${sym}`)
        .limit(1);

      if (Array.isArray(existingCoinTxs) && existingCoinTxs.length > 0) continue;

      const syntheticDepositId = `wallet_sync_${quidaxUserId}_${sym}_${providerBal}`;
      const { data: result, error: rpcErr } = await supabase.rpc('process_crypto_deposit', {
        p_provider_user_id: String(quidaxUserId),
        p_deposit_id: syntheticDepositId,
        p_symbol: sym,
        p_amount: providerBal,
        p_hash: null
      });

      if (rpcErr || !result?.success) {
        logger.warn(`Wallet-balance sync failed for ${sym} (${providerBal}): ${rpcErr?.message || 'RPC rejected'}`);
        errors.push({ depositId: syntheticDepositId, symbol: sym, message: rpcErr?.message || 'Could not credit wallet balance' });
        continue;
      }

      if (!result.already_processed) {
        creditedCount += 1;
        credited.push({ depositId: syntheticDepositId, symbol: sym.toUpperCase(), amount: providerBal, txHash: null });
        await createNotification({
          user: userId,
          type: 'transaction',
          title: `${sym.toUpperCase()} Deposit Credited`,
          message: `Your deposit of ${providerBal} ${sym.toUpperCase()} has been synced and credited to your Kerma crypto wallet.`,
          relatedTo: result.tx_id ? { table: 'transactions', id: result.tx_id } : undefined
        }).catch(() => undefined);
      }
    }
  }

  // 3. Reconcile any pending crypto withdrawals against Quidax (completes confirmed payouts and refunds failed/missing ones)
  let refundedWithdrawals = 0;
  let completedWithdrawals = 0;
  try {
    const { data: pendingWths } = await supabase
      .from('transactions')
      .select('id, reference, amount, currency, status, provider, metadata, crypto_details, created_at')
      .eq('user_id', userId)
      .eq('category', 'crypto')
      .eq('type', 'withdrawal')
      .in('status', ['pending', 'processing']);

    if (Array.isArray(pendingWths) && pendingWths.length > 0) {
      const providerWithdrawals = await quidaxService.getWithdrawals(quidaxUserId).catch(() => []);
      const doneStates = new Set(['done', 'completed', 'confirmed', 'successful', 'accepted']);
      const failedStates = new Set(['failed', 'rejected', 'cancelled', 'canceled', 'errored']);

      for (const tx of pendingWths) {
        const sym = String(tx.crypto_details?.symbol || tx.metadata?.symbol || tx.currency || '').toLowerCase();
        const qty = Number(tx.crypto_details?.quantity || tx.amount || 0);
        const providerRef = tx.provider?.reference ? String(tx.provider.reference) : null;
        const ageMs = Date.now() - new Date(tx.created_at).getTime();

        let match = providerWithdrawals.find(
          (w) => (providerRef && String(w.id) === providerRef) || (tx.reference && w.reference === tx.reference)
        );

        if (!match && providerRef) {
          match = await quidaxService.getWithdrawal(quidaxUserId, providerRef).catch(() => null);
        }

        if (match) {
          const wState = String(match.status || match.state || '').toLowerCase();
          if (doneStates.has(wState)) {
            await supabase
              .from('transactions')
              .update({
                status: 'completed',
                completed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                metadata: { ...(tx.metadata || {}), txid: match.txid || match.hash || tx.metadata?.txid || null }
              })
              .eq('id', tx.id);
            completedWithdrawals += 1;
          } else if (failedStates.has(wState) && sym && qty > 0) {
            await supabase.rpc('refund_crypto_withdrawal', {
              p_tx_id: tx.id,
              p_user_id: userId,
              p_symbol: sym,
              p_amount: qty,
              p_reason: match.reason || `Provider withdrawal ${wState}`
            });
            refundedWithdrawals += 1;
          }
        } else if (!providerRef && ageMs > 90 * 1000 && sym && qty > 0) {
          // Withdrawal was never accepted by Quidax (no provider reference and absent from Quidax list) — refund safely
          await supabase.rpc('refund_crypto_withdrawal', {
            p_tx_id: tx.id,
            p_user_id: userId,
            p_symbol: sym,
            p_amount: qty,
            p_reason: 'Withdrawal was not received by crypto provider; automatically refunded'
          });
          refundedWithdrawals += 1;
        }
      }
    }
  } catch (wErr) {
    logger.warn(`Pending crypto withdrawal reconciliation warning for user ${userId}: ${wErr.message}`);
  }

  return {
    success: true,
    creditedCount,
    pendingCount,
    checkedCount: deposits.length,
    credited,
    refundedWithdrawals,
    completedWithdrawals,
    providerBalances,
    ...(pendingDeposits.length > 0 ? { pendingDeposits } : {}),
    ...(errors.length > 0 ? { warnings: errors } : {}),
    message:
      creditedCount > 0
        ? `Credited ${creditedCount} new crypto deposit${creditedCount > 1 ? 's' : ''}!`
        : refundedWithdrawals > 0
          ? `Refunded ${refundedWithdrawals} undelivered crypto withdrawal${refundedWithdrawals > 1 ? 's' : ''} back to your balance.`
          : completedWithdrawals > 0
            ? `Confirmed ${completedWithdrawals} completed crypto withdrawal${completedWithdrawals > 1 ? 's' : ''}.`
            : errors.length > 0
              ? `Deposit detected on provider but could not be credited: ${errors[0].message}`
              : pendingCount > 0
                ? `Found ${pendingCount} incoming deposit${pendingCount > 1 ? 's' : ''} still awaiting blockchain confirmations.`
                : 'Your crypto deposits and withdrawals are up to date.'
  };
}

module.exports = {
  syncUserCryptoDeposits
};
