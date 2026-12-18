import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { q, migrate } from './db.js';
import { PLAN_LIMITS, STATUSES, decorate, isStale, aiMessage } from './logic.js';
import { sendMail, sendWhatsApp } from './mail.js';
import { mountLanding } from './landing.js';

const app = express();
const JWT_SECRET = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'local-only-change-me');
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in production.');
}
const ALLOWED_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
const APP_URL = (process.env.APP_URL || 'https://leadrescue.nexusthecore.com' || 'http://localhost:5173').replace(/\/$/, '');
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
  const priceMap = { growth: process.env.PADDLE_PRICE_GROWTH, pro: process.env.PADDLE_PRICE_PRO, agency: process.env.PADDLE_PRICE_AGENCY };
  const plan = Object.keys(priceMap).find(k => priceMap[k] === priceId);
  await q('INSERT INTO billing_events(provider_event_id,event_name,user_id,workspace_id,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT(provider_event_id) DO NOTHING', [eventId, eventName, userId, workspaceId, evt]);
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

// Keep both health paths available for Render checks and API clients.
app.get(['/health', '/api/health'], (_req, res) => {
  res.status(200).json({ ok: true, service: 'leadrescue-api' });
});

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
app.get('/api/settings', auth, wrap(async (req,res)=>{const r=await q('SELECT currency,followup_sequence_enabled,ai_tone FROM workspaces WHERE id=$1',[req.workspaceId]);res.json(r.rows[0]||{currency:'USD',followup_sequence_enabled:false});}));
app.patch('/api/settings', auth, wrap(async (req,res)=>{const currency=['KES','USD','GBP','EUR'].includes(req.body?.currency)?req.body.currency:null;const enabled=typeof req.body?.followup_sequence_enabled==='boolean'?req.body.followup_sequence_enabled:null;const tone=typeof req.body?.ai_tone==='string'?req.body.ai_tone.trim().slice(0,300):null;await q('UPDATE workspaces SET currency=COALESCE($1,currency),followup_sequence_enabled=COALESCE($2,followup_sequence_enabled),ai_tone=COALESCE($3,ai_tone) WHERE id=$4',[currency,enabled,tone,req.workspaceId]);const r=await q('SELECT currency,followup_sequence_enabled,ai_tone FROM workspaces WHERE id=$1',[req.workspaceId]);res.json(r.rows[0]);}));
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
  if (req.user.plan !== 'agency') return bad(res, 'Upgrade to Agency to create additional client workspaces.', 402);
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
app.post('/api/leads/:id/send', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]); const lead = rows[0];
  if (!lead) return bad(res, 'Lead not found', 404);
  const channel = req.body?.channel === 'whatsapp' ? 'whatsapp' : 'email'; const body = String(req.body?.text || '').trim().slice(0, 10000);
  if (!body) return bad(res, 'Message body required');
  let result, recipient, subject = null;
  try {
    if (channel === 'email') {
      recipient = String(req.body?.to || lead.contact || '').trim();
      if (!/^\S+@\S+\.\S+$/.test(recipient)) return bad(res, 'Lead must have a valid email address.');
      subject = String(req.body?.subject || `Following up — ${req.user.biz}`).slice(0, 180);
      result = await sendMail(recipient, subject, `<div style="white-space:pre-wrap">${body.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</div>`, body);
    } else {
      recipient = String(req.body?.to || lead.contact || '').trim(); result = await sendWhatsApp(recipient, body);
    }
    await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,provider_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sent')`, [req.workspaceId, lead.id, req.user.id, channel, recipient, subject, body, result.id || null]);
    await q("UPDATE leads SET last_contact=CURRENT_DATE,followed=true,next_followup=NULL,status=CASE WHEN status='new' THEN 'contacted' ELSE status END WHERE id=$1 AND workspace_id=$2", [lead.id, req.workspaceId]);
    let sequenceQueued=0; try { sequenceQueued=await queueFollowupSequence({workspaceId:req.workspaceId,lead,userId:req.user.id,channel,recipient}); } catch(sequenceError) { console.warn('Follow-up sequence could not be queued:',sequenceError.message); }
    res.json({ ok: true, provider: result.provider, message_id: result.id || null, sequence_queued: sequenceQueued || 0 });
  } catch (e) {
    await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,status,error) VALUES($1,$2,$3,$4,$5,$6,$7,'failed',$8)`, [req.workspaceId, lead.id, req.user.id, channel, recipient || lead.contact, subject, body, e.message]).catch(() => { });
    return bad(res, e.message, 502);
  }
}));
async function queueFollowupSequence({workspaceId,lead,userId,channel,recipient}) {
  const enabled=await q('SELECT followup_sequence_enabled,ai_tone,name FROM workspaces WHERE id=$1',[workspaceId]);
  if(!enabled.rows[0]?.followup_sequence_enabled) return 0;
  const claimed=await q('INSERT INTO followup_sequence_runs(workspace_id,lead_id) VALUES($1,$2) ON CONFLICT(workspace_id,lead_id) DO NOTHING RETURNING id',[workspaceId,lead.id]);
  if(!claimed.rowCount) return 0;
  let count=0;
  for(const day of [1,3,7]) {
    const draft=await aiMessage({...lead,last_contact:new Date().toISOString().slice(0,10),notes:`Follow-up ${day} in the agreed follow-up sequence. Keep it fresh, concise and helpful. ${lead.notes||''}`},'Your business',channel,enabled.rows[0].ai_tone);
    let subject=null,body=draft.text;
    if(channel==='email'&&body.startsWith('Subject: ')){const parts=body.split('\n');subject=parts[0].slice(9).trim();body=parts.slice(2).join('\n').trim();}
    await q(`INSERT INTO scheduled_messages(workspace_id,lead_id,user_id,channel,recipient,subject,body,scheduled_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8::text || ' days')::interval)`,[workspaceId,lead.id,userId,channel,recipient,subject,body,day]);
    count++;
  }
  return count;
}

app.get('/api/outreach', auth, wrap(async (req, res) => {
  const { rows } = await q(`SELECT d.*,l.name AS lead_name,l.value AS lead_value,l.status AS lead_status,l.opted_out,l.replied_at
    FROM outreach_drafts d JOIN leads l ON l.id=d.lead_id WHERE d.workspace_id=$1
    ORDER BY CASE d.status WHEN 'draft' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END,d.created_at DESC LIMIT 300`, [req.workspaceId]);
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
  const claimed = await q(`UPDATE outreach_drafts SET status='processing',error=NULL,updated_at=now()
    WHERE id=$1 AND workspace_id=$2 AND status IN ('draft','failed') RETURNING *`, [req.params.id, req.workspaceId]);
  const draft = claimed.rows[0]; if (!draft) return bad(res, 'Draft is not available to send.', 409);
  const leadResult = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [draft.lead_id, req.workspaceId]);
  const lead = leadResult.rows[0];
  if (!lead || lead.opted_out || lead.replied_at || ['won','lost'].includes(lead.status)) {
    await q("UPDATE outreach_drafts SET status='cancelled',error='Lead is no longer eligible for outreach',updated_at=now() WHERE id=$1", [draft.id]);
    return bad(res, 'Lead has replied, opted out, or is no longer eligible.', 409);
  }
  try {
    const result = draft.channel === 'email'
      ? await sendMail(draft.recipient, draft.subject || 'Following up', `<div style="white-space:pre-wrap">${draft.body.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}</div>`, draft.body)
      : await sendWhatsApp(draft.recipient, draft.body);
    await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,provider_id,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sent')`, [draft.workspace_id,draft.lead_id,draft.user_id,draft.channel,draft.recipient,draft.subject,draft.body,result.id || null]);
    await q("UPDATE leads SET last_contact=CURRENT_DATE,followed=true,next_followup=NULL,status=CASE WHEN status='new' THEN 'contacted' ELSE status END WHERE id=$1", [draft.lead_id]);
    await q("UPDATE outreach_drafts SET status='sent',error=NULL,updated_at=now() WHERE id=$1", [draft.id]);
    let sequenceQueued=0; try { sequenceQueued=await queueFollowupSequence({workspaceId:draft.workspace_id,lead,userId:draft.user_id,channel:draft.channel,recipient:draft.recipient}); } catch(sequenceError) { console.warn('Follow-up sequence could not be queued:',sequenceError.message); }
    res.json({ok:true,provider:result.provider,message_id:result.id || null,sequence_queued:sequenceQueued});
  } catch (e) {
    await q("UPDATE outreach_drafts SET status='failed',error=$2,updated_at=now() WHERE id=$1", [draft.id,String(e.message).slice(0,1000)]);
    await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,status,error)
      VALUES($1,$2,$3,$4,$5,$6,$7,'failed',$8)`, [draft.workspace_id,draft.lead_id,draft.user_id,draft.channel,draft.recipient,draft.subject,draft.body,e.message]).catch(()=>{});
    return bad(res,e.message,502);
  }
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
  const updated = await q('UPDATE leads SET replied_at=now(),followed=true,next_followup=NULL WHERE id=$1 AND workspace_id=$2 RETURNING id',[req.params.id,req.workspaceId]);
  if (!updated.rowCount) return bad(res,'Lead not found',404);
  await q("UPDATE scheduled_messages SET status='cancelled',error='Cancelled because the lead replied' WHERE lead_id=$1 AND workspace_id=$2 AND status='pending'",[req.params.id,req.workspaceId]);
  await q("UPDATE outreach_drafts SET status='cancelled',error='Cancelled because the lead replied',updated_at=now() WHERE lead_id=$1 AND workspace_id=$2 AND status IN ('draft','scheduled')",[req.params.id,req.workspaceId]);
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
  const plan = String(req.body?.plan || '');
  const prices = {
    growth: process.env.PADDLE_PRICE_GROWTH,
    pro: process.env.PADDLE_PRICE_PRO,
    agency: process.env.PADDLE_PRICE_AGENCY,
  };
  if (!prices[plan]) return bad(res, `Paddle recurring price for ${plan} is not configured.`, 503);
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
    custom_data: { user_id: String(req.user.id), workspace_id: String(req.workspaceId), plan },
    checkout: { url: `${APP_URL}/app/?billing=return` },
  });

  if (!transaction?.checkout?.url) {
    return bad(res, 'Paddle did not return a checkout URL. Check the product price and account approval.', 502);
  }
  res.json({ url: transaction.checkout.url, transaction_id: transaction.id });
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
const INS = 'INSERT INTO leads(user_id,workspace_id,name,contact,value,status,notes,last_contact,next_followup) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)';
const vals = (uid, wid, c) => [uid, wid, c.name, c.contact, c.value, c.status, c.notes, c.last_contact, c.next_followup];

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
    ['Daniel Kim','daniel@example.com',2400,'new','Referred by an existing customer. Requested pricing and implementation timeline.',2]
  ];
  for(const [name,contact,value,status,notes,days] of samples){
    const last=new Date(Date.now()-days*86400000).toISOString().slice(0,10);
    const inserted=await q("INSERT INTO leads(user_id,workspace_id,name,contact,value,status,notes,last_contact) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",[req.user.id,req.workspaceId,name,contact,value,status,notes,last]);
    const lead=inserted.rows[0], channel=contact.includes('@')?'email':'whatsapp';
    const draft=await aiMessage(lead,req.workspace.name||req.user.biz,channel,req.workspace.ai_tone);
    let subject=null,body=draft.text;
    if(channel==='email'&&body.startsWith('Subject: ')){const lines=body.split('\\n');subject=lines.shift().slice(9).trim();body=lines.join('\\n').trim();}
    await q("INSERT INTO outreach_drafts(workspace_id,lead_id,user_id,channel,recipient,subject,body) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(workspace_id,lead_id,channel) DO NOTHING",[req.workspaceId,lead.id,req.user.id,channel,contact,subject,body]);
  }
  res.status(201).json({created:samples.length});
}));

app.post('/api/leads/bulk', auth, wrap(async (req, res) => {
  const items = Array.isArray(req.body?.leads) ? req.body.leads.slice(0, 500) : [];
  const room = PLAN_LIMITS[req.workspace.plan] - (await count(req.workspaceId));
  const rows = items.map(clean).filter(c => c.name).slice(0, Math.max(0, room));
  const imported = [];
  for (const c of rows) {
    const inserted = await q(`${INS} RETURNING *`, vals(req.user.id, req.workspaceId, c));
    imported.push(inserted.rows[0]);
  }
  let queued = 0;
  for (const lead of imported) {
    if (lead.opted_out || lead.replied_at || ['won', 'lost'].includes(lead.status)) continue;
    const contact = String(lead.contact || '').trim();
    const channel = /^\S+@\S+\.\S+$/.test(contact) ? 'email' : (contact.replace(/\D/g, '').length >= 8 ? 'whatsapp' : null);
    if (!channel) continue;
    const draft = await aiMessage(lead, req.workspace.name || req.user.biz, channel, req.workspace.ai_tone);
    let subject = null, body = draft.text;
    if (channel === 'email' && body.startsWith('Subject: ')) {
      const lines = body.split('\n'); subject = lines.shift().slice(9).trim(); body = lines.join('\n').trim();
    }
    const saved = await q(`INSERT INTO outreach_drafts(workspace_id,lead_id,user_id,channel,recipient,subject,body)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(workspace_id,lead_id,channel) DO NOTHING RETURNING id`,
      [req.workspaceId, lead.id, req.user.id, channel, contact, subject, body]);
    queued += saved.rowCount;
  }
  res.json({ imported: imported.length, skipped: items.length - imported.length, queued });
}));

app.patch('/api/leads/:id', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  const cur = rows[0];
  if (!cur) return bad(res, 'Not found', 404);
  const c = clean({ ...cur, ...req.body });
  const recovered = cur.recovered || (c.status === 'won' && cur.followed);
  await q('UPDATE leads SET name=$1,contact=$2,value=$3,status=$4,notes=$5,last_contact=$6,next_followup=$7,recovered=$8 WHERE id=$9 AND workspace_id=$10',
    [c.name, c.contact, c.value, c.status, c.notes, c.last_contact, c.next_followup, recovered, cur.id, req.workspaceId]);
  res.json({ ok: true });
}));

app.delete('/api/leads/:id', auth, wrap(async (req, res) => {
  await q('DELETE FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  res.json({ ok: true });
}));

app.post('/api/leads/:id/sent', auth, wrap(async (req, res) => {
  await q("UPDATE leads SET last_contact=CURRENT_DATE, followed=true, next_followup=NULL, status=CASE WHEN status='new' THEN 'contacted' ELSE status END WHERE id=$1 AND workspace_id=$2", [req.params.id, req.workspaceId]);
  res.json({ ok: true });
}));

app.get('/api/leads/:id/message', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [req.params.id, req.workspaceId]);
  if (!rows[0]) return bad(res, 'Not found', 404);
  const channel = req.query.channel === 'whatsapp' ? 'whatsapp' : 'email';
  res.json(await aiMessage(rows[0], req.workspace.name || req.user.biz, channel, req.workspace.ai_tone));
}));

app.get('/api/stats', auth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM leads WHERE workspace_id=$1', [req.workspaceId]);
  const open = rows.filter(l => l.status !== 'won' && l.status !== 'lost');
  const sum = a => a.reduce((t, l) => t + Number(l.value), 0);
  const cold = rows.filter(isStale);
  const today = new Date().toISOString().slice(0, 10);
  res.json({
    leads: rows.length, limit: PLAN_LIMITS[req.workspace.plan], cold: cold.length, at_risk: sum(cold), pipeline: sum(open),
    won: sum(rows.filter(l => l.status === 'won')), recovered: sum(rows.filter(l => l.recovered)),
    due: rows.filter(l => l.next_followup && l.next_followup <= today && l.status !== 'won' && l.status !== 'lost').map(decorate),
  });
}));

// Background delivery worker: safely claims due jobs so multiple API instances do not send the same message.
let delivering = false;

async function deliverScheduled() {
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
        const eligibility = await q(`SELECT opted_out,replied_at,status FROM leads WHERE id=$1 AND workspace_id=$2`, [job.lead_id,job.workspace_id]);
        const leadState = eligibility.rows[0];
        if (!leadState || leadState.opted_out || leadState.replied_at || ['won','lost'].includes(leadState.status)) {
          await q("UPDATE scheduled_messages SET status='cancelled',error='Lead is no longer eligible for outreach' WHERE id=$1",[job.id]);
          if (job.draft_id) await q("UPDATE outreach_drafts SET status='cancelled',error='Lead is no longer eligible for outreach',updated_at=now() WHERE id=$1",[job.draft_id]);
          continue;
        }
        let result;
        if (job.channel === 'email') {
          result = await sendMail(
            job.recipient,
            job.subject || 'Following up',
            `<div style="white-space:pre-wrap">${job.body.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</div>`,
            job.body
          );
        } else {
          result = await sendWhatsApp(job.recipient, job.body);
        }

        await withDbRetry(() => q(
          "UPDATE scheduled_messages SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1",
          [job.id]
        ));
        await withDbRetry(() => q(
          `INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,provider_id,status)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sent')`,
          [job.workspace_id, job.lead_id, job.user_id, job.channel, job.recipient, job.subject, job.body, result.id || null]
        ));
        await withDbRetry(() => q(
          `UPDATE leads
           SET last_contact = CURRENT_DATE, followed = true, next_followup = NULL,
               status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END
           WHERE id = $1`,
          [job.lead_id]
        ));
        if (job.draft_id) await withDbRetry(() => q("UPDATE outreach_drafts SET status='sent',error=NULL,updated_at=now() WHERE id=$1",[job.draft_id]));
      } catch (e) {
        const errMsg = String(e.message).slice(0, 1000);
        const retry = Number(job.attempts || 1) < 4;
        await q(retry
          ? `UPDATE scheduled_messages SET status='pending',scheduled_at=now()+($2::text || ' seconds')::interval,error=$3 WHERE id=$1`
          : `UPDATE scheduled_messages SET status='failed',error=$2 WHERE id=$1`,
          retry ? [job.id, String(Math.min(3600, 60 * (2 ** (Number(job.attempts || 1) - 1)))), errMsg] : [job.id, errMsg]).catch(() => { });
        if (!retry && job.draft_id) await q("UPDATE outreach_drafts SET status='failed',error=$2,updated_at=now() WHERE id=$1",[job.draft_id,errMsg]).catch(()=>{});
        await q(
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
mountLanding(app);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
if (fs.existsSync(dist)) {
  app.use('/app', express.static(dist));
  app.get(/^\/app(?:\/.*)?$/, (_, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

const port = Number(process.env.PORT) || 4000;
const host = process.env.HOST || '0.0.0.0';
withDbRetry(() => migrate(), 4, 500)
  .then(() => {
    const server = app.listen(port, host, () => {
      console.log(`LeadRescue API listening on ${host}:${port}`);
    });
    server.on('error', err => {
      console.error('LeadRescue HTTP server failed to bind:', err);
      process.exit(1);
    });
    setInterval(() => deliverScheduled().catch(e => console.error('Scheduled delivery worker:', e.message)), 30000);
  })
  .catch(e => { console.error('Database connection/migration failed:', e.message); process.exit(1); });