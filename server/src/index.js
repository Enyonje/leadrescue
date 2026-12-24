import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { q, migrate, pool } from './db.js';
import { PLAN_LIMITS, STATUSES, decorate, aiMessage, channelFor, splitDraft, EMAIL_RE, digits } from './logic.js';
import { sendMail } from './mail.js';
import { sendDigests, sendDigestFor } from './digest.js';
import { PRESETS, PRESET_COLUMNS } from './presets.js';
import { mountLanding } from './landing.js';
import { mountIngest, mountConnect } from './ingest.js';
import { sendAndLog, queueFollowupSequence, deliverDraft, markLeadReplied, applyStatusChange, touchLeadAfterOutreach, createDraft, buildContext, getWorkspace, autoSendDue, autopilotScan, fallbackScan } from './outreach.js';
import { computeStats, computeInsights, activityFeed } from './insights.js';

const app = express();
const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'local-only-change-me');
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in production.');
}
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
const APP_URL = (process.env.APP_URL || 'https://leadrescue.nexusthecore.com' || 'http://localhost:5173').replace(/\/$/, '');
const CREDIT_PACKS = {
  credits_25: { credits: 25, usd: 9, env: 'PADDLE_PRICE_CREDITS_25' },
  credits_100: { credits: 100, usd: 29, env: 'PADDLE_PRICE_CREDITS_100' },
  credits_300: { credits: 300, usd: 69, env: 'PADDLE_PRICE_CREDITS_300' },
};
const WELCOME_CREDITS = 10;
const publicBase = () => (process.env.API_PUBLIC_URL || APP_URL).replace(/\/$/, '');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const tries = new Map(); // per-process rate limiter; use a shared store for multi-instance production
const authAttempts = new Map();
function rateLimit(map, key, max, windowMs) {
  const now = Date.now();
  const recent = (map.get(key) || []).filter(t => now - t < windowMs);
  if (recent.length >= max) return false;
  recent.push(now); map.set(key, recent);
  if (map.size > 10000) for (const [k, v] of map) if (!v.some(t => now - t < windowMs)) map.delete(k);
  return true;
}
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const TRANSIENT_PG_CODES = new Set(['57P01', '57P02', '57P03', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);

function isTransientDbError(err) {
  const code = err?.code || err?.cause?.code;
  const msg = String(err?.message || '').toLowerCase();
  return (
    TRANSIENT_PG_CODES.has(code) ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection terminated due to connection timeout') ||
    msg.includes('connection timeout') ||
    msg.includes('terminating connection') ||
    msg.includes('connection reset')
  );
}

async function withDbRetry(fn, retries = 2, baseDelayMs = 250) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientDbError(err) || attempt === retries) throw err;
      await new Promise(r => setTimeout(r, baseDelayMs * (attempt + 1)));
    }
  }
  throw lastErr;
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
mountIngest(app, { rateLimit, wrap });
app.use(cors({
  origin(origin, cb) {
    if (!origin || (!ALLOWED_ORIGINS.length && process.env.NODE_ENV !== 'production') || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    return cb(new Error('Origin not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Workspace-Id'],
  maxAge: 86400,
}));

// ---- Paddle Billing webhook: signature-verified, idempotent subscription updates ----
app.post('/api/webhooks/paddle', express.raw({ type: 'application/json' }), wrap(async (req, res) => {
  const secret = process.env.PADDLE_WEBHOOK_SECRET; if (!secret) return bad(res, 'Paddle webhook is not configured', 501);
  const header = req.get('Paddle-Signature') || ''; const entries = header.split(';').map(x => x.trim().split('='));
  const ts = entries.find(([k]) => k === 'ts')?.[1]; const signatures = entries.filter(([k]) => k === 'h1').map(([, v]) => v);
  if (!ts || !signatures.length || !/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return bad(res, 'Invalid or expired webhook signature', 401);
  const expected = crypto.createHmac('sha256', secret).update(`${ts}:${req.body.toString()}`).digest('hex');
  const valid = signatures.some(signature => signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)));
  if (!valid) return bad(res, 'Invalid webhook signature', 401);
  let evt; try { evt = JSON.parse(req.body.toString()); } catch { return bad(res, 'Invalid webhook JSON'); }
  const eventId = String(evt.event_id || ''); const eventName = String(evt.event_type || 'unknown'); const data = evt.data || {};
  if (!eventId) return bad(res, 'Webhook event_id missing');
  const custom = data.custom_data || {}; const userId = Number(custom.user_id) || null; const workspaceId = Number(custom.workspace_id) || null;
  const priceId = data.items?.[0]?.price?.id || data.items?.[0]?.price_id || '';
  const priceMap = { starter: process.env.PADDLE_PRICE_STARTER, growth: process.env.PADDLE_PRICE_GROWTH, pro: process.env.PADDLE_PRICE_PRO, business: process.env.PADDLE_PRICE_BUSINESS, agency: process.env.PADDLE_PRICE_AGENCY };
  const plan = Object.keys(priceMap).find(k => priceMap[k] && priceMap[k] === priceId);
  await q('INSERT INTO billing_events(provider_event_id,event_name,user_id,workspace_id,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider_event_id) DO NOTHING', [eventId, eventName, userId, workspaceId, evt]);
  // Pay-as-you-recover credit packs: a completed one-time transaction grants credits exactly once (ledger ref = event id).
  if (eventName === 'transaction.completed' && workspaceId) {
    const packKey = Object.keys(CREDIT_PACKS).find(k => process.env[CREDIT_PACKS[k].env] && data.items?.some(i => (i.price?.id || i.price_id) === process.env[CREDIT_PACKS[k].env]));
    if (packKey) {
      const pack = CREDIT_PACKS[packKey];
      const cents = Number(data.details?.totals?.total) || pack.usd * 100;
      const g = await q('INSERT INTO credit_ledger(workspace_id,delta,reason,ref,amount_cents) VALUES($1,$2,$3,$4,$5) ON CONFLICT(ref) DO NOTHING RETURNING id', [workspaceId, pack.credits, `purchase:${packKey}`, `paddle:${eventId}`, cents]);
      if (g.rowCount) await q("UPDATE workspaces SET credits=credits+$2,plan=CASE WHEN plan='free' THEN 'payg' ELSE plan END WHERE id=$1", [workspaceId, pack.credits]);
    }
  }
  if (eventName.startsWith('subscription.') && userId && plan) {
    const status = String(data.status || ''); const active = ['active', 'trialing'].includes(status); const nextPlan = active ? plan : 'free';
    await q('UPDATE users SET plan=$1 WHERE id=$2', [nextPlan, userId]);
    if (workspaceId) await q('UPDATE workspaces SET plan=$1 WHERE id=$2', [nextPlan, workspaceId]);
    await q(`INSERT INTO subscriptions(user_id,workspace_id,provider,provider_subscription_id,customer_id,variant_id,plan,status,renews_at)
      VALUES($1,$2,'paddle',$3,$4,$5,$6,$7,$8) ON CONFLICT(provider_subscription_id) DO UPDATE SET status=EXCLUDED.status,plan=EXCLUDED.plan,renews_at=EXCLUDED.renews_at,updated_at=now()`,
      [userId, workspaceId, data.id, data.customer_id || null, priceId, plan, status, data.next_billed_at || null]);
  }
  res.json({ received: true });
}));

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'leadrescue-api' }));

// ---- Auth ----
const sign = u => jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '30d' });
const pub = (u, w = null) => ({ id: u.id, email: u.email, biz: u.biz, plan: w?.plan || u.plan, limit: PLAN_LIMITS[w?.plan || u.plan] || PLAN_LIMITS.free, workspace: w ? { id: w.id, name: w.name, role: w.role, plan: w.plan } : null });
async function auth(req, res, next) {
  try {
    const t = (req.get('Authorization') || '').replace('Bearer ', '');
    const { id } = jwt.verify(t, JWT_SECRET);
    const { rows } = await q('SELECT * FROM users WHERE id=$1', [id]);
    if (!rows[0]) return bad(res, 'Unauthorized', 401);
    req.user = rows[0];
    const requested = Number(req.get('X-Workspace-Id')) || null;
    const memberships = await q(`SELECT w.id,w.name,w.plan,w.ai_tone,wm.role FROM workspace_members wm
      JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.user_id=$1 ORDER BY (wm.role='owner') DESC,w.id`, [id]);
    const active = requested ? memberships.rows.find(w => w.id === requested) : memberships.rows[0];
    if (!active) return bad(res, 'Workspace access denied', 403);
    req.workspace = active; req.workspaceId = active.id; req.workspaceRole = active.role;
    next();
  } catch { bad(res, 'Unauthorized', 401); }
}

app.post('/api/auth/register', wrap(async (req, res) => {
  if (!rateLimit(authAttempts, `register:${req.ip}`, 10, 60 * 60 * 1000)) return bad(res, 'Too many attempts. Try again later.', 429);
  const { email, password, biz } = req.body || {};
  if (!/^\S+@\S+\.\S+$/.test(email || '')) return bad(res, 'Enter a valid email');
  if ((password || '').length < 8) return bad(res, 'Password must be at least 8 characters');
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await q('INSERT INTO users(email,password_hash,biz) VALUES($1,$2,$3) RETURNING *', [email.trim().toLowerCase(), hash, (biz || 'Your business').slice(0, 80)]);
    const ws = await q("INSERT INTO workspaces(name,owner_user_id,plan) VALUES($1,$2,'free') RETURNING id,name,plan", [rows[0].biz, rows[0].id]);
    await q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [ws.rows[0].id, rows[0].id]);
    res.json({ token: sign(rows[0]), user: pub(rows[0], { ...ws.rows[0], role: 'owner' }) });
  } catch (e) {
    if (e.code === '23505') return bad(res, 'That email is already registered', 409);
    throw e;
  }
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  if (!rateLimit(authAttempts, `login:${req.ip}`, 20, 15 * 60 * 1000)) return bad(res, 'Too many attempts. Try again later.', 429);
  const { email, password } = req.body || {};
  const { rows } = await q('SELECT * FROM users WHERE email=$1', [String(email || '').trim().toLowerCase()]);
  if (!rows[0] || !(await bcrypt.compare(password || '', rows[0].password_hash))) return bad(res, 'Wrong email or password', 401);
  const ws = await q('SELECT w.id,w.name,w.plan,w.ai_tone,wm.role FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.user_id=$1 ORDER BY w.id LIMIT 1', [rows[0].id]);
  res.json({ token: sign(rows[0]), user: pub(rows[0], ws.rows[0]) });
}));

