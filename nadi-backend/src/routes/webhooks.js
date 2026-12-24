const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const axios = require('axios');

const supabase = require('../utils/supabase');
const { createNotification } = require('../services/notification');
const logger = require('../utils/logger');

const FLUTTERWAVE_WEBHOOK_SECRET = process.env.FLUTTERWAVE_WEBHOOK_SECRET;
const QUIDAX_WEBHOOK_SECRET = process.env.QUIDAX_WEBHOOK_SECRET;

function safeCompareStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// -------------------------------------------------------------
// 1. FLUTTERWAVE WEBHOOK
// -------------------------------------------------------------
router.post('/flutterwave', async (req, res) => {
  let claimedEventId = null;
  try {
    const signature = req.headers['verif-hash'];
    if (!FLUTTERWAVE_WEBHOOK_SECRET || !safeCompareStrings(signature, FLUTTERWAVE_WEBHOOK_SECRET)) {
      logger.warn('Flutterwave webhook signature verification failed');
      return res.status(401).json({ message: 'Invalid signature' });
    }

    const event = req.body;
    const eventId = req.headers['x-event-id'] || event.id || event.data?.id || event.data?.tx_ref;

    logger.info(`Flutterwave webhook received: ${event.event} (eventId: ${eventId})`);

    if (eventId) {
      const { error: claimError } = await supabase.from('idempotency_keys').insert({
        event_id: String(eventId),
        event_type: event.event || 'charge.completed',
        reference: event.data?.tx_ref || event.data?.reference || String(eventId),
        payload: event
      });
      if (claimError) {
        if (claimError.code === '23505') {
          logger.info(`Duplicate webhook event skipped: ${eventId}`);
          return res.status(200).json({ received: true, skipped: true, message: 'Already processed' });
        }
        throw claimError;
      }
      claimedEventId = String(eventId);
    }

    if (event.event === 'transfer.completed') {
      await handleTransferCompleted(event.data);
    } else if (event.event === 'charge.completed') {
      await handleChargeCompleted(event.data, 'flutterwave');
    }

    res.status(200).json({ received: true });
  } catch (error) {
    if (claimedEventId) {
      await supabase.from('idempotency_keys').delete().eq('event_id', claimedEventId).catch(() => undefined);
    }
    logger.error('Flutterwave webhook error:', error);
    res.status(500).json({ message: 'Webhook processing failed' });
  }
});

