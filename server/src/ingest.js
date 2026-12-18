// Zero-friction ingestion: per-workspace webhook URLs (token in the path) + the authenticated "Connect" API.
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { q } from './db.js';
import { verifyMetaSignature, verifyShopifyHmac, safeEqual, mask } from './secrets.js';
import { getConnector, saveConnector, deleteConnector, listConnectorStatus, sendingCapabilities, CONNECTOR_KINDS } from './connectors.js';
import { hubspotStalledDeals, pipedriveStalledDeals, verifyCrm } from './crm.js';
import { processMissedCall, processForm, processEmail, processWhatsAppWebhook, processShopifyCheckout, processShopifyOrder, processMetaLead, importCrmDeals } from './intake.js';

const raw = (req, _res, buf) => { req.rawBody = buf; };
export const bodyParsers = [express.json({ limit: '1mb', verify: raw }), express.urlencoded({ extended: false, limit: '1mb', verify: raw })];
const GRAPH = () => process.env.WHATSAPP_GRAPH_VERSION || 'v27.0';
const isAdmin = req => ['owner', 'admin'].includes(req.workspaceRole);
const newToken = () => crypto.randomBytes(24).toString('hex');

export async function ensureIngestToken(workspaceId) {
  const cur = (await q('SELECT ingest_token FROM workspaces WHERE id=$1', [workspaceId])).rows[0]?.ingest_token;
  if (cur) return cur;
  const t = newToken();
  const r = await q('UPDATE workspaces SET ingest_token=$2 WHERE id=$1 AND ingest_token IS NULL RETURNING ingest_token', [workspaceId, t]);
  return r.rows[0]?.ingest_token || (await q('SELECT ingest_token FROM workspaces WHERE id=$1', [workspaceId])).rows[0].ingest_token;
}