app.post('/api/auth/forgot', wrap(async (req, res) => {
  if (!rateLimit(authAttempts, `forgot:${req.ip}`, 5, 60 * 60 * 1000)) return res.json({ ok: true });
  const email = String(req.body?.email || '').toLowerCase().trim();
  const n = (tries.get(email) || []).filter(t => Date.now() - t < 36e5);
  if (n.length < 5) {
    tries.set(email, [...n, Date.now()]);
    const { rows } = await q('SELECT id FROM users WHERE email=$1', [email]);
    if (rows[0]) {
      const token = crypto.randomBytes(32).toString('hex');
      await q("UPDATE users SET reset_hash=$1, reset_expires=now()+interval '1 hour' WHERE id=$2", [sha(token), rows[0].id]);
      const link = `${APP_URL}/app/?reset=${token}`;
      sendMail(email, 'Reset your LeadRescue password',
        `<p>Click the link below to choose a new password. It expires in 1 hour.</p><p><a href="${link}">Reset password</a></p><p>If you didn't ask for this, ignore this email.</p>`,
        `Reset your password (valid for 1 hour): ${link}\n\nIf you didn't ask for this, ignore this email.`)
        .catch(e => console.warn('Mail failed:', e.message));
    }
  }
  res.json({ ok: true }); // same response whether or not the account exists
}));

app.post('/api/auth/reset', wrap(async (req, res) => {
  if (!rateLimit(authAttempts, `reset:${req.ip}`, 10, 60 * 60 * 1000)) return bad(res, 'Too many attempts. Try again later.', 429);
  const { token, password } = req.body || {};
  if ((password || '').length < 8) return bad(res, 'Password must be at least 8 characters');
  const { rows } = await q('SELECT * FROM users WHERE reset_hash=$1 AND reset_expires>now()', [sha(token || '')]);
  if (!rows[0]) return bad(res, 'This reset link is invalid or has expired');
  await q('UPDATE users SET password_hash=$1, reset_hash=NULL, reset_expires=NULL WHERE id=$2', [await bcrypt.hash(password, 10), rows[0].id]);
  const ws = await q('SELECT w.id,w.name,w.plan,w.ai_tone,wm.role FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.user_id=$1 ORDER BY w.id LIMIT 1', [rows[0].id]);
  res.json({ token: sign(rows[0]), user: pub(rows[0], ws.rows[0]) });
}));

app.get('/api/me', auth, (req, res) => res.json(pub(req.user, req.workspace)));
const SETTINGS_COLS = 'currency,followup_sequence_enabled,ai_tone,autosend_enabled,autosend_min_confidence,autosend_max_value,autosend_daily_cap,autopilot_cold_enabled,booking_url,baseline_response_hours,plan,credits,digest_enabled,digest_hour,fallback_enabled,fallback_minutes';
app.get('/api/settings', auth, wrap(async (req, res) => { const r = await q(`SELECT ${SETTINGS_COLS} FROM workspaces WHERE id=$1`, [req.workspaceId]); res.json(r.rows[0] || { currency: 'USD', followup_sequence_enabled: false }); }));
app.patch('/api/settings', auth, wrap(async (req, res) => {
  const b = req.body || {};
  const bool = k => typeof b[k] === 'boolean' ? b[k] : null;
  const int = (k, lo, hi) => b[k] === undefined || b[k] === null || b[k] === '' ? null : Math.min(hi, Math.max(lo, Math.round(Number(b[k])))) ;
  const touchesAutonomy = ['autosend_enabled', 'autosend_min_confidence', 'autosend_max_value', 'autosend_daily_cap', 'autopilot_cold_enabled', 'fallback_enabled', 'fallback_minutes'].some(k => b[k] !== undefined);
  if (touchesAutonomy && !['owner', 'admin'].includes(req.workspaceRole)) return bad(res, 'Only owners and admins can change auto-send rules.', 403);
  const currency = ['KES', 'USD', 'GBP', 'EUR'].includes(b.currency) ? b.currency : null;
  const tone = typeof b.ai_tone === 'string' ? b.ai_tone.trim().slice(0, 300) : null;
  const booking = typeof b.booking_url === 'string' ? b.booking_url.trim().slice(0, 300) : null;
  if (booking && !/^https?:\/\/\S+$/i.test(booking)) return bad(res, 'Booking link must start with http:// or https://');
  const maxVal = b.autosend_max_value === undefined || b.autosend_max_value === '' ? null : Math.min(1e9, Math.max(0, Number(b.autosend_max_value) || 0));
  const baseline = b.baseline_response_hours === '' ? -1 : (b.baseline_response_hours === undefined ? null : Math.min(8760, Math.max(0, Number(b.baseline_response_hours) || 0)));
  await q(`UPDATE workspaces SET currency=COALESCE($1,currency),followup_sequence_enabled=COALESCE($2,followup_sequence_enabled),ai_tone=COALESCE($3,ai_tone),
    autosend_enabled=COALESCE($4,autosend_enabled),autosend_min_confidence=COALESCE($5,autosend_min_confidence),autosend_max_value=COALESCE($6,autosend_max_value),
    autosend_daily_cap=COALESCE($7,autosend_daily_cap),autopilot_cold_enabled=COALESCE($8,autopilot_cold_enabled),booking_url=COALESCE($9,booking_url),
    baseline_response_hours=CASE WHEN $10::numeric IS NULL THEN baseline_response_hours WHEN $10::numeric<0 THEN NULL ELSE $10::numeric END WHERE id=$11`,
    [currency, bool('followup_sequence_enabled'), tone, bool('autosend_enabled'), int('autosend_min_confidence', 50, 100), maxVal, int('autosend_daily_cap', 0, 500), bool('autopilot_cold_enabled'), booking, baseline, req.workspaceId]);
  await q(`UPDATE workspaces SET digest_enabled=COALESCE($1,digest_enabled),digest_hour=COALESCE($2,digest_hour),fallback_enabled=COALESCE($3,fallback_enabled),fallback_minutes=COALESCE($4,fallback_minutes) WHERE id=$5`,
    [bool('digest_enabled'), int('digest_hour', 0, 23), bool('fallback_enabled'), int('fallback_minutes', 1, 60), req.workspaceId]);
  const r = await q(`SELECT ${SETTINGS_COLS} FROM workspaces WHERE id=$1`, [req.workspaceId]); res.json(r.rows[0]);
}));
app.post('/api/digest/test', auth, wrap(async (req, res) => {
  const ws = await getWorkspace(req.workspaceId);
  try { await sendDigestFor(ws, req.user.email, { force: true }); res.json({ ok: true, sent_to: req.user.email }); } catch (e) { bad(res, e.message, 502); }
}));
app.get('/api/presets', auth, (req, res) => res.json(Object.entries(PRESETS).map(([id, p]) => ({ id, name: p.name, blurb: p.blurb, connect: p.connect }))));
app.post('/api/presets/:id/apply', auth, wrap(async (req, res) => {
  const p = PRESETS[req.params.id]; if (!p) return bad(res, 'Unknown preset', 404);
  if (!['owner', 'admin'].includes(req.workspaceRole)) return bad(res, 'Only owners and admins can apply presets.', 403);
  await q(`UPDATE workspaces SET ${PRESET_COLUMNS.map((c, i) => `${c}=$${i + 1}`).join(',')} WHERE id=$${PRESET_COLUMNS.length + 1}`, [...PRESET_COLUMNS.map(c => p.settings[c]), req.workspaceId]);
  const r = await q(`SELECT ${SETTINGS_COLS} FROM workspaces WHERE id=$1`, [req.workspaceId]); res.json(r.rows[0]);
}));
app.patch('/api/me', auth, wrap(async (req, res) => {
  const biz = String(req.body?.biz || '').trim().slice(0, 80);
  if (!biz) return bad(res, 'Business name required');
  const { rows } = await q('UPDATE users SET biz=$1 WHERE id=$2 RETURNING *', [biz, req.user.id]);
  res.json(pub(rows[0], req.workspace));
}));

// Dev-only helper to test plan limits without billing
if (process.env.NODE_ENV !== 'production') {
  app.post('/api/dev/plan', auth, wrap(async (req, res) => {
    const plan = req.body?.plan;
    if (!PLAN_LIMITS[plan]) return bad(res, 'Unknown plan');
    const { rows } = await q('UPDATE users SET plan=$1 WHERE id=$2 RETURNING *', [plan, req.user.id]);
    await q('UPDATE workspaces SET plan=$1 WHERE id=$2', [plan, req.workspaceId]); req.workspace.plan = plan;
    res.json(pub(rows[0], req.workspace));
  }));
}

// ---- Agency workspaces ----
app.get('/api/workspaces', auth, wrap(async (req, res) => {
  const { rows } = await q(`SELECT w.id,w.name,w.plan,w.ai_tone,wm.role,w.owner_user_id FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id WHERE wm.user_id=$1 ORDER BY w.id`, [req.user.id]);
  res.json(rows.map(w => ({ ...w, is_owner: w.owner_user_id === req.user.id })));
}));
app.post('/api/workspaces', auth, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80); if (!name) return bad(res, 'Workspace name required');
  if (!['business', 'agency'].includes(req.user.plan)) return bad(res, 'Upgrade to Business or Agency to create additional client workspaces.', 402);
  const owned = await q('SELECT COUNT(*)::int AS n FROM workspaces WHERE owner_user_id=$1',[req.user.id]);
  if (Number(owned.rows[0].n) >= 10) return bad(res, 'Agency plan supports up to 10 client workspaces.', 402);
  const { rows } = await q('INSERT INTO workspaces(name,owner_user_id,plan) VALUES($1,$2,$3) RETURNING *', [name, req.user.id, req.user.plan]);
  await q("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [rows[0].id, req.user.id]);
  res.status(201).json({ id: rows[0].id, name: rows[0].name, plan: rows[0].plan, role: 'owner' });
}));
app.patch('/api/workspaces/:id', auth, wrap(async (req, res) => {
  if (Number(req.params.id) !== req.workspaceId || (req.workspaceRole !== 'owner' && req.workspaceRole !== 'admin')) return bad(res, 'Admin access required', 403);
  const name = String(req.body?.name || '').trim().slice(0, 80); if (!name) return bad(res, 'Workspace name required');
  const { rows } = await q('UPDATE workspaces SET name=$1 WHERE id=$2 RETURNING id,name,plan', [name, req.workspaceId]); res.json(rows[0]);
}));
app.get('/api/workspaces/:id/members', auth, wrap(async (req, res) => {
  if (Number(req.params.id) !== req.workspaceId) return bad(res, 'Workspace access denied', 403);
  const { rows } = await q(`SELECT u.id,u.email,wm.role,wm.joined_at FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 ORDER BY wm.joined_at`, [req.workspaceId]); res.json(rows);
}));
app.post('/api/workspaces/:id/invites', auth, wrap(async (req, res) => {
  if (Number(req.params.id) !== req.workspaceId || !['owner', 'admin'].includes(req.workspaceRole)) return bad(res, 'Admin access required', 403);
  const email = String(req.body?.email || '').trim().toLowerCase(); const role = req.body?.role === 'admin' ? 'admin' : 'member';
  if (!/^\S+@\S+\.\S+$/.test(email)) return bad(res, 'Enter a valid email');
  const token = crypto.randomBytes(32).toString('hex');
  await q(`INSERT INTO workspace_invites(workspace_id,email,role,token_hash,expires_at,created_by) VALUES($1,$2,$3,$4,now()+interval '7 days',$5)`, [req.workspaceId, email, role, sha(token), req.user.id]);
  const link = `${APP_URL}/app/?invite=${token}`;
  await sendMail(email, `Invitation to ${req.workspace.name} on LeadRescue AI`, `<p>You have been invited to join ${req.workspace.name} as ${role}.</p><p><a href="${link}">Accept invitation</a></p><p>This invitation expires in 7 days.</p>`, `Join ${req.workspace.name}: ${link}`);
  res.status(201).json({ ok: true, message: 'Invitation sent; link expires in 7 days.' });
}));
app.post('/api/workspaces/accept-invite', auth, wrap(async (req, res) => {
  const token = String(req.body?.token || ''); const { rows } = await q(`SELECT * FROM workspace_invites WHERE token_hash=$1 AND email=$2 AND accepted_at IS NULL AND expires_at>now()`, [sha(token), req.user.email]);
  if (!rows[0]) return bad(res, 'Invitation is invalid, expired, or belongs to another email.');
  await q('INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [rows[0].workspace_id, req.user.id, rows[0].role]);
  await q('UPDATE workspace_invites SET accepted_at=now() WHERE id=$1', [rows[0].id]); res.json({ ok: true, workspace_id: rows[0].workspace_id });
}));
app.delete('/api/workspaces/:id/members/:userId', auth, wrap(async (req, res) => {
  if (req.workspaceRole !== 'owner' || Number(req.params.id) !== req.workspaceId) return bad(res, 'Only the workspace owner can remove members.', 403);
  const uid = Number(req.params.userId); if (uid === req.user.id) return bad(res, 'Transfer ownership before leaving your own workspace.');
  await q('DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [req.workspaceId, uid]); res.json({ ok: true });
}));

// ---- Real outbound messaging ----
const sendErr = (res, e) => bad(res, e.message, e.status || 502);
app.post('/api/leads/:id/send', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]); const lead = rows[0];
  if (!lead) return bad(res, 'Lead not found', 404);
  const channel = req.body?.channel === 'whatsapp' ? 'whatsapp' : 'email'; const body = String(req.body?.text || '').trim().slice(0, 10000);
  if (!body) return bad(res, 'Message body required');
  const recipient = String(req.body?.to || lead.contact || '').trim();
  let subject = null;
  if (channel === 'email') {
    if (!EMAIL_RE.test(recipient)) return bad(res, 'Lead must have a valid email address.');
    subject = String(req.body?.subject || `Following up — ${req.user.biz}`).slice(0, 180);
  }
  try {
    const inbound = await q("SELECT 1 FROM lead_messages WHERE lead_id=$1 AND direction='in' AND channel='whatsapp' AND created_at>now()-interval '23 hours' LIMIT 1", [lead.id]);
    const result = await sendAndLog({ workspaceId: req.workspaceId, lead, channel, recipient, subject, body, userId: req.user.id, inWindow: channel === 'whatsapp' && inbound.rowCount > 0 });
    let sequenceQueued = 0; try { sequenceQueued = await queueFollowupSequence({ workspaceId: req.workspaceId, lead, userId: req.user.id, channel, recipient }); } catch (e) { console.warn('Follow-up sequence could not be queued:', e.message); }
    res.json({ ok: true, provider: result.provider, message_id: result.id || null, sequence_queued: sequenceQueued || 0 });
  } catch (e) { return sendErr(res, e); }
}));

