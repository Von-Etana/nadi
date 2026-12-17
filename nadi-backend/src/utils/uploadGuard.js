const MAX_DEFAULT_IMAGE_BYTES = 3 * 1024 * 1024;

function hasValidImageSignature(mimeType, bytes) {
  if (!bytes || bytes.length === 0) return false;
  if (mimeType === 'image/png') {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  }
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  }
  if (mimeType === 'image/webp') {
    return bytes.length >= 12
      && bytes.subarray(0, 4).toString() === 'RIFF'
      && bytes.subarray(8, 12).toString() === 'WEBP';
  }
  return false;
}

/**
 * Validates that a user-supplied file/image reference is either a safe http(s) URL
 * or (when enabled) a valid PNG/JPEG/WebP base64 data URI with matching magic bytes.
 */
function validateSafeAssetRef(value, { allowDataImage = false, maxBytes = MAX_DEFAULT_IMAGE_BYTES } = {}) {
  if (typeof value !== 'string') return { ok: false, message: 'Asset reference must be a string' };
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 5 * 1024 * 1024) {
    return { ok: false, message: 'Asset reference is empty or too large' };
  }

  if (trimmed.startsWith('data:')) {
    if (!allowDataImage) {
      return { ok: false, message: 'Data URIs are not allowed' };
    }
    const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(trimmed);
    if (!match) {
      return { ok: false, message: 'Only PNG, JPEG, or WebP images are allowed' };
    }
    const mimeType = match[1].toLowerCase();
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length === 0 || bytes.length > maxBytes || !hasValidImageSignature(mimeType, bytes)) {
      return { ok: false, message: 'Invalid or oversized image content' };
    }
    return { ok: true, value: trimmed };
  }

  try {
    const parsed = new URL(trimmed);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      return { ok: false, message: 'Only HTTP(S) URLs are allowed' };
    }
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      return { ok: false, message: 'Only HTTPS URLs are allowed in production' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, message: 'Invalid URL format' };
  }
}

module.exports = { validateSafeAssetRef, hasValidImageSignature };
