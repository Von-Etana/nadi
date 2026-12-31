const crypto = require('crypto');
const supabase = require('../utils/supabase');
const logger = require('../utils/logger');

/**
 * Optional client-supplied Idempotency-Key guard for state-changing financial requests.
 * When a client sends `Idempotency-Key`, claims it atomically in `idempotency_keys`
 * scoped to (userId + method + path + key) to prevent duplicate execution on retries.
 */
function idempotencyGuard(req, res, next) {
  const rawKey = req.headers?.['idempotency-key'];
  if (!rawKey) return next();

  const trimmed = String(rawKey).trim();
  if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Idempotency-Key header format'
    });
  }

  const actor = req.user?.id || req.ip || 'anon';
  const digest = crypto
    .createHash('sha256')
    .update(`${actor}:${req.method}:${req.baseUrl}${req.path}:${trimmed}`)
    .digest('hex');
  const eventId = `idem:${digest}`;

  supabase
    .from('idempotency_keys')
    .insert({
      event_id: eventId,
      event_type: `${req.method} ${req.baseUrl}${req.path}`,
      reference: trimmed.slice(0, 120),
      payload: { actor }
    })
    .then(({ error }) => {
      if (error) {
        if (error.code === '23505') {
          return res.status(409).json({
            success: false,
            code: 'DUPLICATE_REQUEST',
            message: 'A request with this Idempotency-Key has already been processed or is in flight.'
          });
        }
        logger.warn('Idempotency key write failed, failing closed:', error.message);
        return res.status(503).json({
          success: false,
          message: 'Unable to verify request idempotency. Please retry shortly.'
        });
      }

      // Release key if the handler responds with a 5xx server error so the client can safely retry
      res.on('finish', () => {
        if (res.statusCode >= 500) {
          Promise.resolve(
            supabase.from('idempotency_keys').delete().eq('event_id', eventId)
          ).catch(() => undefined);
        }
      });

      return next();
    })
    .catch((err) => {
      logger.error('Idempotency guard error:', err);
      return res.status(503).json({
        success: false,
        message: 'Unable to verify request idempotency. Please retry shortly.'
      });
    });
}

module.exports = idempotencyGuard;