app.get('/api/outreach', auth, wrap(async (req, res) => {
  const { rows } = await q(`SELECT d.*,l.name AS lead_name,l.value AS lead_value,l.status AS lead_status,l.opted_out,l.replied_at,l.source AS lead_source
    FROM outreach_drafts d JOIN leads l ON l.id=d.lead_id WHERE d.workspace_id=$1 AND d.status IN ('draft','failed','scheduled','processing')
    ORDER BY CASE d.status WHEN 'draft' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,(d.trigger IN ('missed_call','web_form','whatsapp_inbound','email_inbound','meta_lead_ad')) DESC,d.created_at DESC LIMIT 300`, [req.workspaceId]);
  res.json(rows);
}));
app.patch('/api/outreach/:id', auth, wrap(async (req,res) => {
  const body = String(req.body?.body || '').trim().slice(0,10000);
  const subject = String(req.body?.subject || '').trim().slice(0,180) || null;
  if (!body) return bad(res,'Message body is required.');
  const updated = await q(`UPDATE outreach_drafts SET body=$1,subject=$2,updated_at=now()
    WHERE id=$3 AND workspace_id=$4 AND status IN ('draft','failed') RETURNING id`,[body,subject,req.params.id,req.workspaceId]);
  if (!updated.rowCount) return bad(res,'Draft cannot be edited in its current state.',409);
  res.json({ok:true});
}));
app.post('/api/outreach/:id/send', auth, wrap(async (req, res) => {
  try { res.json(await deliverDraft(req.params.id, { workspaceId: req.workspaceId, userId: req.user.id })); } catch (e) { return sendErr(res, e); }
}));
app.post('/api/outreach/:id/dismiss', auth, wrap(async (req, res) => {
  const r = await q("UPDATE outreach_drafts SET status='cancelled',error='Dismissed',updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status IN ('draft','failed') RETURNING id", [req.params.id, req.workspaceId]);
  if (!r.rowCount) return bad(res, 'Draft is not available to dismiss.', 409); res.json({ ok: true });
}));
// One tap to approve everything that is safe: only drafts with no hard blockers and confidence >= the workspace threshold.
app.post('/api/outreach/approve-safe', auth, wrap(async (req, res) => {
  const w = (await q('SELECT autosend_min_confidence FROM workspaces WHERE id=$1', [req.workspaceId])).rows[0];
  const { rows } = await q(`SELECT id FROM outreach_drafts WHERE workspace_id=$1 AND status='draft' AND confidence>=$2 AND jsonb_array_length(blockers)=0 ORDER BY created_at LIMIT 20`, [req.workspaceId, w.autosend_min_confidence]);
  const out = { sent: 0, failed: 0, errors: [] };
  for (const d of rows) { try { await deliverDraft(d.id, { workspaceId: req.workspaceId, userId: req.user.id }); out.sent++; } catch (e) { out.failed++; if (out.errors.length < 3) out.errors.push(e.message); if (e.code === 'NO_CREDITS') break; } }
  res.json({ eligible: rows.length, ...out });
}));
app.post('/api/outreach/:id/schedule', auth, wrap(async (req, res) => {
  const date = new Date(req.body?.scheduled_at);
  if (Number.isNaN(date.getTime()) || date.getTime() < Date.now()+60000) return bad(res,'Choose a future send time at least one minute from now.');
  const result = await q(`UPDATE outreach_drafts d SET status='scheduled',updated_at=now()
    FROM leads l WHERE d.id=$1 AND d.workspace_id=$2 AND d.status='draft' AND l.id=d.lead_id
    AND l.workspace_id=d.workspace_id AND l.opted_out=false AND l.replied_at IS NULL AND l.status NOT IN ('won','lost') RETURNING d.*`, [req.params.id,req.workspaceId]);
  const draft = result.rows[0]; if (!draft) return bad(res,'Draft is not available or lead is no longer eligible.',409);
  const job = await q(`INSERT INTO scheduled_messages(workspace_id,lead_id,user_id,channel,recipient,subject,body,scheduled_at,draft_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,scheduled_at,status`, [draft.workspace_id,draft.lead_id,draft.user_id,draft.channel,draft.recipient,draft.subject,draft.body,date.toISOString(),draft.id]);
  await q('UPDATE leads SET next_followup=$1 WHERE id=$2 AND workspace_id=$3',[date.toISOString().slice(0,10),draft.lead_id,draft.workspace_id]);
  res.status(201).json(job.rows[0]);
}));
app.post('/api/leads/:id/replied', auth, wrap(async (req,res) => {
  if (!(await markLeadReplied(req.workspaceId, req.params.id))) return bad(res,'Lead not found',404);
  res.json({ok:true});
}));
app.post('/api/leads/:id/opt-out', auth, wrap(async (req,res) => {
  const updated = await q('UPDATE leads SET opted_out=true,next_followup=NULL WHERE id=$1 AND workspace_id=$2 RETURNING id',[req.params.id,req.workspaceId]);
  if (!updated.rowCount) return bad(res,'Lead not found',404);
  await q("UPDATE scheduled_messages SET status='cancelled',error='Cancelled because the lead opted out' WHERE lead_id=$1 AND workspace_id=$2 AND status='pending'",[req.params.id,req.workspaceId]);
  await q("UPDATE outreach_drafts SET status='cancelled',error='Cancelled because the lead opted out',updated_at=now() WHERE lead_id=$1 AND workspace_id=$2 AND status IN ('draft','scheduled')",[req.params.id,req.workspaceId]);
  res.json({ok:true});
}));