// -------------------------------------------------------------
// 4. QUIDAX CRYPTO WEBHOOK
// -------------------------------------------------------------
router.post('/quidax', async (req, res) => {
  try {
    const signature = req.headers['quidax-signature'] || req.headers['x-quidax-signature'];
    if (!QUIDAX_WEBHOOK_SECRET || !signature || !Buffer.isBuffer(req.rawBody)) {
      return res.status(401).json({ message: 'Webhook verification required' });
    }
    const sections = typeof signature === 'string' ? signature.split(',').map(part => part.trim().split('=')) : [];
    const timestamp = sections[0]?.[1];
    const digest = sections[1]?.[1];
    if (!/^\d+$/.test(timestamp || '') || !/^[a-f0-9]{64}$/i.test(digest || '')) {
      return res.status(401).json({ message: 'Invalid signature' });
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - Number(timestamp)) > 300) {
      return res.status(401).json({ message: 'Webhook timestamp expired' });
    }
    const hash = crypto.createHmac('sha256', QUIDAX_WEBHOOK_SECRET)
      .update(timestamp + '.').update(req.rawBody).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(digest.toLowerCase()))) {
      return res.status(401).json({ message: 'Invalid signature' });
    }

    const event = req.body;
    const eventType = event.event;
    const data = event.data || {};
    if (eventType === 'deposit.confirmed' || eventType === 'deposit.successful') {
      const symbol = String(data.currency || '').toLowerCase();
      const amount = Number(data.amount);
      const providerUserId = data.user?.id;
      const depositId = data.id;
      if (!['btc', 'eth', 'usdt'].includes(symbol) || !Number.isFinite(amount) || amount <= 0 || !providerUserId || !depositId) {
        return res.status(400).json({ message: 'Invalid deposit event' });
      }
      const { data: result, error } = await supabase.rpc('process_crypto_deposit', {
        p_provider_user_id: String(providerUserId), p_deposit_id: String(depositId),
        p_symbol: symbol, p_amount: amount, p_hash: data.txid || data.hash || null
      });
      if (error || !result?.success) throw error || new Error('Deposit could not be reconciled');
    } else if (eventType === 'wallet.address.generated') {
      const symbol = String(data.currency || '').toLowerCase();
      const providerUserId = data.user?.id || data.user_id;
      const generatedAddress = data.address || data.fund_uid || null;
      if (['btc', 'eth', 'usdt'].includes(symbol) && providerUserId && generatedAddress) {
        const { data: targetUser } = await supabase
          .from('users')
          .select('id, preferences')
          .eq('preferences->>quidaxUserId', String(providerUserId))
          .maybeSingle();

        if (targetUser) {
          const prefs = targetUser.preferences && typeof targetUser.preferences === 'object' ? targetUser.preferences : {};
          const cryptoAddresses = prefs.cryptoAddresses && typeof prefs.cryptoAddresses === 'object' ? prefs.cryptoAddresses : {};
          cryptoAddresses[symbol] = {
            provider: 'quidax',
            verified: true,
            address: String(generatedAddress),
            network: data.network || symbol,
            updatedAt: new Date().toISOString()
          };
          await supabase
            .from('users')
            .update({
              preferences: { ...prefs, cryptoAddresses },
              updated_at: new Date().toISOString()
            })
            .eq('id', targetUser.id);
        }
      }
    } else if (eventType === 'withdraw.confirmed' || eventType === 'withdraw.successful') {
      const providerRef = String(data.id);
      await supabase
        .from('transactions')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('provider->>reference', providerRef)
        .eq('provider->>name', 'quidax')
        .eq('type', 'withdrawal')
        .in('status', ['pending', 'processing']);
    }

    res.status(200).json({ received: true });
  } catch (error) {
    logger.error('Quidax webhook error:', error);
    res.status(500).json({ message: 'Webhook processing failed' });
  }
});

// -------------------------------------------------------------
// SHARED HANDLERS
// -------------------------------------------------------------
async function handleTransferCompleted(data) {
  const { reference, status, complete_status } = data;
  const isSuccess = status === 'SUCCESSFUL' || complete_status === 'SUCCESSFUL';
  if (!isSuccess && status !== 'FAILED' && complete_status !== 'FAILED') return;

  logger.info(`Transfer webhook status for ${reference}: ${status} (success: ${isSuccess})`);

  if (isSuccess) {
    const { data: transaction, error } = await supabase
      .from('transactions')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('reference', reference)
      .eq('type', 'withdrawal')
      .in('status', ['pending', 'processing'])
      .select()
      .maybeSingle();

    if (error) throw error;

    if (transaction) {
      await createNotification({
        user: transaction.user_id,
        type: 'transaction',
        title: 'Withdrawal Successful',
        message: `NGN ${parseFloat(transaction.amount).toLocaleString()} has been sent to your bank account`,
        relatedTo: { table: 'transactions', id: transaction.id },
        channels: { inApp: true, email: true, sms: true }
      }).catch(err => logger.error('Webhook notification error:', err));
    }

    return;
  }

  const { data: transaction } = await supabase
    .from('transactions')
    .select('*')
    .eq('reference', reference)
    .eq('type', 'withdrawal')
    .in('status', ['pending', 'processing'])
    .maybeSingle();

  if (!transaction) return;

  const { error: refundError } = await supabase.rpc('refund_wallet_withdrawal', {
    p_tx_id: transaction.id,
    p_user_id: transaction.user_id,
    p_amount: parseFloat(transaction.amount),
    p_reason: complete_status || 'Transfer failed'
  });

  if (refundError) throw refundError;

  await createNotification({
    user: transaction.user_id,
    type: 'transaction',
    title: 'Withdrawal Failed',
    message: `Your withdrawal of NGN ${parseFloat(transaction.amount).toLocaleString()} failed. The amount has been refunded to your wallet.`,
    relatedTo: { table: 'transactions', id: transaction.id },
    channels: { inApp: true, email: true, sms: true }
  }).catch(err => logger.error('Webhook notification error:', err));
}

