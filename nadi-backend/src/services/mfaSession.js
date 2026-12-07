const supabase = require('../utils/supabase');

// Only call with a token already validated by Supabase, or returned by its login API.
function sessionId(token) {
  try {
    const id = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).session_id;
    return /^[0-9a-f-]{36}$/i.test(id || '') ? id : null;
  } catch { return null; }
}
async function approveSession(token, userId) {
  const id = sessionId(token);
  if (!id) throw new Error('Session verification unavailable');
  const { error } = await supabase.from('verified_mfa_sessions').upsert({ session_id: id, user_id: userId });
  if (error) throw error;
}
async function hasVerifiedSession(token, userId) {
  const id = sessionId(token);
  if (!id) return false;
  const { data, error } = await supabase.from('verified_mfa_sessions').select('session_id')
    .eq('session_id', id).eq('user_id', userId).maybeSingle();
  return !error && Boolean(data);
}
module.exports = { approveSession, hasVerifiedSession };