app.get('/api/reports/pipeline.csv', auth, wrap(async (req,res)=>{
  const {rows}=await q(`SELECT name,contact,value,status,last_contact,next_followup,notes FROM leads WHERE workspace_id=$1 ORDER BY created_at DESC`,[req.workspaceId]);
  const esc=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  const csv=[`Workspace,${esc(req.workspace.name)}`,['Lead','Contact','Value','Status','Last contact','Next follow-up','Notes'].map(esc).join(','),...rows.map(r=>[r.name,r.contact,r.value,r.status,r.last_contact,r.next_followup,r.notes].map(esc).join(','))].join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="${String(req.workspace.name||'workspace').replace(/[^a-z0-9_-]/gi,'-')}-pipeline-report.csv"`);res.send(csv);
}));

app.get('/api/messages', auth, wrap(async (req, res) => { const { rows } = await q('SELECT id,lead_id,channel,recipient,subject,status,error,created_at FROM message_logs WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100', [req.workspaceId]); res.json(rows); }));
app.post('/api/leads/:id/schedule', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]); const lead = rows[0]; if (!lead) return bad(res, 'Lead not found', 404);
  const channel = req.body?.channel === 'whatsapp' ? 'whatsapp' : 'email'; const body = String(req.body?.text || '').trim().slice(0, 10000);
  const date = new Date(req.body?.scheduled_at); if (!body) return bad(res, 'Message body required'); if (Number.isNaN(date.getTime()) || date.getTime() < Date.now() + 60000) return bad(res, 'Choose a future send time at least one minute from now.');
  const recipient = String(req.body?.to || lead.contact || '').trim();
  if (channel === 'email' && !/^\S+@\S+\.\S+$/.test(recipient)) return bad(res, 'Lead must have a valid email address.');
  if (channel === 'whatsapp' && recipient.replace(/\D/g, '').length < 8) return bad(res, 'Lead must have a valid international phone number.');
  const subject = channel === 'email' ? String(req.body?.subject || `Following up — ${lead.name}`).slice(0, 180) : null;
  const { rows: created } = await q(`INSERT INTO scheduled_messages(workspace_id,lead_id,user_id,channel,recipient,subject,body,scheduled_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,scheduled_at,status`, [req.workspaceId, lead.id, req.user.id, channel, recipient, subject, body, date.toISOString()]);
  await q('UPDATE leads SET next_followup=$1 WHERE id=$2 AND workspace_id=$3', [date.toISOString().slice(0, 10), lead.id, req.workspaceId]); res.status(201).json(created[0]);
}));
app.get('/api/scheduled', auth, wrap(async (req, res) => { const { rows } = await q(`SELECT sm.id,sm.lead_id,l.name,sm.channel,sm.recipient,sm.subject,sm.scheduled_at,sm.status,sm.error FROM scheduled_messages sm JOIN leads l ON l.id=sm.lead_id WHERE sm.workspace_id=$1 ORDER BY sm.scheduled_at DESC LIMIT 100`, [req.workspaceId]); res.json(rows); }));
app.delete('/api/scheduled/:id', auth, wrap(async (req, res) => { const { rows } = await q("UPDATE scheduled_messages SET status='cancelled' WHERE id=$1 AND workspace_id=$2 AND status='pending' RETURNING draft_id", [req.params.id, req.workspaceId]); if (!rows.length) return bad(res, 'Pending scheduled message not found', 404); if (rows[0].draft_id) await q("UPDATE outreach_drafts SET status='draft',error=NULL,updated_at=now() WHERE id=$1 AND workspace_id=$2",[rows[0].draft_id,req.workspaceId]); res.json({ ok: true }); }));

// ---- Paddle hosted subscription checkout ----
app.post('/api/billing/checkout', auth, wrap(async (req, res) => {
  const plan = String(req.body?.plan || req.body?.pack || '');
  const prices = {
    starter: process.env.PADDLE_PRICE_STARTER,
    growth: process.env.PADDLE_PRICE_GROWTH,
    pro: process.env.PADDLE_PRICE_PRO,
    business: process.env.PADDLE_PRICE_BUSINESS,
    agency: process.env.PADDLE_PRICE_AGENCY,
    ...Object.fromEntries(Object.entries(CREDIT_PACKS).map(([k, v]) => [k, process.env[v.env]])),
  };
  const isPack = !!CREDIT_PACKS[plan];
  if (!prices[plan]) return bad(res, `Paddle ${isPack ? 'price' : 'recurring price'} for ${plan} is not configured.`, 503);
  const key = process.env.PADDLE_API_KEY;
  if (!key) return bad(res, 'Paddle is not configured. Add PADDLE_API_KEY.', 503);
  const base = process.env.PADDLE_ENV === 'sandbox' ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';

  const call = async (apiPath, body) => {
    const r = await fetch(`${base}${apiPath}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error?.detail || d.errors?.[0]?.detail || `Paddle API ${r.status}`);
    return d.data;
  };

  let customerId = req.user.paddle_customer_id;
  if (!customerId) {
    const customer = await call('/customers', {
      email: req.user.email,
      custom_data: { leadrescue_user_id: String(req.user.id) },
    });
    customerId = customer.id;
    await withDbRetry(() => q('UPDATE users SET paddle_customer_id=$1 WHERE id=$2', [customerId, req.user.id]));
  }

  const transaction = await call('/transactions', {
    items: [{ price_id: prices[plan], quantity: 1 }],
    customer_id: customerId,
    custom_data: { user_id: String(req.user.id), workspace_id: String(req.workspaceId), plan, ...(isPack ? { kind: 'credits' } : {}) },
    checkout: { url: `${APP_URL}/app/?billing=return` },
  });

  if (!transaction?.checkout?.url) {
    return bad(res, 'Paddle did not return a checkout URL. Check the product price and account approval.', 502);
  }
  res.json({ url: transaction.checkout.url, transaction_id: transaction.id });
}));

// ---- Pay-as-you-recover: no subscription, 1 credit per message sent ----
app.get('/api/credits', auth, wrap(async (req, res) => {
  const w = (await q('SELECT plan,credits FROM workspaces WHERE id=$1', [req.workspaceId])).rows[0];
  res.json({ plan: w.plan, credits: w.credits, welcome_credits: WELCOME_CREDITS, packs: Object.entries(CREDIT_PACKS).map(([id, p]) => ({ id, credits: p.credits, usd: p.usd, per_message_usd: Math.round((p.usd / p.credits) * 100) / 100, available: !!process.env[p.env] })) });
}));
app.post('/api/billing/payg/activate', auth, wrap(async (req, res) => {
  if (!['owner', 'admin'].includes(req.workspaceRole)) return bad(res, 'Admin access required', 403);
  const w = (await q('SELECT plan,credits FROM workspaces WHERE id=$1', [req.workspaceId])).rows[0];
  if (w.plan !== 'free' && w.plan !== 'payg') return bad(res, `This workspace is already on the ${w.plan} plan.`, 409);
  const g = await q("INSERT INTO credit_ledger(workspace_id,delta,reason,ref) VALUES($1,$2,'welcome',$3) ON CONFLICT(ref) DO NOTHING RETURNING id", [req.workspaceId, WELCOME_CREDITS, `welcome:${req.workspaceId}`]);
  const r = await q("UPDATE workspaces SET plan='payg',credits=credits+$2 WHERE id=$1 RETURNING plan,credits", [req.workspaceId, g.rowCount ? WELCOME_CREDITS : 0]);
  await q("UPDATE users SET plan='payg' WHERE id=$1 AND plan='free'", [req.user.id]);
  res.json({ ...r.rows[0], granted: g.rowCount ? WELCOME_CREDITS : 0 });
}));


// Website review helpers. Only fetch public HTTPS websites; reject private/local destinations
// and re-check every redirect to reduce SSRF risk.
const isPrivateAddress = address => {
  if (net.isIPv4(address)) {
    const [a,b] = address.split('.').map(Number);
    return a===0 || a===10 || a===127 || a>=224 || (a===169&&b===254) || (a===172&&b>=16&&b<=31) || (a===192&&b===168) || (a===100&&b>=64&&b<=127) || (a===198&&(b===18||b===19));
  }
  if (net.isIPv6(address)) {
    const x=address.toLowerCase();
    return x==='::1' || x==='::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb') || x.startsWith('::ffff:127.') || x.startsWith('::ffff:10.') || x.startsWith('::ffff:192.168.');
  }
  return true;
};
async function validatePublicHttps(raw) {
  let u; try { u=new URL(raw); } catch { throw new Error('Enter a valid website URL.'); }
  if (u.protocol!=='https:' || !u.hostname || u.username || u.password || net.isIP(u.hostname)) throw new Error('Website analysis only supports public HTTPS domain names.');
  if (['localhost','localhost.localdomain'].includes(u.hostname.toLowerCase()) || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) throw new Error('Local websites cannot be analyzed.');
  const addresses=await dns.lookup(u.hostname,{all:true,verbatim:true});
  if (!addresses.length || addresses.some(x=>isPrivateAddress(x.address))) throw new Error('This website does not resolve to a publicly reachable address.');
  return u;
}
async function fetchPublicHtml(raw) {
  let current=raw;
  for(let hop=0;hop<4;hop++) {
    const u=await validatePublicHttps(current);
    const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),9000);
    let response;
    try { response=await fetch(u,{redirect:'manual',signal:controller.signal,headers:{'User-Agent':'LeadRescueSiteReview/1.0 (+https://leadrescue.nexusthecore.com)','Accept':'text/html,application/xhtml+xml'}}); }
    finally { clearTimeout(timer); }
    if([301,302,303,307,308].includes(response.status)) {
      const location=response.headers.get('location'); if(!location) throw new Error('Website redirected without a destination.');
      current=new URL(location,u).toString(); continue;
    }
    if(!response.ok) throw new Error(`Website returned HTTP ${response.status}.`);
    const type=response.headers.get('content-type')||'';
    if(!type.includes('text/html') && !type.includes('application/xhtml+xml')) throw new Error('The website did not return an HTML page.');
    const reader=response.body?.getReader(); if(!reader) throw new Error('Website response was empty.');
    const chunks=[]; let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024){await reader.cancel();throw new Error('Website page is larger than the 1 MB review limit.');}chunks.push(value);}
    return {url:u.toString(),html:new TextDecoder().decode(Buffer.concat(chunks))};
  }
  throw new Error('Website has too many redirects.');
}
const htmlText = html => html.replace(/<script\b[\s\S]*?<\/script>/gi,' ').replace(/<style\b[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
function reviewWebsite(html,url) {
  const text=htmlText(html).toLowerCase();
  const title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||'').replace(/<[^>]+>/g,'').trim().slice(0,180);
  const description=(html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1]||html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1]||'').slice(0,300);
  const checks=[
    ['contact_path','Contact page or contact form',/(contact us|contact form|contact page|send us a message|get in touch)/i.test(text)],
    ['phone_visible','Phone number visible',/(\+?\d[\d\s().-]{7,}\d)/.test(text)],
    ['email_visible','Email address visible',/mailto:|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(html)],
    ['whatsapp','WhatsApp contact link',/wa\.me\/|whatsapp\.com\/|api\.whatsapp/i.test(html)],
    ['lead_cta','Enquiry / quote / booking call-to-action',/(request a quote|get a quote|book now|book an appointment|free consultation|request information|send enquiry|submit inquiry|enquire now)/i.test(text)],
    ['form','HTML form present',/<form\b/i.test(html)],
    ['chat_widget','Chat or messaging widget reference',/(tawk\.to|intercom|crisp\.chat|livechat|tidio|hubspot.*chat)/i.test(html)],
    ['followup_signal','No public evidence of automated follow-up',false],
  ];
  const present=checks.filter(x=>x[2]).length;
  const gaps=checks.filter(x=>!x[2]).map(x=>x[1]);
  const fit=Math.min(95,Math.max(20,35+(checks.filter(x=>!x[2]&&x[0]!=='followup_signal').length*7)+( /(real estate|property|clinic|dental|hotel|automotive|car dealer|insurance|education|travel|furniture)/i.test(text+' '+url)?10:0)));
  return {url,title,description,reviewed_at:new Date().toISOString(),checks:checks.map(([key,label,found])=>({key,label,found})),observations:[`Detected ${present} of ${checks.length-1} visible website signals.`,`This is a public-page review only; it cannot establish whether enquiries are missed or whether follow-ups are automated.`],potential_gaps:gaps.filter(x=>x!=='No public evidence of automated follow-up'),fit_score:fit,disclaimer:'Automated heuristic review of one public page. Confirm every observation manually before using it in a sales conversation.'};
}