async function handleChargeCompleted(data, providerName = 'flutterwave') {
  if (!data?.id || !process.env.FLUTTERWAVE_SECRET_KEY) throw new Error('Payment verification unavailable');
  const verified = await axios.get(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(data.id)}/verify`, {
    headers: { Authorization: `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}` }, timeout: 15000
  });
  const payment = verified.data?.data;
  if (verified.data?.status !== 'success' || payment?.status !== 'successful' || payment.currency !== 'NGN'
      || payment.tx_ref !== data.tx_ref || String(payment.id) !== String(data.id)) {
    throw new Error('Payment verification failed');
  }
  const { tx_ref, amount, id } = payment;
  const { data: tx, error: lookupError } = await supabase.from('transactions').select('*')
    .eq('reference', tx_ref).maybeSingle();
  if (lookupError) throw lookupError;
  if (!tx || tx.type !== 'deposit' || tx.direction !== 'credit' || tx.currency !== 'NGN'
      || Number(tx.amount) !== Number(amount) || !Number.isFinite(Number(amount)) || Number(amount) <= 0
      || !['pending', 'processing', 'completed'].includes(tx.status)) {
    throw new Error('Payment does not match an initialized wallet deposit');
  }
  const userId = tx.user_id;

  const { data: result, error } = await supabase.rpc('execute_wallet_deposit', {
    p_user_id: userId,
    p_amount: parseFloat(amount),
    p_ref: tx_ref,
    p_provider_name: providerName,
    p_provider_ref: String(id || tx_ref),
    p_auth_code: null
  });

  if (error || !result?.success) {
    throw new Error(error ? error.message : 'execute_wallet_deposit RPC failed');
  }

  if (!result.already_processed) {
    await createNotification({
      user: userId,
      type: 'transaction',
      title: 'Wallet Funded',
      message: `Your wallet has been credited with NGN ${parseFloat(amount).toLocaleString()}`,
      relatedTo: { table: 'transactions', id: result.tx_id },
      channels: { inApp: true, email: true, sms: true }
    }).catch(err => logger.error('Webhook notification error:', err));

    // Automatic one-time referral bonus payout on first qualifying deposit (>= NGN 1,000)
    if (Number(amount) >= 1000) {
      try {
        const bonusAmount = 500;
        const bonusRef = `REF-BONUS-${String(userId).slice(0, 8)}-${Date.now()}`;
        const { data: claimRes, error: claimErr } = await supabase.rpc('claim_referral_bonus', {
          p_referred_user_id: userId,
          p_bonus_amount: bonusAmount,
          p_ref: bonusRef
        });

        if (!claimErr && claimRes?.claimed && claimRes?.referrer_id) {
          await createNotification({
            user: claimRes.referrer_id,
            type: 'wallet',
            title: 'Referral Bonus Credited!',
            message: `You earned ₦${bonusAmount.toLocaleString()} because your referral funded their Kerma wallet.`,
            relatedTo: { table: 'transactions', id: claimRes.tx_id }
          }).catch(() => undefined);
        }
      } catch (refErr) {
        logger.warn('Referral bonus processing skipped:', refErr.message);
      }
    }
  }
}

module.exports = router;
