const crypto = require('crypto');
const { validateSafeAssetRef } = require('../utils/uploadGuard');

describe('Security Hardening Regression Tests', () => {
  describe('uploadGuard.validateSafeAssetRef', () => {
    it('rejects javascript:, data:text/html, and SVG payloads', () => {
      expect(validateSafeAssetRef('javascript:alert(1)').ok).toBe(false);
      expect(validateSafeAssetRef('data:text/html,<script>alert(1)</script>', { allowDataImage: true }).ok).toBe(false);
      expect(
        validateSafeAssetRef(
          `data:image/svg+xml;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`,
          { allowDataImage: true }
        ).ok
      ).toBe(false);
    });

    it('rejects disguised image payloads with invalid magic bytes', () => {
      const fakePng = `data:image/png;base64,${Buffer.from('not-a-real-png').toString('base64')}`;
      expect(validateSafeAssetRef(fakePng, { allowDataImage: true }).ok).toBe(false);
    });

    it('accepts valid PNG magic-byte data URI and HTTPS URLs', () => {
      const validPngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const validPng = `data:image/png;base64,${validPngHeader.toString('base64')}`;
      expect(validateSafeAssetRef(validPng, { allowDataImage: true }).ok).toBe(true);
      expect(validateSafeAssetRef('https://cdn.example.com/receipt.png').ok).toBe(true);
    });
  });
});