// ---- Our own customer-acquisition pipeline (separate from customers' imported leads) ----
const prospectStages = new Set(['researching','qualified','contacted','replied','meeting','proposal','won','lost']);
const prospectClean = b => ({
  company: String(b.company || '').trim().slice(0,160),
  website: String(b.website || '').trim().slice(0,300),
  contact_name: String(b.contact_name || '').trim().slice(0,120),
  email: String(b.email || '').trim().toLowerCase().slice(0,180),
  phone: String(b.phone || '').trim().slice(0,60),
  niche: String(b.niche || '').trim().slice(0,100),
  estimated_value: Math.min(10000000,Math.max(0,Number(b.estimated_value)||249)),
  stage: prospectStages.has(b.stage) ? b.stage : 'researching',
  source: String(b.source || 'manual').trim().slice(0,80),
  notes: String(b.notes || '').trim().slice(0,4000),
  next_followup: /^\d{4}-\d{2}-\d{2}$/.test(b.next_followup || '') ? b.next_followup : null
});
// Search publicly listed businesses through Google Places. Results are suggestions only;
// the workspace owner reviews and imports selected businesses before outreach.
app.post('/api/sales-prospects/discover', auth, wrap(async (req,res) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return bad(res, 'Business discovery is not configured yet. Add GOOGLE_MAPS_API_KEY to the backend environment.', 501);
  const query = String(req.body?.query || '').trim().slice(0,180);
  const location = String(req.body?.location || '').trim().slice(0,120);
  const limit = Math.min(20, Math.max(1, Number(req.body?.limit) || 10));
  if (query.length < 3) return bad(res, 'Enter an industry or business type to search.');
  const textQuery = [query, location].filter(Boolean).join(' in ');
  const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.primaryType,places.googleMapsUri' },
    body: JSON.stringify({ textQuery, pageSize: limit })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload.error?.message || 'Business search provider returned an error.';
    return bad(res, message.slice(0,300), response.status === 429 ? 429 : 502);
  }
  const places = Array.isArray(payload.places) ? payload.places : [];
  res.json({ query: textQuery, count: places.length, results: places.map(place => ({
    provider_id: place.id || '', company: place.displayName?.text || '',
    website: place.websiteUri || '', phone: place.nationalPhoneNumber || '',
    niche: String(place.primaryType || query).replace(/_/g,' '),
    address: place.formattedAddress || '', maps_url: place.googleMapsUri || '',
    source: 'google_places', estimated_value: 249,
    notes: [place.formattedAddress, place.googleMapsUri ? `Google Maps: ${place.googleMapsUri}` : ''].filter(Boolean).join('\n')
  })).filter(p => p.company) });
}));

app.post('/api/sales-prospects/import', auth, wrap(async (req,res) => {
  const input=Array.isArray(req.body?.prospects)?req.body.prospects:[];
  if(!input.length) return bad(res,'Upload a CSV containing at least one business prospect.');
  if(input.length>500) return bad(res,'Import up to 500 prospects at a time.');
  let imported=0,duplicates=0,invalid=0;
  for(const raw of input){
    const p=prospectClean(raw||{});
    if(!p.company || (p.email && !EMAIL_RE.test(p.email))){invalid++;continue;}
    const websiteKey=p.website.toLowerCase().replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/$/,'');
    const existing=await q(`SELECT id FROM sales_prospects WHERE workspace_id=$1 AND (
      ($2<>'' AND lower(email)=$2) OR ($3<>'' AND regexp_replace(regexp_replace(lower(website),'^https?://(www\\.)?','',''),'/+$','','')=$3) OR ($2='' AND $3='' AND lower(trim(company))=lower(trim($4)))
    ) LIMIT 1`,[req.workspaceId,p.email,websiteKey,p.company]);
    if(existing.rowCount){duplicates++;continue;}
    const inserted=await q(`INSERT INTO sales_prospects(workspace_id,company,website,contact_name,email,phone,niche,estimated_value,stage,source,notes,next_followup)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,stage,created_at`,
      [req.workspaceId,p.company,p.website,p.contact_name,p.email,p.phone,p.niche,p.estimated_value,p.stage,p.source||'csv_import',p.notes,p.next_followup]);
    if(inserted.rows[0].stage==='won') await q('UPDATE sales_prospects SET won_at=created_at WHERE id=$1 AND workspace_id=$2',[inserted.rows[0].id,req.workspaceId]);
    imported++;
  }
  res.status(201).json({ok:true,received:input.length,imported,duplicates,invalid});
}));

