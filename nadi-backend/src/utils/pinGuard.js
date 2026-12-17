const bcrypt = require('bcryptjs');
const supabase = require('./supabase');

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

/**
 * Verifies a user's 4-digit transaction PIN with brute-force lockout protection.
 * @param {string} userId
 * @param {string} pin
 * @returns {Promise<{ ok: boolean, status?: number, message?: string, requiresPinSetup?: boolean }>}
 */
async function verifyUserTransactionPin(userId, pin) {
  const { data: profile, error } = await supabase
    .from('users')
    .select('transaction_pin, preferences')
    .eq('id', userId)
    .maybeSingle();

  if (error || !profile || !profile.transaction_pin) {
    return {
      ok: false,
      status: 400,
      requiresPinSetup: true,
      message: 'You must set up a transaction PIN first'
    };
  }

  const prefs = profile.preferences && typeof profile.preferences === 'object' ? profile.preferences : {};
  if (prefs.pinLockUntil && new Date(prefs.pinLockUntil) > new Date()) {
    return {
      ok: false,
      status: 423,
      message: 'Transaction PIN is temporarily locked due to too many failed attempts. Try again later.'
    };
  }

  const normalizedPin = typeof pin === 'string' ? pin.trim() : String(pin || '').trim();
  const isFourDigits = /^\d{4}$/.test(normalizedPin);
  const isValid = isFourDigits && await bcrypt.compare(normalizedPin, profile.transaction_pin);

  if (!isValid) {
    const attempts = Number(prefs.pinAttempts || 0) + 1;
    const nextPrefs = {
      ...prefs,
      pinAttempts: attempts >= MAX_PIN_ATTEMPTS ? 0 : attempts,
      pinLockUntil: attempts >= MAX_PIN_ATTEMPTS
        ? new Date(Date.now() + PIN_LOCK_MS).toISOString()
        : null
    };
    await supabase
      .from('users')
      .update({ preferences: nextPrefs, updated_at: new Date().toISOString() })
      .eq('id', userId);

    return {
      ok: false,
      status: attempts >= MAX_PIN_ATTEMPTS ? 423 : 401,
      message: attempts >= MAX_PIN_ATTEMPTS
        ? 'Too many incorrect PIN attempts. Transaction PIN locked for 15 minutes.'
        : 'Invalid transaction PIN'
    };
  }

  if (prefs.pinAttempts || prefs.pinLockUntil) {
    const nextPrefs = { ...prefs, pinAttempts: 0, pinLockUntil: null };
    await supabase
      .from('users')
      .update({ preferences: nextPrefs, updated_at: new Date().toISOString() })
      .eq('id', userId);
  }

  return { ok: true };
}

module.exports = { verifyUserTransactionPin, MAX_PIN_ATTEMPTS, PIN_LOCK_MS };
