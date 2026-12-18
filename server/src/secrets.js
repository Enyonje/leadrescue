import crypto from 'node:crypto';

// AES-256-GCM envelope for connector credentials stored in Postgres.
// Key = SHA-256(CONNECTOR_SECRET || JWT_SECRET). Rotating the secret invalidates stored connectors (users reconnect).
const key = () => crypto.createHash('sha256').update(process.env.CONNECTOR_SECRET || process.env.JWT_SECRET || 'local-only-change-me').digest();

export function encryptJson(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decryptJson(b64) {
  const buf = Buffer.from(String(b64), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
}

export const mask = v => { const s = String(v || ''); return s ? `••••${s.slice(-4)}` : ''; };

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Meta (WhatsApp / Lead Ads): header "sha256=<hex>" = HMAC-SHA256(rawBody, appSecret). */
export function verifyMetaSignature(raw, header, secret) {
  if (!raw || !header || !secret) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(header, expected);
}

/** Shopify: header X-Shopify-Hmac-Sha256 = base64(HMAC-SHA256(rawBody, secret)). */
export function verifyShopifyHmac(raw, header, secret) {
  if (!raw || !header || !secret) return false;
  return safeEqual(header, crypto.createHmac('sha256', secret).update(raw).digest('base64'));
}