app.post('/api/sales-prospects/:id/analyze', auth, wrap(async (req,res) => {
  const found=await q('SELECT id,website,company FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  const p=found.rows[0]; if(!p) return bad(res,'Prospect not found.',404);
  if(!p.website) return bad(res,'Add a public HTTPS website before running the review.');
  let page,analysis;
  try { page=await fetchPublicHtml(p.website); analysis=reviewWebsite(page.html,page.url); }
  catch(e){ return bad(res,`Website review failed: ${String(e.message||'Unable to fetch website').slice(0,220)}`,422); }
  const {rows}=await q(`UPDATE sales_prospects SET website=$1,website_analysis=$2::jsonb,analyzed_at=now(),fit_score=$3,updated_at=now()
    WHERE id=$4 AND workspace_id=$5 RETURNING id,company,website,website_analysis,analyzed_at,fit_score`,[page.url,JSON.stringify(analysis),analysis.fit_score,p.id,req.workspaceId]);
  res.json(rows[0]);
}));
app.post('/api/sales-prospects/:id/proposal', auth, wrap(async (req,res) => {
  const {rows}=await q('SELECT * FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  const p=rows[0]; if(!p) return bad(res,'Prospect not found.',404);
  const a=p.website_analysis||{}; const gaps=Array.isArray(a.potential_gaps)?a.potential_gaps:[];
  const biz=String(req.body?.business_name||req.user.biz||'LeadRescue').trim().slice(0,100);
  const issue=gaps.length?gaps.slice(0,3).join(', ').toLowerCase():'opportunities to improve enquiry handling';
  const subject=`A practical enquiry follow-up idea for ${p.company}`;
  const body=`Hi ${p.contact_name? p.contact_name.split(/\s+/)[0] : `${p.company} team`},\n\nI took a brief look at your public website and noted a few areas worth checking around ${issue}. This is only an automated review of the public page, so I would want to confirm the details with your team before making any assumptions.\n\n${biz} helps businesses organize incoming enquiries and follow up consistently across email and WhatsApp, so fewer interested prospects are left waiting.\n\nA sensible next step would be a short 15-minute walkthrough using a sample enquiry journey. We can map where enquiries arrive, who follows up, and what should happen when a prospect does not respond.\n\nWould you be open to a brief conversation?\n\nBest,\n${biz}`;
  res.json({company:p.company,subject,body,website_review:a.reviewed_at?{fit_score:a.fit_score,potential_gaps:gaps,disclaimer:a.disclaimer}:null,disclaimer:'This is an editable proposal draft, not a verified audit or proof of missed leads. Validate observations and personalize before sending.'});
}));

app.get('/api/sales-revenue-dashboard', auth, wrap(async (req,res) => {
  const summary = await q(`SELECT
    COUNT(*)::int AS total_prospects,
    COUNT(*) FILTER (WHERE stage NOT IN ('won','lost'))::int AS active_prospects,
    COALESCE(SUM(estimated_value) FILTER (WHERE stage NOT IN ('won','lost')),0)::numeric AS pipeline_value,
    COUNT(*) FILTER (WHERE stage='won')::int AS won_count,
    COALESCE(SUM(estimated_value) FILTER (WHERE stage='won'),0)::numeric AS won_value,
    COALESCE(SUM(estimated_value) FILTER (WHERE stage='won' AND won_at >= date_trunc('month',now())),0)::numeric AS won_this_month,
    COUNT(*) FILTER (WHERE stage IN ('contacted','replied','meeting','proposal','won','lost'))::int AS contacted_count,
    COUNT(*) FILTER (WHERE stage IN ('replied','meeting','proposal','won'))::int AS engaged_count,
    COUNT(*) FILTER (WHERE stage IN ('meeting','proposal','won'))::int AS meeting_or_later_count,
    COUNT(*) FILTER (WHERE stage='proposal')::int AS proposal_count,
    COUNT(*) FILTER (WHERE stage='meeting')::int AS meeting_count,
    COUNT(*) FILTER (WHERE stage='replied')::int AS replied_count,
    COUNT(*) FILTER (WHERE next_followup < CURRENT_DATE AND stage NOT IN ('won','lost'))::int AS overdue_followups
    FROM sales_prospects WHERE workspace_id=$1`,[req.workspaceId]);
  const stages = await q(`SELECT stage,COUNT(*)::int AS count,COALESCE(SUM(estimated_value),0)::numeric AS value
    FROM sales_prospects WHERE workspace_id=$1 GROUP BY stage`,[req.workspaceId]);
  const monthly = await q(`WITH months AS (SELECT generate_series(date_trunc('month',now())-interval '5 months',date_trunc('month',now()),interval '1 month') AS month)
    SELECT to_char(months.month,'YYYY-MM') AS month_key,to_char(months.month,'Mon YYYY') AS label,
      COALESCE(SUM(p.estimated_value),0)::numeric AS revenue,COUNT(p.id)::int AS deals
    FROM months LEFT JOIN sales_prospects p ON p.workspace_id=$1 AND p.stage='won' AND p.won_at>=months.month AND p.won_at<months.month+interval '1 month'
    GROUP BY months.month ORDER BY months.month`,[req.workspaceId]);
  const queue = await q(`SELECT o.id,o.prospect_id,o.channel,o.step_no,o.scheduled_at,o.subject,p.company,p.email,p.outreach_opted_out_at
    FROM sales_outreach_queue o JOIN sales_prospects p ON p.id=o.prospect_id
    WHERE o.workspace_id=$1 AND o.status='scheduled'
    ORDER BY o.scheduled_at ASC LIMIT 12`,[req.workspaceId]);
  res.json({summary:summary.rows[0],stages:stages.rows,monthly:monthly.rows,upcoming:queue.rows});
}));

app.get('/api/sales-prospects', auth, wrap(async (req,res) => {
  const { rows } = await q(`SELECT p.*,
    (SELECT COUNT(*)::int FROM sales_prospect_activities a WHERE a.prospect_id=p.id) AS activity_count
    FROM sales_prospects p WHERE p.workspace_id=$1
    ORDER BY CASE WHEN p.next_followup IS NOT NULL AND p.next_followup<=CURRENT_DATE AND p.stage NOT IN ('won','lost') THEN 0 ELSE 1 END,
    p.updated_at DESC LIMIT 500`,[req.workspaceId]);
  res.json(rows);
}));
app.post('/api/sales-prospects', auth, wrap(async (req,res) => {
  const p=prospectClean(req.body||{});
  if(!p.company) return bad(res,'Company name is required.');
  if(p.email && !EMAIL_RE.test(p.email)) return bad(res,'Enter a valid email address.');
  const {rows}=await q(`INSERT INTO sales_prospects(workspace_id,company,website,contact_name,email,phone,niche,estimated_value,stage,source,notes,next_followup)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [req.workspaceId,p.company,p.website,p.contact_name,p.email,p.phone,p.niche,p.estimated_value,p.stage,p.source,p.notes,p.next_followup]);
  if(p.stage==='won') await q('UPDATE sales_prospects SET won_at=created_at WHERE id=$1 AND workspace_id=$2',[rows[0].id,req.workspaceId]);
  res.status(201).json(rows[0]);
}));
app.patch('/api/sales-prospects/:id', auth, wrap(async (req,res) => {
  const p=prospectClean(req.body||{});
  if(!p.company) return bad(res,'Company name is required.');
  if(p.email && !EMAIL_RE.test(p.email)) return bad(res,'Enter a valid email address.');
  const {rows}=await q(`UPDATE sales_prospects SET company=$1,website=$2,contact_name=$3,email=$4,phone=$5,niche=$6,
    estimated_value=$7,stage=$8,won_at=CASE WHEN $8='won' AND stage<>'won' THEN now() WHEN $8<>'won' THEN NULL ELSE won_at END,
    source=$9,notes=$10,next_followup=$11,updated_at=now()
    WHERE id=$12 AND workspace_id=$13 RETURNING *`,
    [p.company,p.website,p.contact_name,p.email,p.phone,p.niche,p.estimated_value,p.stage,p.source,p.notes,p.next_followup,req.params.id,req.workspaceId]);
  if(!rows[0]) return bad(res,'Prospect not found.',404);
  res.json(rows[0]);
}));
app.delete('/api/sales-prospects/:id', auth, wrap(async (req,res) => {
  const r=await q('DELETE FROM sales_prospects WHERE id=$1 AND workspace_id=$2 RETURNING id',[req.params.id,req.workspaceId]);
  if(!r.rowCount) return bad(res,'Prospect not found.',404);
  res.json({ok:true});
}));
app.get('/api/sales-prospects/:id/activities', auth, wrap(async (req,res) => {
  const {rows}=await q(`SELECT a.* FROM sales_prospect_activities a JOIN sales_prospects p ON p.id=a.prospect_id
    WHERE a.prospect_id=$1 AND a.workspace_id=$2 ORDER BY a.created_at DESC LIMIT 100`,[req.params.id,req.workspaceId]);
  res.json(rows);
}));
app.post('/api/sales-prospects/:id/activities', auth, wrap(async (req,res) => {
  const kind=['note','email','linkedin','call','meeting','stage_change','reply','proposal'].includes(req.body?.kind)?req.body.kind:'note';
  const body=String(req.body?.body||'').trim().slice(0,5000);
  if(!body) return bad(res,'Activity details are required.');
  const p=await q('SELECT id FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  if(!p.rowCount) return bad(res,'Prospect not found.',404);
  const {rows}=await q(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body)
    VALUES($1,$2,$3,$4) RETURNING *`,[req.workspaceId,req.params.id,kind,body]);
  if(['email','linkedin','call','meeting','reply','proposal'].includes(kind)) await q(`UPDATE sales_prospects SET last_contact_at=now(),updated_at=now(),
    stage=CASE WHEN $3='reply' THEN 'replied' WHEN $3='meeting' THEN 'meeting' WHEN $3='proposal' THEN 'proposal' WHEN stage='researching' THEN 'contacted' ELSE stage END WHERE id=$1 AND workspace_id=$2`,[req.params.id,req.workspaceId,kind]);
  res.status(201).json(rows[0]);
}));
// Human-approved outreach sequence and follow-up scheduler. This queue never sends messages.
app.post('/api/sales-prospects/:id/outreach-sequence', auth, wrap(async (req,res) => {
  const {rows}=await q('SELECT * FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  const p=rows[0]; if(!p) return bad(res,'Prospect not found.',404);
  if(p.outreach_opted_out_at) return bad(res,'This prospect has opted out. Outreach is blocked.',409);
  const first=p.contact_name ? p.contact_name.trim().split(/\s+/)[0] : `${p.company} team`;
  const biz=String(req.body?.business_name||req.user.biz||'LeadRescue').trim().slice(0,100);
  const gaps=Array.isArray(p.website_analysis?.potential_gaps)?p.website_analysis.potential_gaps.slice(0,2):[];
  const issue=gaps.length?`I noticed a couple of public website details worth checking: ${gaps.join(' and ').toLowerCase()}.`:'I wanted to ask how your team currently handles new enquiries and follow-ups.';
  const steps=[
    {step:1,channel:'email',delay_days:0,subject:`A practical enquiry follow-up idea for ${p.company}`,body:`Hi ${first},\n\n${issue}\n\n${biz} helps businesses organize incoming enquiries and follow up consistently across email and WhatsApp. I would be interested in learning how your team currently handles new enquiries and whether a simple workflow could save time.\n\nWould a brief 15-minute conversation be useful?\n\nBest,\n${biz}`},
    {step:2,channel:'email',delay_days:3,subject:`Re: enquiry follow-up at ${p.company}`,body:`Hi ${first},\n\nJust following up on my note. If enquiries arrive through several channels, it can be difficult to ensure every interested person receives a timely response.\n\nI can show you a short example of a shared follow-up workflow. Would next week suit?\n\nBest,\n${biz}`},
    {step:3,channel:'linkedin',delay_days:7,subject:'LinkedIn connection note',body:`Hi ${first}, I work with businesses on practical enquiry follow-up automation. I would be glad to connect and learn how ${p.company} handles incoming enquiries. — ${biz}`}
  ];
  res.json({prospect_id:p.id,company:p.company,steps,disclaimer:'Drafts only. Verify claims and recipient details, establish a lawful basis before contacting, and respect opt-outs. No message is sent by LeadRescue.'});
}));
app.post('/api/sales-prospects/:id/outreach-schedule', auth, wrap(async (req,res) => {
  const {rows}=await q('SELECT id,outreach_opted_out_at,outreach_permission_basis FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  if(!rows[0]) return bad(res,'Prospect not found.',404);
  if(rows[0].outreach_opted_out_at) return bad(res,'This prospect has opted out. Outreach is blocked.',409);
  if(!String(rows[0].outreach_permission_basis||'').trim()) return bad(res,'Record the documented permission or lawful-basis notes before scheduling outreach.',409);
  const items=Array.isArray(req.body?.items)?req.body.items:[];
  if(!items.length||items.length>5) return bad(res,'Schedule between 1 and 5 follow-up steps.');
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const locked=await client.query('SELECT outreach_opted_out_at,outreach_permission_basis FROM sales_prospects WHERE id=$1 AND workspace_id=$2 FOR UPDATE',[req.params.id,req.workspaceId]);
    if(!locked.rows[0]) throw new Error('Prospect not found.');
    if(locked.rows[0].outreach_opted_out_at) throw new Error('This prospect has opted out. Outreach is blocked.');
    if(!String(locked.rows[0].outreach_permission_basis||'').trim()) throw new Error('Record the documented permission or lawful-basis notes before scheduling outreach.');
    const saved=[];
    for(const item of items){
      const step=Number(item.step),channel=['email','linkedin','call'].includes(item.channel)?item.channel:null;
      const when=new Date(item.scheduled_at);
      if(!channel||!Number.isInteger(step)||step<1||step>5||Number.isNaN(when.getTime())) throw new Error('Each step needs a valid channel, step number and schedule date.');
      if(when.getTime()<Date.now()-60000) throw new Error('Follow-up dates must be in the future.');
      const subject=String(item.subject||'').slice(0,240),body=String(item.body||'').trim().slice(0,5000);
      if(!body) throw new Error('Each scheduled step needs an approved draft body.');
      const r=await client.query(`INSERT INTO sales_outreach_queue(workspace_id,prospect_id,channel,step_no,scheduled_at,subject,body)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(workspace_id,prospect_id,channel,step_no)
        DO UPDATE SET scheduled_at=EXCLUDED.scheduled_at,subject=EXCLUDED.subject,body=EXCLUDED.body,status='scheduled',updated_at=now()
        RETURNING *`,[req.workspaceId,req.params.id,channel,step,when.toISOString(),subject,body]);
      saved.push(r.rows[0]);
    }
    await client.query('COMMIT'); res.status(201).json({ok:true,scheduled:saved});
  } catch(e){await client.query('ROLLBACK');return bad(res,e.message||'Unable to schedule follow-ups.');}
  finally{client.release();}
}));
app.get('/api/sales-outreach-queue', auth, wrap(async (req,res)=>{
  const {rows}=await q(`SELECT o.*,p.company,p.email,p.outreach_opted_out_at FROM sales_outreach_queue o JOIN sales_prospects p ON p.id=o.prospect_id
    WHERE o.workspace_id=$1 ORDER BY CASE WHEN o.status='scheduled' THEN 0 ELSE 1 END,o.scheduled_at ASC LIMIT 300`,[req.workspaceId]);
  res.json(rows);
}));
app.patch('/api/sales-outreach-queue/:id', auth, wrap(async (req,res)=>{
  const action=String(req.body?.action||'');
  if(!['sent','cancelled','skipped'].includes(action)) return bad(res,'Choose sent, cancelled or skipped.');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query(`SELECT o.*,p.outreach_opted_out_at FROM sales_outreach_queue o JOIN sales_prospects p ON p.id=o.prospect_id
      WHERE o.id=$1 AND o.workspace_id=$2 FOR UPDATE OF o,p`,[req.params.id,req.workspaceId]);
    const item=found.rows[0]; if(!item){await client.query('ROLLBACK');return bad(res,'Scheduled outreach not found.',404);}
    if(item.status!=='scheduled'){await client.query('ROLLBACK');return bad(res,'This item is no longer scheduled.',409);}
    if(action==='sent'&&item.outreach_opted_out_at){await client.query('ROLLBACK');return bad(res,'Prospect opted out; sending is blocked.',409);}
    const upd=await client.query(`UPDATE sales_outreach_queue SET status=$1,updated_at=now() WHERE id=$2 RETURNING *`,[action,req.params.id]);
    if(action==='sent'){
      await client.query(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body) VALUES($1,$2,$3,$4)`,[req.workspaceId,item.prospect_id,item.channel,`Step ${item.step_no} marked as sent by user. ${item.subject}`]);
      await client.query(`UPDATE sales_prospects SET last_contact_at=now(),stage=CASE WHEN stage='researching' OR stage='qualified' THEN 'contacted' ELSE stage END,updated_at=now() WHERE id=$1 AND workspace_id=$2`,[item.prospect_id,req.workspaceId]);
    }
    await client.query('COMMIT');res.json(upd.rows[0]);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.post('/api/sales-prospects/:id/opt-out', auth, wrap(async (req,res)=>{
  const {rows}=await q(`UPDATE sales_prospects SET outreach_opted_out_at=COALESCE(outreach_opted_out_at,now()),next_followup=NULL,updated_at=now()
    WHERE id=$1 AND workspace_id=$2 RETURNING id,company,outreach_opted_out_at`,[req.params.id,req.workspaceId]);
  if(!rows[0]) return bad(res,'Prospect not found.',404);
  await q(`UPDATE sales_outreach_queue SET status='cancelled',updated_at=now() WHERE prospect_id=$1 AND workspace_id=$2 AND status='scheduled'`,[req.params.id,req.workspaceId]);
  res.json({ok:true,prospect:rows[0],message:'Opt-out recorded; all scheduled outreach cancelled.'});
}));
app.post('/api/sales-prospects/:id/permission-basis', auth, wrap(async (req,res)=>{
  const basis=String(req.body?.basis||'').trim().slice(0,500);
  const {rows}=await q(`UPDATE sales_prospects SET outreach_permission_basis=$1,updated_at=now() WHERE id=$2 AND workspace_id=$3 RETURNING id,outreach_permission_basis`,[basis,req.params.id,req.workspaceId]);
  if(!rows[0]) return bad(res,'Prospect not found.',404);res.json(rows[0]);
}));

// ---- Sales installation delivery and payment ledger (manual payment recording) ----
app.get('/api/sales-installations', auth, wrap(async (req,res)=>{
  const {rows}=await q(`SELECT i.*,p.company,p.contact_name,p.email,p.phone,
    COALESCE((SELECT SUM(pm.amount) FROM sales_installation_payments pm WHERE pm.installation_id=i.id AND pm.workspace_id=i.workspace_id),0)::numeric AS paid_amount,
    COALESCE((SELECT COUNT(*) FROM sales_installation_tasks t WHERE t.installation_id=i.id AND t.workspace_id=i.workspace_id AND t.status='done'),0)::int AS completed_tasks,
    COALESCE((SELECT COUNT(*) FROM sales_installation_tasks t WHERE t.installation_id=i.id AND t.workspace_id=i.workspace_id),0)::int AS total_tasks
    FROM sales_installations i JOIN sales_prospects p ON p.id=i.prospect_id
    WHERE i.workspace_id=$1 ORDER BY i.created_at DESC`,[req.workspaceId]);
  res.json(rows.map(x=>({...x,balance:Math.max(0,Number(x.agreed_amount)-Number(x.paid_amount))})));
}));
app.post('/api/sales-installations', auth, wrap(async (req,res)=>{
  const prospectId=Number(req.body?.prospect_id), amount=Number(req.body?.agreed_amount);
  if(!Number.isInteger(prospectId)||prospectId<1) return bad(res,'Choose a valid won prospect.');
  if(!Number.isFinite(amount)||amount<=0||amount>1000000000) return bad(res,'Enter a valid agreed installation amount.');
  const currency=String(req.body?.currency||'USD').trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency)) return bad(res,'Currency must be a three-letter code.');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const prospect=(await client.query(`SELECT id,company,stage FROM sales_prospects WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,[prospectId,req.workspaceId])).rows[0];
    if(!prospect){await client.query('ROLLBACK');return bad(res,'Prospect not found.',404);}
    if(prospect.stage!=='won'){await client.query('ROLLBACK');return bad(res,'Move the prospect to Won after the customer accepts the offer.');}
    const existing=(await client.query('SELECT id FROM sales_installations WHERE workspace_id=$1 AND prospect_id=$2',[req.workspaceId,prospectId])).rows[0];
    if(existing){await client.query('ROLLBACK');return bad(res,'An installation already exists for this prospect.',409);}
    const ins=(await client.query(`INSERT INTO sales_installations(workspace_id,prospect_id,package_name,agreed_amount,currency,start_date,target_date,scope,notes)
      VALUES($1,$2,$3,$4,$5,COALESCE($6::date,CURRENT_DATE),$7::date,$8,$9) RETURNING *`,[
      req.workspaceId,prospectId,String(req.body?.package_name||'Growth installation').trim().slice(0,120),amount,currency,
      /^\d{4}-\d{2}-\d{2}$/.test(req.body?.start_date||'')?req.body.start_date:null,
      /^\d{4}-\d{2}-\d{2}$/.test(req.body?.target_date||'')?req.body.target_date:null,
      String(req.body?.scope||'Lead capture review, follow-up workflow setup, testing and handover.').slice(0,4000),String(req.body?.notes||'').slice(0,4000)
    ])).rows[0];
    const tasks=[
      ['Confirm customer goals and success measures','Document the channels, enquiry volume, response expectations and desired outcomes.'],
      ['Collect access and integration requirements','Confirm authorized access to email, WhatsApp and existing lead sources. Never request passwords in notes.'],
      ['Map the enquiry journey','Document where enquiries arrive, who owns them and what follow-up should happen.'],
      ['Configure LeadRescue workspace','Set business details, users, lead stages and approved response tone.'],
      ['Connect and verify lead sources','Connect only customer-authorized channels and test a sample enquiry.'],
      ['Configure follow-up rules','Agree timing, message templates, opt-out handling and approval settings.'],
      ['Run customer acceptance tests','Test lead capture, routing, drafts, follow-ups and reporting with the customer.'],
      ['Train customer and hand over','Provide operating instructions, support contact and agreed maintenance schedule.']
    ];
    for(let i=0;i<tasks.length;i++) await client.query(`INSERT INTO sales_installation_tasks(workspace_id,installation_id,title,details,sort_order) VALUES($1,$2,$3,$4,$5)`,[req.workspaceId,ins.id,tasks[i][0],tasks[i][1],i+1]);
    await client.query('COMMIT');res.status(201).json({...ins,paid_amount:0,balance:Number(ins.agreed_amount),completed_tasks:0,total_tasks:tasks.length});
  }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return bad(res,'An installation already exists for this prospect.',409);throw e;}finally{client.release();}
}));
app.patch('/api/sales-installations/:id', auth, wrap(async (req,res)=>{
  const allowed=['onboarding','in_progress','completed','paused','cancelled'];
  const status=allowed.includes(req.body?.status)?req.body.status:null;
  if(!status) return bad(res,'Choose a valid installation status.');
  if(status==='completed'){
    const pending=await q(`SELECT COUNT(*)::int AS n FROM sales_installation_tasks WHERE installation_id=$1 AND workspace_id=$2 AND status NOT IN ('done','skipped')`,[req.params.id,req.workspaceId]);
    if(!pending.rows[0] || Number(pending.rows[0].n)>0) return bad(res,'Complete or explicitly skip every onboarding task before marking the installation completed.');
  }
  const {rows}=await q(`UPDATE sales_installations SET status=$1,target_date=$2::date,scope=$3,notes=$4,updated_at=now()
    WHERE id=$5 AND workspace_id=$6 RETURNING *`,[status,/^\d{4}-\d{2}-\d{2}$/.test(req.body?.target_date||'')?req.body.target_date:null,String(req.body?.scope||'').slice(0,4000),String(req.body?.notes||'').slice(0,4000),req.params.id,req.workspaceId]);
  if(!rows[0])return bad(res,'Installation not found.',404);res.json(rows[0]);
}));
app.get('/api/sales-installations/:id/tasks', auth, wrap(async (req,res)=>{
  const exists=await q('SELECT id FROM sales_installations WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  if(!exists.rows[0])return bad(res,'Installation not found.',404);
  const {rows}=await q('SELECT * FROM sales_installation_tasks WHERE installation_id=$1 AND workspace_id=$2 ORDER BY sort_order',[req.params.id,req.workspaceId]);res.json(rows);
}));
app.patch('/api/sales-installation-tasks/:id', auth, wrap(async (req,res)=>{
  const status=['pending','in_progress','done','skipped'].includes(req.body?.status)?req.body.status:null;
  if(!status)return bad(res,'Choose a valid task status.');
  const {rows}=await q(`UPDATE sales_installation_tasks SET status=$1,completed_at=CASE WHEN $1='done' THEN COALESCE(completed_at,now()) ELSE NULL END,updated_at=now()
    WHERE id=$2 AND workspace_id=$3 RETURNING *`,[status,req.params.id,req.workspaceId]);
  if(!rows[0])return bad(res,'Installation task not found.',404);res.json(rows[0]);
}));
app.get('/api/sales-installations/:id/payments', auth, wrap(async (req,res)=>{
  const exists=await q('SELECT id FROM sales_installations WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  if(!exists.rows[0])return bad(res,'Installation not found.',404);
  const {rows}=await q('SELECT * FROM sales_installation_payments WHERE installation_id=$1 AND workspace_id=$2 ORDER BY paid_at DESC,id DESC',[req.params.id,req.workspaceId]);res.json(rows);
}));
app.post('/api/sales-installations/:id/payments', auth, wrap(async (req,res)=>{
  const amount=Number(req.body?.amount),method=['bank_transfer','mobile_money','card','cash','other'].includes(req.body?.method)?req.body.method:'other';
  if(!Number.isFinite(amount)||amount<=0||amount>1000000000)return bad(res,'Enter a valid payment amount greater than zero.');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const inst=(await client.query('SELECT id,currency,agreed_amount FROM sales_installations WHERE id=$1 AND workspace_id=$2 FOR UPDATE',[req.params.id,req.workspaceId])).rows[0];
    if(!inst){await client.query('ROLLBACK');return bad(res,'Installation not found.',404);}
    const paid=Number((await client.query('SELECT COALESCE(SUM(amount),0)::numeric AS total FROM sales_installation_payments WHERE installation_id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId])).rows[0].total);
    if(amount>Number(inst.agreed_amount)-paid+0.000001){await client.query('ROLLBACK');return bad(res,`Payment exceeds the outstanding balance of ${(Number(inst.agreed_amount)-paid).toFixed(2)} ${inst.currency}.`);}
    const payment=(await client.query(`INSERT INTO sales_installation_payments(workspace_id,installation_id,amount,currency,method,reference,paid_at,notes)
      VALUES($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz,now()),$8) RETURNING *`,[req.workspaceId,req.params.id,amount,inst.currency,method,String(req.body?.reference||'').slice(0,160),req.body?.paid_at||null,String(req.body?.notes||'').slice(0,1000)])).rows[0];
    await client.query('COMMIT');res.status(201).json(payment);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.get('/api/sales-installation-summary', auth, wrap(async (req,res)=>{
  const totals=(await q(`SELECT COUNT(*)::int AS installations,COUNT(*) FILTER(WHERE status='completed')::int AS completed
    FROM sales_installations WHERE workspace_id=$1`,[req.workspaceId])).rows[0];
  const currencies=(await q(`SELECT i.currency,COALESCE(SUM(i.agreed_amount),0)::numeric AS contracted,
    COALESCE(SUM(COALESCE(p.paid,0)),0)::numeric AS collected,
    COALESCE(SUM(i.agreed_amount-COALESCE(p.paid,0)),0)::numeric AS outstanding
    FROM sales_installations i LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM sales_installation_payments WHERE installation_id=i.id AND workspace_id=i.workspace_id) p ON true
    WHERE i.workspace_id=$1 GROUP BY i.currency ORDER BY i.currency`,[req.workspaceId])).rows;
  res.json({...totals,currencies});
}));

app.post('/api/sales-prospects/:id/draft', auth, wrap(async (req,res) => {
  const {rows}=await q('SELECT * FROM sales_prospects WHERE id=$1 AND workspace_id=$2',[req.params.id,req.workspaceId]);
  const p=rows[0]; if(!p) return bad(res,'Prospect not found.',404);
  const biz=String(req.body?.business_name||req.user.biz||'our team').slice(0,100);
  const contact=p.contact_name ? `Hi ${p.contact_name.split(/\s+/)[0]}` : `Hello ${p.company} team`;
  const niche=p.niche ? ` I noticed your work in ${p.niche.toLowerCase()}` : '';
  const subject=`A quick idea for ${p.company}`;
  const body=`${contact},\\n\\nI’m reaching out from ${biz}.${niche}. We help businesses recover enquiries that go quiet by setting up practical follow-up workflows across email and WhatsApp.\\n\\nI thought this could be relevant if your team is handling incoming enquiries, quotes or customer requests manually. We can show you a short example using a sample workflow—no changes to your existing systems required for the demo.\\n\\nWould a 15-minute conversation next week be useful?\\n\\nBest,\\n${biz}`;
  res.json({subject,body,disclaimer:'Personalize this draft using verified details before sending. Only contact people where you have a lawful basis and respect opt-outs.'});
}));

// ---- Leads ----
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const clean = b => ({
  name: String(b.name || '').trim().slice(0, 120),
  contact: String(b.contact || '').trim().slice(0, 160),
  value: Math.min(1000000000, Math.max(0, Number(b.value) || 0)),
  status: STATUSES.includes(b.status) ? b.status : 'new',
  notes: String(b.notes || '').slice(0, 4000),
  last_contact: DATE.test(b.last_contact || '') ? b.last_contact : new Date().toISOString().slice(0, 10),
  next_followup: DATE.test(b.next_followup || '') ? b.next_followup : null,
});
const count = async wid => Number((await q('SELECT COUNT(*) FROM leads WHERE workspace_id=$1', [wid])).rows[0].count);
const INS = 'INSERT INTO leads(user_id,workspace_id,name,contact,value,status,notes,last_contact,next_followup,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';
const vals = (uid, wid, c, source = 'manual') => [uid, wid, c.name, c.contact, c.value, c.status, c.notes, c.last_contact, c.next_followup, source];

app.get('/api/leads', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE workspace_id=$1 ORDER BY created_at DESC', [req.workspaceId]);
  res.json(rows.map(decorate).sort((a, b) => b.score - a.score));
}));

app.post('/api/leads', auth, wrap(async (req, res) => {
  const c = clean(req.body || {});
  if (!c.name) return bad(res, 'Name is required');
  if ((await count(req.workspaceId)) >= PLAN_LIMITS[req.workspace.plan]) return bad(res, 'Lead limit reached. Upgrade your plan.', 402);
  await q(INS, vals(req.user.id, req.workspaceId, c));
  res.json({ ok: true });
}));

app.post('/api/demo', auth, wrap(async (req,res) => {
  const existing = await q('SELECT COUNT(*)::int AS n FROM leads WHERE workspace_id=$1',[req.workspaceId]);
  if (Number(existing.rows[0].n)>0) return bad(res,'Demo data is available only in an empty workspace. Remove existing leads first.',409);
  const samples=[
    ['Alex Morgan','alex@example.com',1250,'quote sent','Requested a revised proposal for the office fit-out. Interested in delivery before month end.',9],
    ['Grace Wanjiku','+254712345678',850,'contacted','Asked about the premium package and wanted to discuss payment options.',4],
    ['Daniel Kim','daniel@example.com',2400,'new','Referred by an existing customer. Requested pricing and implementation timeline.',5],
    ['Amina Hassan','+971501234567',320,'contacted','Asked if the Thursday slot was still available for a site visit.',3],
    ['Carlos Mendes','carlos@example.com',180,'new','Wanted to know delivery time to Nairobi for a bulk order.',6],
  ];
  const ws=await getWorkspace(req.workspaceId);
  for(const [name,contact,value,status,notes,days] of samples){
    const last=new Date(Date.now()-days*86400000).toISOString().slice(0,10);
    const inserted=await q("INSERT INTO leads(user_id,workspace_id,name,contact,value,status,notes,last_contact,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'demo') RETURNING *",[req.user.id,req.workspaceId,name,contact,value,status,notes,last]);
    await createDraft({ ws, lead: inserted.rows[0], trigger: 'demo', userId: req.user.id, noAuto: true });
  }
  res.status(201).json({created:samples.length});
}));

app.post('/api/leads/bulk', auth, wrap(async (req, res) => {
  const items = Array.isArray(req.body?.leads) ? req.body.leads.slice(0, 500) : [];
  const room = PLAN_LIMITS[req.workspace.plan] - (await count(req.workspaceId));
  const rows = items.map(clean).filter(c => c.name).slice(0, Math.max(0, room));
  const imported = [];
  for (const c of rows) {
    const inserted = await q(`${INS} RETURNING *`, vals(req.user.id, req.workspaceId, c, 'csv'));
    imported.push(inserted.rows[0]);
  }
  // Bulk imports are old leads: drafts are always queued for review, never auto-sent.
  const ws = await getWorkspace(req.workspaceId);
  let queued = 0;
  for (const lead of imported) {
    const r = await createDraft({ ws, lead, trigger: 'csv', userId: req.user.id, noAuto: true });
    if (r.draft_id) queued++;
  }
  res.json({ imported: imported.length, skipped: items.length - imported.length, queued });
}));

app.patch('/api/leads/:id', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  const cur = rows[0];
  if (!cur) return bad(res, 'Not found', 404);
  const c = clean({ ...cur, ...req.body });
  const recovered = cur.recovered || (c.status === 'won' && (cur.followed || !!cur.rescue_sent_at));
  await q('UPDATE leads SET name=$1,contact=$2,value=$3,status=$4,notes=$5,last_contact=$6,next_followup=$7,recovered=$8 WHERE id=$9 AND workspace_id=$10',
    [c.name, c.contact, c.value, c.status, c.notes, c.last_contact, c.next_followup, recovered, cur.id, req.workspaceId]);
  await applyStatusChange(req.workspaceId, cur.id, cur.status, c.status);
  if (c.status === 'won' && cur.status === 'won' && Number(cur.value) !== c.value) await applyStatusChange(req.workspaceId, cur.id, 'x', 'won'); // keep attributed value in sync with edits
  if (['won', 'lost'].includes(c.status) && !['won', 'lost'].includes(cur.status)) {
    await q("UPDATE outreach_drafts SET status='cancelled',error='Lead closed',updated_at=now() WHERE lead_id=$1 AND workspace_id=$2 AND status IN ('draft','scheduled')", [cur.id, req.workspaceId]);
    await q("UPDATE scheduled_messages SET status='cancelled',error='Lead closed' WHERE lead_id=$1 AND workspace_id=$2 AND status='pending'", [cur.id, req.workspaceId]);
  }
  res.json({ ok: true });
}));

app.delete('/api/leads/:id', auth, wrap(async (req, res) => {
  await q('DELETE FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  res.json({ ok: true });
}));

app.post('/api/leads/:id/sent', auth, wrap(async (req, res) => {
  const lead = (await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId])).rows[0];
  if (!lead) return bad(res, 'Lead not found', 404);
  await touchLeadAfterOutreach(lead, req.body?.channel === 'email' ? 'email' : 'whatsapp');
  res.json({ ok: true });
}));

app.get('/api/leads/:id/message', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  if (!rows[0]) return bad(res, 'Not found', 404);
  const channel = req.query.channel === 'whatsapp' ? 'whatsapp' : 'email';
  const ws = await getWorkspace(req.workspaceId);
  res.json(await aiMessage(rows[0], ws.name || req.user.biz, channel, ws.ai_tone, await buildContext(rows[0], ws, { trigger: 'followup' })));
}));

app.get('/api/stats', auth, wrap(async (req, res) => res.json(await computeStats({ id: req.workspaceId, plan: req.workspace.plan }))));
app.get('/api/insights', auth, wrap(async (req, res) => res.json(await computeInsights(await getWorkspace(req.workspaceId)))));
app.get('/api/activity', auth, wrap(async (req, res) => res.json(await activityFeed(req.workspaceId))));

// Background delivery worker: safely claims due jobs so multiple API instances do not send the same message.
let delivering = false;

export async function deliverScheduled() {
  if (delivering) return;
  delivering = true;
  try {
    for (let i = 0; i < 10; i++) {
      const claimed = await withDbRetry(() => q(`
        WITH picked AS (
          SELECT id FROM scheduled_messages
          WHERE status = 'pending' AND scheduled_at <= now()
          ORDER BY scheduled_at
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE scheduled_messages sm
        SET status = 'processing', attempts = attempts + 1
        FROM picked
        WHERE sm.id = picked.id
        RETURNING sm.*
      `));
      const job = claimed.rows[0];
      if (!job) break;

      try {
        const eligibility = await q(`SELECT * FROM leads WHERE id=$1 AND workspace_id=$2`, [job.lead_id, job.workspace_id]);
        const leadState = eligibility.rows[0];
        if (!leadState || leadState.opted_out || leadState.replied_at || ['won','lost'].includes(leadState.status)) {
          await q("UPDATE scheduled_messages SET status='cancelled',error='Lead is no longer eligible for outreach' WHERE id=$1",[job.id]);
          if (job.draft_id) await q("UPDATE outreach_drafts SET status='cancelled',error='Lead is no longer eligible for outreach',updated_at=now() WHERE id=$1",[job.draft_id]);
          continue;
        }
        await sendAndLog({ workspaceId: job.workspace_id, lead: leadState, channel: job.channel, recipient: job.recipient, subject: job.subject, body: job.body, userId: job.user_id });
        await withDbRetry(() => q("UPDATE scheduled_messages SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [job.id]));
        if (job.draft_id) await withDbRetry(() => q("UPDATE outreach_drafts SET status='sent',sent_at=now(),error=NULL,updated_at=now() WHERE id=$1",[job.draft_id]));
      } catch (e) {
        const errMsg = String(e.message).slice(0, 1000);
        const retry = Number(job.attempts || 1) < 4 && e.code !== 'NO_CREDITS';
        await q(retry
          ? `UPDATE scheduled_messages SET status='pending',scheduled_at=now()+($2::text || ' seconds')::interval,error=$3 WHERE id=$1`
          : `UPDATE scheduled_messages SET status='failed',error=$2 WHERE id=$1`,
          retry ? [job.id, String(Math.min(3600, 60 * (2 ** (Number(job.attempts || 1) - 1)))), errMsg] : [job.id, errMsg]).catch(() => { });
        if (!retry && job.draft_id) await q("UPDATE outreach_drafts SET status='failed',error=$2,updated_at=now() WHERE id=$1",[job.draft_id,errMsg]).catch(()=>{});
        if (!e.logged) await q(
          `INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,status,error)
           VALUES($1,$2,$3,$4,$5,$6,$7,'failed',$8)`,
          [job.workspace_id, job.lead_id, job.user_id, job.channel, job.recipient, job.subject, job.body, errMsg]
        ).catch(() => { });
      }
    }
  } finally {
    delivering = false;
  }
}

// ---- Public landing pages (SEO) + built React app at /app ----
mountConnect(app, { auth, wrap, bad, publicBase });
mountLanding(app);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
if (fs.existsSync(dist)) {
  app.use('/app', express.static(dist));
  app.get(/^\/app(?:\/.*)?$/, (_, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

export { app, publicBase };

export async function boot() {
  const port = Number(process.env.PORT) || 4000;
  const host = process.env.HOST || '0.0.0.0';
  await withDbRetry(() => migrate(), 4, 500);
  const server = app.listen(port, host, () => console.log(`LeadRescue API listening on ${host}:${port}`));
  server.on('error', err => { console.error('LeadRescue HTTP server failed to bind:', err); process.exit(1); });
  const tick = ms => setInterval(() => deliverScheduled().then(() => autoSendDue()).then(() => fallbackScan()).catch(e => console.error('Delivery worker:', e.message)), ms);
  tick(Number(process.env.WORKER_INTERVAL_MS) || 30000);
  setInterval(() => autopilotScan().catch(e => console.error('Autopilot scan:', e.message)), Number(process.env.AUTOPILOT_INTERVAL_MS) || 3600000);
  setInterval(() => sendDigests().catch(e => console.error('Digest worker:', e.message)), Number(process.env.DIGEST_INTERVAL_MS) || 600000);
  return server;
}

if (process.env.LR_NO_BOOT !== '1') boot().catch(err => { console.error('Boot failed:', err); process.exit(1); });