/** Public, token-authenticated webhook routes. Mounted BEFORE the global CORS/body middleware so any website can post a form. */
export function mountIngest(app, { rateLimit, wrap }) {
  const router = express.Router();
  router.use(cors({ origin: true, methods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 }));
  router.use(bodyParsers);
  const hits = new Map();
  const SYNC = () => process.env.LR_SYNC_WEBHOOKS === '1';

  router.param('token', (req, res, next, token) => (async () => {
    if (!/^[a-f0-9]{32,64}$/.test(token)) return res.status(404).json({ error: 'Unknown ingest URL' });
    if (!rateLimit(hits, token, 300, 60000)) return res.status(429).json({ error: 'Rate limit exceeded' });
    const { rows } = await q('SELECT * FROM workspaces WHERE ingest_token=$1', [token]);
    if (!rows[0]) return res.status(404).json({ error: 'Unknown ingest URL' });
    req.ws = rows[0]; next();
  })().catch(next));

  // Acknowledge fast for Meta/Shopify (they retry on slow replies), but process synchronously in tests.
  const ack = (res, work) => {
    if (SYNC()) return work().then(r => res.json({ ok: true, results: r })).catch(e => { console.error('webhook error:', e.message); res.status(500).json({ error: 'processing failed' }); });
    res.json({ received: true }); work().catch(e => console.error('webhook processing error:', e.message));
  };
  const respond = (req, res, out) => {
    const code = out.ok ? 200 : (out.reason === 'lead_limit' ? 402 : 422);
    if (req.accepts(['json', 'html']) === 'html' && req.is('application/x-www-form-urlencoded')) return res.status(code).type('html').send(out.ok ? '<!doctype html><meta charset="utf-8"><title>Thanks</title><p style="font:18px system-ui;margin:3rem auto;max-width:30rem">Thanks! We\'ll be in touch shortly.</p>' : '<!doctype html><meta charset="utf-8"><p>Sorry, we could not process that submission.</p>');
    res.status(code).json(out);
  };

  router.post('/:token/missed-call', wrap(async (req, res) => respond(req, res, await processMissedCall(req.ws, req.body || {}))));
  router.post('/:token/form', wrap(async (req, res) => respond(req, res, await processForm(req.ws, req.body || {}))));
  router.post('/:token/lead', wrap(async (req, res) => {
    const b = req.body || {}; const ev = String(b.event || b.type || '').toLowerCase();
    respond(req, res, ev.includes('call') ? await processMissedCall(req.ws, b) : ev === 'email' ? await processEmail(req.ws, b) : await processForm(req.ws, b));
  }));
  router.post('/:token/email', wrap(async (req, res) => respond(req, res, await processEmail(req.ws, req.body || {}))));

  // WhatsApp Cloud API: GET = Meta's subscription handshake; POST = inbound messages.
  router.get('/:token/whatsapp', (req, res) => (req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'] || '', req.params.token)) ? res.type('text').send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403));
  router.post('/:token/whatsapp', wrap(async (req, res) => {
    const cfg = await getConnector(req.ws.id, 'whatsapp');
    const secret = cfg?.app_secret || process.env.WHATSAPP_APP_SECRET;
    if (!secret) return res.status(501).json({ error: 'Add your Meta app secret in Connect → WhatsApp so webhooks can be verified.' });
    if (!verifyMetaSignature(req.rawBody, req.get('X-Hub-Signature-256'), secret)) return res.status(401).json({ error: 'Invalid signature' });
    ack(res, () => processWhatsAppWebhook(req.ws, req.body));
  }));

  // Meta Lead Ads (Instant Forms): webhook gives a leadgen_id; we fetch the answers from the Graph API.
  router.get('/:token/meta', (req, res) => (req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'] || '', req.params.token)) ? res.type('text').send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403));
  router.post('/:token/meta', wrap(async (req, res) => {
    const cfg = await getConnector(req.ws.id, 'meta');
    if (!cfg?.page_access_token || !cfg?.app_secret) return res.status(501).json({ error: 'Connect Meta Lead Ads first (page access token + app secret).' });
    if (!verifyMetaSignature(req.rawBody, req.get('X-Hub-Signature-256'), cfg.app_secret)) return res.status(401).json({ error: 'Invalid signature' });
    ack(res, async () => {
      const out = [];
      for (const e of req.body?.entry || []) for (const c of e.changes || []) {
        if (c.field !== 'leadgen' || !c.value?.leadgen_id) continue;
        const id = String(c.value.leadgen_id);
        if ((await q('SELECT 1 FROM leads WHERE workspace_id=$1 AND external_id=$2', [req.ws.id, `meta:${id}`])).rowCount) { out.push({ ok: true, duplicate: true }); continue; }
        const r = await fetch(`https://graph.facebook.com/${GRAPH()}/${encodeURIComponent(id)}?access_token=${encodeURIComponent(cfg.page_access_token)}`, { signal: AbortSignal.timeout(8000) });
        const lead = await r.json().catch(() => ({}));
        if (!r.ok) { out.push({ ok: false, reason: `graph_${r.status}`, error: lead.error?.message }); continue; }
        out.push(await processMetaLead(req.ws, { ...lead, id }));
      }
      return out;
    });
  }));

  // Shopify: checkouts/create|update (abandoned cart) and orders/create|paid (close the loop).
  router.post('/:token/shopify', wrap(async (req, res) => {
    const cfg = await getConnector(req.ws.id, 'shopify');
    if (!cfg?.webhook_secret) return res.status(501).json({ error: 'Connect Shopify first (webhook signing secret).' });
    if (!verifyShopifyHmac(req.rawBody, req.get('X-Shopify-Hmac-Sha256'), cfg.webhook_secret)) return res.status(401).json({ error: 'Invalid signature' });
    const topic = String(req.get('X-Shopify-Topic') || '');
    ack(res, async () => {
      if (topic.startsWith('checkouts/')) return [await processShopifyCheckout(req.ws, req.body, { delayMinutes: Number(cfg.abandon_delay_minutes) || 60 })];
      if (topic === 'orders/create' || topic === 'orders/paid') return [await processShopifyOrder(req.ws, req.body)];
      return [{ ok: true, ignored: `topic:${topic}` }];
    });
  }));

  app.use('/api/ingest', router);
}

// ---------------- Authenticated Connect API ----------------
const FIELDS = {
  whatsapp: { required: ['access_token', 'phone_number_id'], optional: ['app_secret', 'template_name', 'template_language'] },
  meta: { required: ['page_access_token', 'app_secret'], optional: [] },
  shopify: { required: ['webhook_secret'], optional: ['abandon_delay_minutes'] },
  hubspot: { required: ['access_token'], optional: [] },
  pipedrive: { required: ['api_token'], optional: [] },
};

export function mountConnect(app, { auth, wrap, bad, publicBase }) {
  const urls = (token) => { const b = `${publicBase()}/api/ingest/${token}`; return { form: `${b}/form`, missed_call: `${b}/missed-call`, email: `${b}/email`, whatsapp: `${b}/whatsapp`, meta: `${b}/meta`, shopify: `${b}/shopify`, generic: `${b}/lead` }; };

  app.get('/api/connect', auth, wrap(async (req, res) => {
    const caps = await sendingCapabilities(req.workspaceId);
    const status = await listConnectorStatus(req.workspaceId);
    const base = { connectors: status, capabilities: { email: caps.email, whatsapp: caps.whatsapp, whatsapp_template: caps.whatsapp_template }, can_manage: isAdmin(req) };
    if (!isAdmin(req)) return res.json({ ...base, token: null, urls: null });
    const token = await ensureIngestToken(req.workspaceId);
    res.json({ ...base, token, urls: urls(token), verify_token: token });
  }));

  app.post('/api/connect/rotate-token', auth, wrap(async (req, res) => {
    if (!isAdmin(req)) return bad(res, 'Admin access required', 403);
    const t = newToken(); await q('UPDATE workspaces SET ingest_token=$2 WHERE id=$1', [req.workspaceId, t]);
    res.json({ token: t, urls: urls(t), verify_token: t });
  }));

  app.put('/api/connect/:kind', auth, wrap(async (req, res) => {
    if (!isAdmin(req)) return bad(res, 'Admin access required', 403);
    const kind = req.params.kind; const spec = FIELDS[kind]; if (!spec) return bad(res, 'Unknown connector', 404);
    const prev = (await getConnector(req.workspaceId, kind)) || {};
    const cfg = {};
    for (const k of [...spec.required, ...spec.optional]) { const v = String(req.body?.[k] ?? '').trim().slice(0, 600); cfg[k] = v || prev[k] || ''; }
    const missing = spec.required.filter(k => !cfg[k]); if (missing.length) return bad(res, `Missing: ${missing.join(', ')}`);
    let hint = mask(cfg[spec.required[0]]);
    try {
      if (kind === 'whatsapp') {
        const r = await fetch(`https://graph.facebook.com/${GRAPH()}/${encodeURIComponent(cfg.phone_number_id)}?fields=display_phone_number,verified_name`, { headers: { Authorization: `Bearer ${cfg.access_token}` }, signal: AbortSignal.timeout(8000) });
        const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error?.message || `Meta rejected the credentials (${r.status})`);
        hint = d.display_phone_number || hint;
      } else if (kind === 'meta') {
        const r = await fetch(`https://graph.facebook.com/${GRAPH()}/me?access_token=${encodeURIComponent(cfg.page_access_token)}`, { signal: AbortSignal.timeout(8000) });
        const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error?.message || `Meta rejected the token (${r.status})`);
        hint = d.name || hint;
      } else if (kind === 'hubspot' || kind === 'pipedrive') await verifyCrm(kind, cfg);
      else if (kind === 'shopify') cfg.abandon_delay_minutes = String(Math.min(1440, Math.max(5, Number(cfg.abandon_delay_minutes) || 60)));
    } catch (e) { return bad(res, `Could not verify ${kind}: ${e.message}`, 422); }
    await saveConnector(req.workspaceId, kind, cfg, hint);
    res.json({ ok: true, kind, hint });
  }));

  app.delete('/api/connect/:kind', auth, wrap(async (req, res) => {
    if (!isAdmin(req)) return bad(res, 'Admin access required', 403);
    if (!CONNECTOR_KINDS.includes(req.params.kind)) return bad(res, 'Unknown connector', 404);
    await deleteConnector(req.workspaceId, req.params.kind); res.json({ ok: true });
  }));

  app.post('/api/connect/:kind/import', auth, wrap(async (req, res) => {
    if (!isAdmin(req)) return bad(res, 'Admin access required', 403);
    const kind = req.params.kind; if (!['hubspot', 'pipedrive'].includes(kind)) return bad(res, 'Import is available for HubSpot and Pipedrive', 404);
    const cfg = await getConnector(req.workspaceId, kind); if (!cfg) return bad(res, `Connect ${kind} first`, 409);
    const ws = (await q('SELECT * FROM workspaces WHERE id=$1', [req.workspaceId])).rows[0];
    try {
      const deals = kind === 'hubspot' ? await hubspotStalledDeals(cfg.access_token, 25) : await pipedriveStalledDeals(cfg, 25);
      res.json({ found: deals.length, ...(await importCrmDeals(ws, deals)) });
    } catch (e) { return bad(res, `${kind} import failed: ${e.message}`, 502); }
  }));
}
