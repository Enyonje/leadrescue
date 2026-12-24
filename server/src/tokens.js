import crypto from 'node:crypto';
// Signed, stateless tokens for public links (unsubscribe, feedback, signup attribution). Never contain secrets, only a kind and an id.
const secret = () => process.env.JWT_SECRET || '';
const mac = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url').slice(0, 22);
export function signToken(kind, id) { const body = Buffer.from(`${kind}.${id}`).toString('base64url'); return `${body}.${mac(body)}`; }
export function verifyToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !secret()) return null;
  const good = mac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  const [kind, id] = Buffer.from(body, 'base64url').toString().split('.');
  return kind && /^\d+$/.test(id) ? { kind, id: Number(id) } : null;
}
