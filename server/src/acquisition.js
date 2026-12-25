// Acquisition autopilot: LeadRescue finds, reviews and emails its own prospects until they sign up. Operator workspace only. Default OFF.
import { q, pool } from './db.js';
import { sendMail } from './mail.js';
import { escHtml } from './outreach.js';
import { fetchPublicHtml, findContact } from './web.js';
import { signToken, verifyToken } from './tokens.js';

const APP_URL = () => (process.env.APP_URL || 'https://leadrescue.nexusthecore.com').replace(/\/$/, '');
const PUBLIC = () => (process.env.API_PUBLIC_URL || APP_URL()).replace(/\/$/, '');
const FREEMAIL = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'me.com', 'live.com', 'msn.com', 'aol.com', 'proton.me', 'protonmail.com', 'yahoo.co.uk']);
const DEFAULTS = { niches: [], locations: [], daily_discover: 10, daily_send_cap: 15, min_fit: 55, sender_name: '', postal_address: '', reply_to: '', send_hour_start: 6, send_hour_end: 15, cursor: 0, import_basis: '' };
const STOP_STAGES = ['replied', 'meeting', 'proposal', 'won', 'lost'];

// ---- Operator identity (the person whose workspace runs the autopilot) ----
let cachedFirstUserId = null;
export async function refreshOperator() { cachedFirstUserId = (await q('SELECT min(id) AS id FROM users')).rows[0]?.id ?? null; }
const envOperators = () => new Set(String(process.env.OPERATOR_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
export function isOperatorUser(u) {
  const env = envOperators();
  return Boolean(u && (env.size ? env.has(String(u.email).toLowerCase()) : u.id === cachedFirstUserId));
}
export function operatorOnly(req, res, next) { return isOperatorUser(req.user) ? next() : res.status(403).json({ error: 'This area is only available to the LeadRescue operator.' }); }
async function operatorWorkspaceId() {
  const env = [...envOperators()];
  const { rows } = env.length
    ? await q('SELECT w.id FROM workspaces w JOIN users u ON u.id=w.owner_user_id WHERE lower(u.email)=ANY($1) ORDER BY w.id LIMIT 1', [env])
    : await q('SELECT w.id FROM workspaces w WHERE w.owner_user_id=(SELECT min(id) FROM users) ORDER BY w.id LIMIT 1');
  return rows[0]?.id ?? null;
}

export async function getSettings(wsId) {
  const { rows } = await q('SELECT enabled,config,last_run_at,last_summary FROM acq_settings WHERE workspace_id=$1', [wsId]);
  return { enabled: Boolean(rows[0]?.enabled), last_run_at: rows[0]?.last_run_at || null, last_summary: rows[0]?.last_summary || null, config: { ...DEFAULTS, ...(rows[0]?.config || {}) } };
}
const patchConfig = (wsId, patch) => q(`INSERT INTO acq_settings(workspace_id,config) VALUES($1,$2::jsonb) ON CONFLICT (workspace_id) DO UPDATE SET config=acq_settings.config||$2::jsonb, updated_at=now()`, [wsId, JSON.stringify(patch)]);

// ---- Discovery (Google Places, if a key is configured) ----
export async function searchPlaces(textQuery, limit = 10) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw Object.assign(new Error('Business discovery is not configured yet. Add GOOGLE_MAPS_API_KEY to the backend environment.'), { status: 501 });
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.primaryType,places.googleMapsUri' },
    body: JSON.stringify({ textQuery, pageSize: limit }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(String(data.error?.message || 'Business search provider returned an error.').slice(0, 300)), { status: r.status === 429 ? 429 : 502 });
  return (data.places || []).map(p => ({ provider_id: p.id || '', company: p.displayName?.text || '', website: p.websiteUri || '', phone: p.nationalPhoneNumber || '', niche: String(p.primaryType || '').replace(/_/g, ' '), address: p.formattedAddress || '', maps_url: p.googleMapsUri || '' })).filter(p => p.company);
}
const hostOf = w => { try { return new URL(/^https?:/i.test(w) ? w : 'https://' + w).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

async function discoverTick(wsId, st, deps = {}) {
  const c = st.config, search = deps.searchPlaces || searchPlaces;
  if (!c.niches.length || !c.locations.length) return 0;
  const today = (await q(`SELECT count(*)::int AS n FROM sales_prospects WHERE workspace_id=$1 AND source='autopilot_places' AND created_at>=date_trunc('day', now() AT TIME ZONE 'utc')`, [wsId])).rows[0].n;
  const room = Math.min(c.daily_discover - today, 20);
  if (room <= 0) return 0;
  const combos = c.niches.flatMap(n => c.locations.map(l => `${n} in ${l}`));
  const query = combos[c.cursor % combos.length];
  await patchConfig(wsId, { cursor: (c.cursor + 1) % combos.length });
  let added = 0;
  for (const p of await search(query, room)) {
    const host = hostOf(p.website); if (!host) continue; // no website means nothing public to review or contact
    const dup = await q(`SELECT 1 FROM sales_prospects WHERE workspace_id=$1 AND (regexp_replace(regexp_replace(lower(website),'^https?://(www\\.)?',''),'/.*$','')=$2 OR lower(trim(company))=lower(trim($3))) LIMIT 1`, [wsId, host, p.company]);
    if (dup.rowCount) continue;
    await q(`INSERT INTO sales_prospects(workspace_id,company,website,phone,niche,source,notes,stage,auto_status) VALUES($1,$2,$3,$4,$5,'autopilot_places',$6,'researching','new')`,
      [wsId, p.company.slice(0, 160), `https://${host}`, p.phone.slice(0, 60), (p.niche || query).slice(0, 100), [p.address, p.maps_url && `Google Maps: ${p.maps_url}`].filter(Boolean).join('\n')]);
    added++;
  }
  return added;
}

// ---- Review a site and find one public business email ----
async function enrichTick(wsId, st, limit = 5, deps = {}) {
  const find = deps.findContact || findContact;
  const { rows } = await q(`SELECT id,website,source FROM sales_prospects WHERE workspace_id=$1 AND auto_status='new' AND website<>'' ORDER BY id LIMIT $2`, [wsId, limit]);
  let ready = 0;
  for (const p of rows) {
    const claim = await q(`UPDATE sales_prospects SET auto_status='enriching' WHERE id=$1 AND auto_status='new' RETURNING id`, [p.id]);
    if (!claim.rowCount) continue;
    let status = 'failed', fields = {};
    try {
      const c = await find(p.website);
      if (c?.blocked) status = 'robots_blocked';
      else if (!c) status = 'unreachable';
      else {
        const fit = c.review.fit_score;
        fields = { review: c.review, fit };
        if (!c.email) status = 'no_email';
        else if (fit < st.config.min_fit && p.source === 'autopilot_places') status = 'low_fit'; // prospects you imported yourself skip the fit filter
        else { status = 'ready'; fields.email = c.email; fields.source = c.source_url; ready++; }
      }
    } catch (e) { status = 'failed'; }
    const basis = fields.email ? `Business contact address published by the company on its own website (${fields.source}), found ${new Date().toISOString().slice(0, 10)}. B2B relevance: business with a public enquiry channel. Contact limited to a 3-message sequence with a one-click unsubscribe.` : '';
    await q(`UPDATE sales_prospects SET auto_status=$2, website_analysis=COALESCE($3::jsonb,website_analysis), fit_score=COALESCE($4,fit_score), analyzed_at=CASE WHEN $3::jsonb IS NULL THEN analyzed_at ELSE now() END,
      email=COALESCE($5,email), contact_source_url=COALESCE($6,contact_source_url), outreach_permission_basis=CASE WHEN $5::text IS NULL THEN outreach_permission_basis ELSE $7 END,
      stage=CASE WHEN $2='ready' THEN 'qualified' ELSE stage END, updated_at=now() WHERE id=$1`,
      [p.id, status, fields.review ? JSON.stringify(fields.review) : null, fields.fit ?? null, fields.email || null, fields.source || null, basis]);
  }
  return ready;
}

// ---- Sequence (3 emails, plain and specific) ----
export function buildSequence(p, c) {
  const first = p.contact_name ? p.contact_name.trim().split(/\s+/)[0] : `${p.company} team`;
  const gaps = (p.website_analysis?.potential_gaps || []).slice(0, 2).map(g => String(g).toLowerCase());
  const obs = gaps.length ? `An automated check of your homepage did not find: ${gaps.join(' and ')} (it may have missed them).` : `I wanted to ask how your team handles new enquiries after hours.`;
  const link = `${APP_URL()}/app/?ref=${signToken('p', p.id)}`;
  const who = c.sender_name;
  return [
    { step: 1, days: 0, subject: `Quick question about enquiries at ${p.company}`, body: `Hi ${first},\n\nI'm ${who} from LeadRescue. ${obs}\n\nLeadRescue drafts a reply to every new WhatsApp or email enquiry within seconds, in your tone, and you approve each message before it is sent. There is a free plan.\n\nYou can try it here: ${link}\n\nIf this is not relevant, reply "no" or use the unsubscribe link below and you won't hear from me again.\n\n${who}` },
    { step: 2, days: 4, subject: `Re: Quick question about enquiries at ${p.company}`, body: `Hi ${first},\n\nFollowing up once in case my note got buried. The free plan covers your first 10 leads, so you can see a real reply drafted for one of your own enquiries before deciding anything.\n\n${link}\n\n${who}` },
    { step: 3, days: 9, subject: `Closing the loop: ${p.company}`, body: `Hi ${first},\n\nThis is my last note. If slow replies to enquiries ever become a problem, ${link} takes about two minutes to set up.\n\nAll the best,\n${who}` },
  ];
}
export async function sequenceTick(wsId, st) {
  const { rows } = await q(`SELECT * FROM sales_prospects WHERE workspace_id=$1 AND auto_status='ready' AND stage='qualified' AND email<>'' AND outreach_opted_out_at IS NULL AND NOT EXISTS (SELECT 1 FROM sales_outreach_queue o WHERE o.prospect_id=sales_prospects.id) ORDER BY fit_score DESC NULLS LAST LIMIT 20`, [wsId]);
  for (const p of rows) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const s of buildSequence(p, st.config)) await client.query(`INSERT INTO sales_outreach_queue(workspace_id,prospect_id,channel,step_no,scheduled_at,subject,body) VALUES($1,$2,'email',$3,now()+($4||' days')::interval,$5,$6) ON CONFLICT DO NOTHING`, [wsId, p.id, s.step, String(s.days), s.subject, s.body]);
      await client.query(`UPDATE sales_prospects SET auto_status='sequenced' WHERE id=$1`, [p.id]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
  return rows.length;
}

// ---- Sending (caps, working hours, opt-out and stop rules enforced here, every time) ----
export function renderEmail(p, row, c) {
  const unsub = `${PUBLIC()}/u/${signToken('p', p.id)}`;
  const footer = `\n\n--\n${c.sender_name}, LeadRescue\n${c.postal_address}\nYou received this because your business email is published on your website. Unsubscribe: ${unsub}`;
  const text = row.body + footer;
  return { subject: row.subject, text, html: `<div style="white-space:pre-wrap;font-family:system-ui,sans-serif;font-size:14px">${escHtml(text).replace(unsub, `<a href="${unsub}">${unsub}</a>`)}</div>`,
    headers: { 'List-Unsubscribe': `<${unsub}>, <mailto:${c.reply_to}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
}
export async function sendTick(wsId, st, now = new Date()) {
  const c = st.config; const day = now.getUTCDay(), hour = now.getUTCHours();
  await q(`UPDATE sales_outreach_queue o SET status='cancelled',updated_at=now() FROM sales_prospects p WHERE p.id=o.prospect_id AND o.workspace_id=$1 AND o.status='scheduled' AND (p.outreach_opted_out_at IS NOT NULL OR p.stage=ANY($2))`, [wsId, STOP_STAGES]);
  if (day === 0 || day === 6 || hour < c.send_hour_start || hour >= c.send_hour_end) return 0;
  const sentToday = (await q(`SELECT count(*)::int AS n FROM sales_outreach_queue WHERE workspace_id=$1 AND status='sent' AND updated_at>=date_trunc('day', now() AT TIME ZONE 'utc')`, [wsId])).rows[0].n;
  const room = c.daily_send_cap - sentToday; if (room <= 0) return 0;
  const { rows } = await q(`SELECT o.*,p.company,p.email,p.id AS pid FROM sales_outreach_queue o JOIN sales_prospects p ON p.id=o.prospect_id
    WHERE o.workspace_id=$1 AND o.status='scheduled' AND o.channel='email' AND o.scheduled_at<=now() AND p.outreach_opted_out_at IS NULL AND p.stage IN ('qualified','contacted') AND p.email<>''
    ORDER BY o.step_no, o.scheduled_at LIMIT $2`, [wsId, room]);
  let sent = 0;
  for (const row of rows) {
    const claim = await q(`UPDATE sales_outreach_queue SET status='sent',updated_at=now() WHERE id=$1 AND status='scheduled' RETURNING id`, [row.id]);
    if (!claim.rowCount) continue;
    const p = { id: row.pid };
    const m = renderEmail(p, row, c);
    try {
      await sendMail(row.email, m.subject, m.html, m.text, { headers: m.headers, replyTo: c.reply_to });
      sent++;
      await q(`UPDATE sales_prospects SET stage=CASE WHEN stage='qualified' THEN 'contacted' ELSE stage END,last_contact_at=now(),updated_at=now() WHERE id=$1`, [row.pid]);
      await q(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body) VALUES($1,$2,'email',$3)`, [wsId, row.pid, `Auto-sent step ${row.step_no}: ${row.subject}`]);
    } catch (e) {
      await q(`UPDATE sales_outreach_queue SET status='skipped',updated_at=now() WHERE id=$1`, [row.id]);
      await q(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body) VALUES($1,$2,'note',$3)`, [wsId, row.pid, `Auto-send failed (step ${row.step_no}): ${String(e.message).slice(0, 200)}`]);
    }
  }
  return sent;
}

/** Pull prospects the operator imported or added by hand into the autopilot, so uploading a list is enough. */
export async function adoptTick(wsId, st) {
  const { rows } = await q(`SELECT id,email,website,stage,outreach_permission_basis AS basis FROM sales_prospects
    WHERE workspace_id=$1 AND source<>'autopilot_places' AND auto_status IN ('','needs_basis') AND outreach_opted_out_at IS NULL AND stage<>ALL($2) LIMIT 300`, [wsId, STOP_STAGES]);
  let ready = 0;
  for (const p of rows) {
    const hasEmail = /^\S+@\S+\.\S+$/.test(p.email || '');
    let basis = String(p.basis || '').trim(), status;
    if (p.stage === 'contacted') status = 'manual'; // someone already reached out by hand: do not double-contact
    else if (hasEmail) {
      if (!basis && st.config.import_basis) basis = `${st.config.import_basis} (applied ${new Date().toISOString().slice(0, 10)})`;
      status = basis ? 'ready' : 'needs_basis';
    } else status = p.website ? 'new' : 'no_contact';
    await q(`UPDATE sales_prospects SET auto_status=$2,outreach_permission_basis=$3,stage=CASE WHEN $2='ready' AND stage IN ('researching','new') THEN 'qualified' ELSE stage END,updated_at=now() WHERE id=$1`, [p.id, status, basis]);
    if (status === 'ready') ready++;
  }
  return ready;
}

export const settingsMissing = c => [!c.sender_name && 'sender name', !c.postal_address && 'postal address', !/^\S+@\S+\.\S+$/.test(c.reply_to || '') && 'reply-to email'].filter(Boolean);
/** Why autopilot can or cannot send at this moment. Shown to the operator so "nothing was sent" is never a mystery. */
export function sendGate(st, sentToday, now = new Date()) {
  const c = st.config, day = now.getUTCDay(), hour = now.getUTCHours();
  if (!st.enabled) return { ok: false, reason: 'Autopilot is switched off.' };
  if (!process.env.RESEND_API_KEY) return { ok: false, reason: 'Email sending is not configured on the server (RESEND_API_KEY).' };
  const missing = settingsMissing(c); if (missing.length) return { ok: false, reason: `Sender details missing: ${missing.join(', ')}.` };
  if (day === 0 || day === 6) return { ok: false, reason: 'Autopilot only sends on weekdays. It resumes Monday.' };
  if (hour < c.send_hour_start || hour >= c.send_hour_end) return { ok: false, reason: `Outside the sending window (${String(c.send_hour_start).padStart(2, '0')}:00-${String(c.send_hour_end).padStart(2, '0')}:00 UTC).` };
  if (sentToday >= c.daily_send_cap) return { ok: false, reason: `Daily cap of ${c.daily_send_cap} emails reached. It resumes tomorrow.` };
  return { ok: true, reason: 'Ready to send.' };
}

let running = false;
export async function runAcquisition({ force = false, now = new Date(), deps = {} } = {}) {
  if (running) return { skipped: 'already_running' };
  running = true;
  try {
    const wsId = await operatorWorkspaceId(); if (!wsId) return { skipped: 'no_operator_workspace' };
    const st = await getSettings(wsId);
    if (!st.enabled && !force) return { skipped: 'disabled' };
    const out = { discovered: 0, adopted: 0, ready: 0, sequenced: 0, sent: 0, notes: [] };
    if (!process.env.RESEND_API_KEY) out.notes.push('RESEND_API_KEY is missing, so nothing can be sent.');
    const missing = settingsMissing(st.config); if (missing.length) out.notes.push(`Sender details missing: ${missing.join(', ')}.`);
    if (!process.env.GOOGLE_MAPS_API_KEY && !deps.searchPlaces) out.notes.push('Automatic discovery is off (no GOOGLE_MAPS_API_KEY). Imported prospects are still contacted.');
    else if (!st.config.niches.length || !st.config.locations.length) out.notes.push('Add business types and locations to turn on automatic discovery.');
    else { try { out.discovered = await discoverTick(wsId, st, deps); } catch (e) { out.notes.push(`Discovery failed: ${e.message}`); } }
    out.adopted = await adoptTick(wsId, st);
    out.ready = await enrichTick(wsId, st, 5, deps);
    out.sequenced = await sequenceTick(wsId, st);
    out.sent = await sendTick(wsId, st, now);
    const sentToday = (await q(`SELECT count(*)::int AS n FROM sales_outreach_queue WHERE workspace_id=$1 AND status='sent' AND updated_at>=date_trunc('day', now() AT TIME ZONE 'utc')`, [wsId])).rows[0].n;
    const gate = sendGate(st, sentToday, now); if (!gate.ok && out.sent === 0) out.notes.push(gate.reason);
    await q('UPDATE acq_settings SET last_run_at=now(), last_summary=$2::jsonb WHERE workspace_id=$1', [wsId, JSON.stringify({ ...out, at: new Date().toISOString() })]);
    return out;
  } finally { running = false; }
}

export async function pipelineReport(wsId, st, now = new Date()) {
  const by = Object.fromEntries((await q(`SELECT COALESCE(NULLIF(auto_status,''),'unprocessed') AS s,count(*)::int AS n FROM sales_prospects WHERE workspace_id=$1 AND outreach_opted_out_at IS NULL AND stage<>ALL($2) GROUP BY 1`, [wsId, STOP_STAGES])).rows.map(r => [r.s, r.n]));
  const queue = (await q(`SELECT count(*) FILTER (WHERE status='scheduled' AND scheduled_at<=now())::int AS due_now, count(*) FILTER (WHERE status='scheduled' AND scheduled_at>now())::int AS later, count(*) FILTER (WHERE status='sent')::int AS sent_total FROM sales_outreach_queue WHERE workspace_id=$1 AND channel='email'`, [wsId])).rows[0];
  const sentToday = (await q(`SELECT count(*)::int AS n FROM sales_outreach_queue WHERE workspace_id=$1 AND status='sent' AND updated_at>=date_trunc('day', now() AT TIME ZONE 'utc')`, [wsId])).rows[0].n;
  const REASON = { needs_basis: 'No lawful-basis note. Add one on the prospect, or set a default under "Imported prospects" below.', no_contact: 'No email and no website, so there is nothing to contact.', no_email: 'No public email found on their website.', low_fit: 'Website scored below your minimum fit.', unreachable: 'Website could not be reached.', robots_blocked: 'Their robots.txt asks not to be crawled.', failed: 'Website review failed.', manual: 'Already contacted by hand, so autopilot leaves them alone.' };
  const blocked = (await q(`SELECT id,company,auto_status FROM sales_prospects WHERE workspace_id=$1 AND outreach_opted_out_at IS NULL AND stage<>ALL($2) AND auto_status=ANY($3) ORDER BY updated_at DESC LIMIT 10`, [wsId, STOP_STAGES, Object.keys(REASON)])).rows.map(r => ({ id: r.id, company: r.company, reason: REASON[r.auto_status] }));
  return { by_status: by, queue, sent_today: sentToday, gate: sendGate(st, sentToday, now), blocked };
}

// ---- Stop condition: a prospect who signs up is won, and all outreach to them stops ----
export async function convertSignup({ user, ref }) {
  const wsId = await operatorWorkspaceId(); if (!wsId) return null;
  const t = ref ? verifyToken(ref) : null;
  const domain = String(user.email).split('@')[1]?.toLowerCase() || '';
  const { rows } = await q(`SELECT id FROM sales_prospects WHERE workspace_id=$1 AND stage<>'won' AND (
      ($2::int IS NOT NULL AND id=$2) OR lower(email)=lower($3) OR ($4<>'' AND NOT ($4=ANY($5)) AND (lower(split_part(email,'@',2))=$4 OR regexp_replace(regexp_replace(lower(website),'^https?://(www\\.)?',''),'/.*$','')=$4))
    ) ORDER BY (id=$2) DESC NULLS LAST LIMIT 1`, [wsId, t?.kind === 'p' ? t.id : null, user.email, domain, [...FREEMAIL]]);
  if (!rows[0]) return null;
  const id = rows[0].id;
  await q(`UPDATE sales_prospects SET stage='won',won_at=now(),converted_user_id=$2,next_followup=NULL,updated_at=now() WHERE id=$1`, [id, user.id]);
  await q(`UPDATE sales_outreach_queue SET status='cancelled',updated_at=now() WHERE prospect_id=$1 AND status='scheduled'`, [id]);
  await q(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body) VALUES($1,$2,'stage_change','Signed up. Outreach stopped automatically.')`, [wsId, id]);
  return id;
}

const page = (title, msg) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)}</title><body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px"><h1 style="font-size:22px">${escHtml(title)}</h1><p>${escHtml(msg)}</p></body>`;
export async function handleUnsubscribe(token) {
  const t = verifyToken(token); if (!t) return false;
  if (t.kind === 'p') {
    await q(`UPDATE sales_prospects SET outreach_opted_out_at=COALESCE(outreach_opted_out_at,now()),next_followup=NULL,updated_at=now() WHERE id=$1`, [t.id]);
    await q(`UPDATE sales_outreach_queue SET status='cancelled',updated_at=now() WHERE prospect_id=$1 AND status='scheduled'`, [t.id]);
    return true;
  }
  if (t.kind === 'l') { await q('UPDATE users SET lifecycle_opt_out=true WHERE id=$1', [t.id]); return true; }
  return false;
}

export function mountAcquisition(app, { auth, wrap, bad }) {
  const unsub = wrap(async (req, res) => (await handleUnsubscribe(req.params.token))
    ? res.type('html').send(page('You are unsubscribed', 'You will not receive any more emails of this kind from us.'))
    : res.status(400).type('html').send(page('Link not valid', 'This unsubscribe link is invalid or has expired.')));
  app.get('/u/:token', unsub); app.post('/u/:token', unsub);

  app.get('/api/acquisition', auth, operatorOnly, wrap(async (req, res) => {
    const wsId = req.workspaceId, st = await getSettings(wsId);
    const s = (await q(`SELECT
      count(*) FILTER (WHERE source='autopilot_places')::int AS discovered,
      count(*) FILTER (WHERE auto_status IN ('new','enriching'))::int AS reviewing,
      count(*) FILTER (WHERE auto_status IN ('ready','sequenced'))::int AS qualified,
      count(*) FILTER (WHERE auto_status='no_email')::int AS no_email,
      count(*) FILTER (WHERE auto_status='low_fit')::int AS low_fit,
      count(*) FILTER (WHERE stage='contacted')::int AS contacted,
      count(*) FILTER (WHERE stage='replied')::int AS replied,
      count(*) FILTER (WHERE converted_user_id IS NOT NULL)::int AS signed_up,
      count(*) FILTER (WHERE converted_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM workspaces w JOIN message_logs m ON m.workspace_id=w.id AND m.status='sent' WHERE w.owner_user_id=converted_user_id))::int AS activated,
      count(*) FILTER (WHERE outreach_opted_out_at IS NOT NULL)::int AS opted_out
      FROM sales_prospects WHERE workspace_id=$1`, [wsId])).rows[0];
    const report = await pipelineReport(wsId, st);
    res.json({ ...st, stats: { ...s, sent_today: report.sent_today }, report, ready: { email: Boolean(process.env.RESEND_API_KEY), discovery: Boolean(process.env.GOOGLE_MAPS_API_KEY), cron: Boolean(process.env.CRON_SECRET) } });
  }));
  app.put('/api/acquisition/settings', auth, operatorOnly, wrap(async (req, res) => {
    const b = req.body || {}, list = v => (Array.isArray(v) ? v : String(v || '').split('\n')).map(x => String(x).trim()).filter(Boolean).slice(0, 20);
    const n = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Number.isFinite(Math.floor(Number(v))) && v !== '' && v != null ? Math.floor(Number(v)) : d));
    const config = { niches: list(b.niches), locations: list(b.locations), daily_discover: n(b.daily_discover, 1, 50, 10), daily_send_cap: n(b.daily_send_cap, 1, 50, 15), min_fit: n(b.min_fit, 20, 95, 55),
      send_hour_start: n(b.send_hour_start, 0, 23, 6), send_hour_end: n(b.send_hour_end, 1, 24, 15), import_basis: String(b.import_basis || '').trim().slice(0, 400),
      sender_name: String(b.sender_name || '').trim().slice(0, 80), postal_address: String(b.postal_address || '').trim().slice(0, 200), reply_to: String(b.reply_to || '').trim().toLowerCase().slice(0, 160) };
    if (config.send_hour_end <= config.send_hour_start) return bad(res, 'The sending window must end after it starts.');
    const enabled = Boolean(b.enabled);
    if (enabled) {
      const missing = [...settingsMissing(config), !process.env.RESEND_API_KEY && 'RESEND_API_KEY on the server'].filter(Boolean);
      if (missing.length) return bad(res, `Before the autopilot can run you need: ${missing.join(', ')}.`, 409);
    }
    await q(`INSERT INTO acq_settings(workspace_id,enabled,config) VALUES($1,$2,$3::jsonb) ON CONFLICT (workspace_id) DO UPDATE SET enabled=$2, config=acq_settings.config||$3::jsonb, updated_at=now()`, [req.workspaceId, enabled, JSON.stringify(config)]);
    res.json(await getSettings(req.workspaceId));
  }));
  // "Send now" for a step in the Sales Pipeline queue: the same compliant email (identity, address, unsubscribe) the autopilot sends.
  app.post('/api/sales-outreach-queue/:id/send', auth, operatorOnly, wrap(async (req, res) => {
    const st = await getSettings(req.workspaceId), c = st.config;
    const missing = settingsMissing(c); if (missing.length) return bad(res, `Add your sender details in the Autopilot tab first: ${missing.join(', ')}.`, 409);
    if (!process.env.RESEND_API_KEY) return bad(res, 'Email sending is not configured on the server (RESEND_API_KEY).', 501);
    const claim = await q(`UPDATE sales_outreach_queue o SET status='sent',updated_at=now() FROM sales_prospects p
      WHERE o.id=$1 AND o.workspace_id=$2 AND o.status='scheduled' AND o.channel='email' AND p.id=o.prospect_id AND p.outreach_opted_out_at IS NULL AND p.email<>'' AND COALESCE(p.outreach_permission_basis,'')<>''
      RETURNING o.*,p.email AS to_email`, [req.params.id, req.workspaceId]);
    const row = claim.rows[0];
    if (!row) {
      const d = (await q(`SELECT o.status,o.channel,p.email,p.outreach_opted_out_at,p.outreach_permission_basis AS basis FROM sales_outreach_queue o JOIN sales_prospects p ON p.id=o.prospect_id WHERE o.id=$1 AND o.workspace_id=$2`, [req.params.id, req.workspaceId])).rows[0];
      const why = !d ? 'Scheduled outreach not found.' : d.status !== 'scheduled' ? 'This step is no longer scheduled.' : d.channel !== 'email' ? 'Only email steps can be sent from here.' : d.outreach_opted_out_at ? 'This prospect has opted out. Sending is blocked.' : !d.email ? 'This prospect has no email address.' : 'Record a lawful-basis note for this prospect first.';
      return bad(res, why, d ? 409 : 404);
    }
    const m = renderEmail({ id: row.prospect_id }, row, c);
    try { await sendMail(row.to_email, m.subject, m.html, m.text, { headers: m.headers, replyTo: c.reply_to }); }
    catch (e) { await q(`UPDATE sales_outreach_queue SET status='scheduled',updated_at=now() WHERE id=$1`, [row.id]); return bad(res, `Email provider error: ${String(e.message).slice(0, 200)}`, 502); }
    await q(`UPDATE sales_prospects SET stage=CASE WHEN stage IN ('researching','qualified') THEN 'contacted' ELSE stage END,last_contact_at=now(),updated_at=now() WHERE id=$1`, [row.prospect_id]);
    await q(`INSERT INTO sales_prospect_activities(workspace_id,prospect_id,kind,body) VALUES($1,$2,'email',$3)`, [req.workspaceId, row.prospect_id, `Sent step ${row.step_no} from the pipeline: ${row.subject}`]);
    res.json({ ok: true, sent_to: row.to_email });
  }));
  app.post('/api/acquisition/run', auth, operatorOnly, wrap(async (req, res) => res.json(await runAcquisition({ force: false }))));
}
