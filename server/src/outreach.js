import { q, pool } from './db.js';
import { sendMail, sendWhatsApp } from './mail.js';
import { getConnector, sendingCapabilities } from './connectors.js';
import { lookupDeal } from './crm.js';
import { PLAN_LIMITS, EMAIL_RE, digits, channelFor, daysSince, isStale, aiMessage, splitDraft, assessConfidence, autoSendDecision } from './logic.js';

export const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const htmlBody = body => `<div style="white-space:pre-wrap">${escHtml(body)}</div>`;
const OPEN_DRAFT = `('draft','processing','scheduled','failed')`;

export const getWorkspace = async id => (await q('SELECT * FROM workspaces WHERE id=$1', [id])).rows[0] || null;

export function normalizeContact(raw) {
  const c = String(raw || '').trim();
  if (EMAIL_RE.test(c)) return c.toLowerCase();
  const d = digits(c);
  return d.length >= 8 && d.length <= 15 ? `+${d}` : c;
}

export async function findLead(workspaceId, contact, client = pool) {
  const ch = channelFor(contact);
  if (!ch) return null;
  const { rows } = ch === 'email'
    ? await client.query('SELECT * FROM leads WHERE workspace_id=$1 AND lower(contact)=lower($2) ORDER BY id LIMIT 1', [workspaceId, contact])
    : await client.query(`SELECT * FROM leads WHERE workspace_id=$1 AND regexp_replace(contact,'\\D','','g')=$2 ORDER BY id LIMIT 1`, [workspaceId, digits(contact)]);
  return rows[0] || null;
}

/**
 * Create-or-update a lead keyed by contact. Serialised with an advisory lock so two webhooks for the same
 * person arriving together cannot create duplicates. Returns { lead, created, limited }.
 */
export async function upsertLead(ws, d) {
  const contact = normalizeContact(d.contact);
  if (!channelFor(contact)) return { lead: null, created: false, invalid: true };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`lead:${ws.id}:${channelFor(contact) === 'email' ? contact.toLowerCase() : digits(contact)}`]);
    let lead = await findLead(ws.id, contact, client), created = false;
    const ctxPatch = JSON.stringify(d.context || {});
    if (lead) {
      const reopen = lead.status === 'lost' && d.reopen !== false;
      const { rows } = await client.query(`UPDATE leads SET
          name=CASE WHEN $3<>'' AND (name='' OR name LIKE 'Missed call %' OR name LIKE 'Unknown %') THEN $3 ELSE name END,
          value=CASE WHEN $4::numeric>0 THEN $4::numeric ELSE value END,
          notes=CASE WHEN $5<>'' THEN left(notes || CASE WHEN notes='' THEN '' ELSE E'\\n' END || $5, 4000) ELSE notes END,
          last_contact=CASE WHEN $6::boolean THEN CURRENT_DATE ELSE last_contact END,
          status=CASE WHEN $7::boolean THEN 'new' ELSE status END,
          context=context || $8::jsonb, external_id=COALESCE($9, external_id)
        WHERE id=$1 AND workspace_id=$2 RETURNING *`,
        [lead.id, ws.id, String(d.name || '').slice(0, 120), Number(d.value) || 0, String(d.notes || '').slice(0, 1000), d.touch !== false, reopen, ctxPatch, d.external_id || null]);
      lead = rows[0];
    } else {
      const n = Number((await client.query('SELECT COUNT(*)::int AS n FROM leads WHERE workspace_id=$1', [ws.id])).rows[0].n);
      if (n >= (PLAN_LIMITS[ws.plan] ?? PLAN_LIMITS.free)) { await client.query('ROLLBACK'); return { lead: null, created: false, limited: true }; }
      const { rows } = await client.query(`INSERT INTO leads(user_id,workspace_id,name,contact,value,status,notes,last_contact,source,received_at,external_id,context)
        VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date,CURRENT_DATE),$9,COALESCE($10::timestamptz,now()),$11,$12::jsonb) RETURNING *`,
        [ws.owner_user_id, ws.id, String(d.name || 'Unknown contact').slice(0, 120), contact, Number(d.value) || 0, d.status || 'new', String(d.notes || '').slice(0, 4000),
          d.last_contact || null, d.source || 'manual', d.received_at || null, d.external_id || null, ctxPatch]);
      lead = rows[0]; created = true;
    }
    await client.query('COMMIT');
    return { lead, created };
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}

/** Append to the conversation thread. Returns false when the provider message id was already stored (webhook retry). */
export async function recordMessage({ workspaceId, leadId, direction, channel, subject = null, body, providerId = null }) {
  const r = await q(`INSERT INTO lead_messages(workspace_id,lead_id,direction,channel,subject,body,provider_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [workspaceId, leadId, direction, channel, subject, String(body || '').slice(0, 10000), providerId]);
  return r.rowCount > 0;
}

/** Revenue attribution: a milestone only counts if it happens AFTER a LeadRescue-assisted message (rescue_sent_at). */
export async function recordRecoveryEvent(leadId, kind) {
  await q(`INSERT INTO recovery_events(workspace_id,lead_id,kind,value,channel,hours_after_rescue)
    SELECT workspace_id,id,$2,CASE WHEN $2='won' THEN value ELSE 0 END,rescue_channel,EXTRACT(EPOCH FROM (now()-rescue_sent_at))/3600
    FROM leads WHERE id=$1 AND rescue_sent_at IS NOT NULL
    ON CONFLICT(lead_id,kind) DO UPDATE SET value=CASE WHEN recovery_events.kind='won' THEN EXCLUDED.value ELSE recovery_events.value END`, [leadId, kind]);
}

/** Apply a status change with all attribution side-effects. Returns the updated status flags. */
export async function applyStatusChange(workspaceId, leadId, prev, next) {
  if (prev === next) return;
  if (next === 'won') {
    await q(`UPDATE leads SET won_at=COALESCE(won_at,now()),recovered=(rescue_sent_at IS NOT NULL OR followed OR recovered) WHERE id=$1 AND workspace_id=$2`, [leadId, workspaceId]);
    await recordRecoveryEvent(leadId, 'won');
  } else if (prev === 'won') {
    await q('UPDATE leads SET won_at=NULL WHERE id=$1 AND workspace_id=$2', [leadId, workspaceId]);
    await q("DELETE FROM recovery_events WHERE lead_id=$1 AND kind='won'", [leadId]);
  }
  if (next === 'meeting booked') {
    await q('UPDATE leads SET booked_at=COALESCE(booked_at,now()) WHERE id=$1 AND workspace_id=$2', [leadId, workspaceId]);
    await recordRecoveryEvent(leadId, 'booked');
  }
}

export async function markLeadReplied(workspaceId, leadId) {
  const u = await q('UPDATE leads SET replied_at=COALESCE(replied_at,now()),followed=true,next_followup=NULL WHERE id=$1 AND workspace_id=$2 RETURNING id', [leadId, workspaceId]);
  if (!u.rowCount) return false;
  await q("UPDATE scheduled_messages SET status='cancelled',error='Cancelled because the lead replied' WHERE lead_id=$1 AND workspace_id=$2 AND status='pending'", [leadId, workspaceId]);
  await q("UPDATE outreach_drafts SET status='cancelled',error='Cancelled because the lead replied',updated_at=now() WHERE lead_id=$1 AND workspace_id=$2 AND status IN ('draft','scheduled')", [leadId, workspaceId]);
  await recordRecoveryEvent(leadId, 'replied');
  return true;
}

/** Stamp the attribution anchor when LeadRescue assists with a message (sent, or marked as sent manually). */
export const touchLeadAfterOutreach = (lead, channel) => q(`UPDATE leads SET last_contact=CURRENT_DATE,followed=true,next_followup=NULL,
    status=CASE WHEN status='new' THEN 'contacted' ELSE status END,
    first_response_at=COALESCE(first_response_at,now()),
    rescue_overdue_days=CASE WHEN rescue_sent_at IS NULL THEN $3 ELSE rescue_overdue_days END,
    rescue_channel=COALESCE(rescue_channel,$4),
    rescue_sent_at=COALESCE(rescue_sent_at,now())
  WHERE id=$1 AND workspace_id=$2`, [lead.id, lead.workspace_id, isStale(lead) ? daysSince(lead.last_contact) : 0, channel]);

/**
 * The single send path. Handles recovery-credit metering, provider call, audit log, thread log,
 * lead state and attribution anchor. Throws errors carrying .status for HTTP mapping.
 */
export async function sendAndLog({ workspaceId, lead, channel, recipient, subject = null, body, userId = null, inWindow = false }) {
  const ws = await getWorkspace(workspaceId);
  let charged = false;
  if (ws?.plan === 'payg') {
    const r = await q('UPDATE workspaces SET credits=credits-1 WHERE id=$1 AND credits>0 RETURNING credits', [workspaceId]);
    if (!r.rowCount) throw Object.assign(new Error('Out of recovery credits. Buy a credit pack in Pricing to keep sending.'), { status: 402, code: 'NO_CREDITS' });
    charged = true;
  }
  let result;
  try {
    if (channel === 'email') result = await sendMail(recipient, subject || 'Following up', htmlBody(body), body);
    else {
      const wa = await getConnector(workspaceId, 'whatsapp');
      result = await sendWhatsApp(recipient, body, { ...(wa || {}), in_window: inWindow });
    }
  } catch (e) {
    if (charged) await q('UPDATE workspaces SET credits=credits+1 WHERE id=$1', [workspaceId]).catch(() => {});
    await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,status,error) VALUES($1,$2,$3,$4,$5,$6,$7,'failed',$8)`,
      [workspaceId, lead.id, userId, channel, recipient || lead.contact, subject, body, String(e.message).slice(0, 1000)]).catch(() => {});
    e.logged = true; throw e;
  }
  await q(`INSERT INTO message_logs(workspace_id,lead_id,user_id,channel,recipient,subject,body,provider_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'sent')`,
    [workspaceId, lead.id, userId, channel, recipient, subject, body, result.id || null]);
  await recordMessage({ workspaceId, leadId: lead.id, direction: 'out', channel, subject, body, providerId: result.id || null });
  await touchLeadAfterOutreach({ ...lead, workspace_id: workspaceId }, channel);
  return result;
}

/** Day 1/3/7 automatic follow-up sequence (existing feature, now context-aware and using the workspace name). */
export async function queueFollowupSequence({ workspaceId, lead, userId, channel, recipient }) {
  const ws = await getWorkspace(workspaceId);
  if (!ws?.followup_sequence_enabled) return 0;
  const claimed = await q('INSERT INTO followup_sequence_runs(workspace_id,lead_id) VALUES($1,$2) ON CONFLICT(workspace_id,lead_id) DO NOTHING RETURNING id', [workspaceId, lead.id]);
  if (!claimed.rowCount) return 0;
  const ctx = await buildContext(lead, ws, { trigger: 'followup' });
  let count = 0;
  for (const day of [1, 3, 7]) {
    const draft = await aiMessage({ ...lead, last_contact: new Date().toISOString().slice(0, 10), notes: `Follow-up ${day} in the agreed follow-up sequence. Keep it fresh, concise and helpful. ${lead.notes || ''}` }, ws.name, channel, ws.ai_tone, ctx);
    const { subject, body } = splitDraft(draft.text, channel);
    await q(`INSERT INTO scheduled_messages(workspace_id,lead_id,user_id,channel,recipient,subject,body,scheduled_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8::text || ' days')::interval)`, [workspaceId, lead.id, userId, channel, recipient, subject, body, day]);
    count++;
  }
  return count;
}

// ---------------- Smart thread & deal context ----------------
export async function buildContext(lead, ws, { trigger = 'followup' } = {}) {
  const { rows } = await q('SELECT direction,channel,body,created_at FROM lead_messages WHERE lead_id=$1 ORDER BY created_at DESC LIMIT 5', [lead.id]);
  const ctx = { trigger, thread: rows.reverse(), booking_url: ws.booking_url || '', deal: lead.context?.deal || null };
  const checkedAt = lead.context?.crm_checked_at ? new Date(lead.context.crm_checked_at).getTime() : 0;
  if (EMAIL_RE.test(lead.contact || '') && Date.now() - checkedAt > 3600000) {
    const conns = { hubspot: await getConnector(ws.id, 'hubspot'), pipedrive: await getConnector(ws.id, 'pipedrive') };
    if (conns.hubspot || conns.pipedrive) {
      const deal = await lookupDeal(conns, lead.contact);
      ctx.deal = deal || ctx.deal;
      await q(`UPDATE leads SET context=context || $2::jsonb WHERE id=$1`, [lead.id, JSON.stringify({ crm_checked_at: new Date().toISOString(), ...(deal ? { deal } : {}) })]).catch(() => {});
    }
  }
  return ctx;
}

// ---------------- Drafting + tiered autonomy ----------------
const autoSentToday = async workspaceId => Number((await q(`SELECT COUNT(*)::int AS n FROM outreach_drafts WHERE workspace_id=$1 AND auto_sent AND sent_at>=date_trunc('day',now())`, [workspaceId])).rows[0].n);

/**
 * Draft a message for a lead, score its confidence and (if the workspace opted in and the rules allow)
 * send it immediately. Everything else lands in the 1-click approval queue with the reasons attached.
 */
export async function createDraft({ ws, lead, trigger = 'manual', userId = null, channel = null, sendAfter = null, noAuto = false }) {
  ws = ws.credits === undefined || ws.autosend_enabled === undefined ? await getWorkspace(ws.id) : ws;
  channel = channel || channelFor(lead.contact);
  if (!channel) return { skipped: 'no_contact' };
  if (lead.opted_out || lead.replied_at || ['won', 'lost'].includes(lead.status)) return { skipped: 'ineligible' };
  const ctx = await buildContext(lead, ws, { trigger });
  const ai = await aiMessage(lead, ws.name, channel, ws.ai_tone, ctx);
  const { subject, body } = splitDraft(ai.text, channel);
  const lastOut = (await q(`SELECT EXTRACT(EPOCH FROM (now()-max(created_at)))/3600 AS h FROM lead_messages WHERE lead_id=$1 AND direction='out'`, [lead.id])).rows[0].h;
  if (!['manual', 'followup'].includes(trigger) && lastOut !== null && Number(lastOut) < 0.17) return { skipped: 'recently_contacted' }; // webhook retries / double events
  const caps = await sendingCapabilities(ws.id);
  const assessment = assessConfidence({ lead, draft: { body, source: ai.source }, channel, trigger, thread: ctx.thread, workspace: ws, caps, lastOutboundHoursAgo: lastOut === null ? null : Number(lastOut) });
  const saved = await q(`INSERT INTO outreach_drafts(workspace_id,lead_id,user_id,channel,recipient,subject,body,confidence,confidence_reasons,blockers,trigger,ai_source,send_after)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT(workspace_id,lead_id,channel) WHERE status IN ${OPEN_DRAFT} DO UPDATE SET
      subject=EXCLUDED.subject,body=EXCLUDED.body,confidence=EXCLUDED.confidence,confidence_reasons=EXCLUDED.confidence_reasons,blockers=EXCLUDED.blockers,
      trigger=EXCLUDED.trigger,ai_source=EXCLUDED.ai_source,send_after=EXCLUDED.send_after,status='draft',error=NULL,created_at=now(),updated_at=now()
      WHERE outreach_drafts.status IN ('draft','failed') RETURNING id`,
    [ws.id, lead.id, userId || ws.owner_user_id, channel, lead.contact, subject, body, assessment.score, JSON.stringify(assessment.reasons), JSON.stringify(assessment.blockers), trigger, ai.source, sendAfter]);
  if (!saved.rowCount) return { skipped: 'open_draft' };
  const draftId = Number(saved.rows[0].id);
  const decision = autoSendDecision(assessment, ws, await autoSentToday(ws.id));
  let autoSent = false, error = null;
  if (decision.send && !sendAfter && !noAuto) {
    try { await deliverDraft(draftId, { workspaceId: ws.id, auto: true }); autoSent = true; } catch (e) { error = e.message; }
  }
  return { draft_id: draftId, confidence: assessment.score, blockers: assessment.blockers, auto_sent: autoSent, decision: decision.why, error };
}

/** Claim a draft, re-check lead eligibility, send it, and mark it sent. Used by user approval, batch approval and auto-send. */
export async function deliverDraft(draftId, { workspaceId, userId = null, auto = false }) {
  const claimed = await q(`UPDATE outreach_drafts SET status='processing',error=NULL,updated_at=now() WHERE id=$1 AND workspace_id=$2 AND status IN ('draft','failed') RETURNING *`, [draftId, workspaceId]);
  const draft = claimed.rows[0];
  if (!draft) throw Object.assign(new Error('Draft is not available to send.'), { status: 409 });
  const lead = (await q('SELECT * FROM leads WHERE id=$1 AND workspace_id=$2', [draft.lead_id, workspaceId])).rows[0];
  if (!lead || lead.opted_out || lead.replied_at || ['won', 'lost'].includes(lead.status)) {
    await q("UPDATE outreach_drafts SET status='cancelled',error='Lead is no longer eligible for outreach',updated_at=now() WHERE id=$1", [draft.id]);
    throw Object.assign(new Error('Lead has replied, opted out, or is no longer eligible.'), { status: 409 });
  }
  const inWindow = draft.trigger === 'whatsapp_inbound' && Date.now() - new Date(draft.created_at).getTime() < 23 * 3600000;
  try {
    const result = await sendAndLog({ workspaceId, lead, channel: draft.channel, recipient: draft.recipient, subject: draft.subject, body: draft.body, userId: userId || draft.user_id, inWindow });
    await q("UPDATE outreach_drafts SET status='sent',error=NULL,auto_sent=$2,sent_at=now(),updated_at=now() WHERE id=$1", [draft.id, auto]);
    let sequenceQueued = 0;
    try { sequenceQueued = await queueFollowupSequence({ workspaceId, lead, userId: draft.user_id, channel: draft.channel, recipient: draft.recipient }); } catch (e) { console.warn('Follow-up sequence could not be queued:', e.message); }
    return { ok: true, provider: result.provider, message_id: result.id || null, sequence_queued: sequenceQueued, auto_sent: auto };
  } catch (e) {
    const noCredit = e.code === 'NO_CREDITS';
    await q(`UPDATE outreach_drafts SET status=$3,error=$2,updated_at=now() WHERE id=$1`, [draft.id, String(e.message).slice(0, 1000), noCredit ? 'draft' : 'failed']);
    throw Object.assign(e, { status: e.status || 502 });
  }
}

/** Worker pass: send held high-confidence drafts (e.g. Shopify abandoned-cart drafts held back so we do not interrupt checkout). */
export async function autoSendDue() {
  const { rows } = await q(`SELECT d.id,d.workspace_id,d.confidence,d.blockers FROM outreach_drafts d JOIN workspaces w ON w.id=d.workspace_id
    WHERE d.status='draft' AND d.send_after IS NOT NULL AND d.send_after<=now() AND w.autosend_enabled ORDER BY d.send_after LIMIT 20`);
  let sent = 0;
  for (const d of rows) {
    const ws = await getWorkspace(d.workspace_id);
    const decision = autoSendDecision({ score: d.confidence ?? 0, blockers: d.blockers || [] }, ws, await autoSentToday(ws.id));
    if (!decision.send) { await q('UPDATE outreach_drafts SET send_after=NULL WHERE id=$1', [d.id]); continue; } // released to the approval queue
    try { await deliverDraft(d.id, { workspaceId: d.workspace_id, auto: true }); sent++; } catch (e) { console.warn('Auto-send failed:', e.message); }
  }
  return sent;
}

/**
 * Autopilot for cold leads (opt-in, separate switch): drafts nudges for leads that went quiet for 3+ days and lets the
 * confidence rules decide which send themselves. Capped per run and by the daily auto-send cap.
 */
export async function autopilotScan({ perWorkspace = 10 } = {}) {
  const { rows: wss } = await q('SELECT * FROM workspaces WHERE autosend_enabled AND autopilot_cold_enabled');
  let drafted = 0;
  for (const ws of wss) {
    const { rows: leads } = await q(`SELECT * FROM leads l WHERE l.workspace_id=$1 AND l.status NOT IN ('won','lost') AND NOT l.opted_out AND l.replied_at IS NULL
      AND l.last_contact <= CURRENT_DATE-3 AND l.contact<>''
      AND NOT EXISTS (SELECT 1 FROM outreach_drafts d WHERE d.lead_id=l.id AND d.status IN ('draft','processing','scheduled','failed'))
      AND NOT EXISTS (SELECT 1 FROM scheduled_messages s WHERE s.lead_id=l.id AND s.status IN ('pending','processing'))
      AND NOT EXISTS (SELECT 1 FROM lead_messages m WHERE m.lead_id=l.id AND m.direction='out' AND m.created_at>now()-interval '3 days')
      ORDER BY l.value DESC LIMIT $2`, [ws.id, perWorkspace]);
    for (const lead of leads) { const r = await createDraft({ ws, lead, trigger: 'followup' }); if (r.draft_id) drafted++; }
  }
  return drafted;
}

/**
 * Channel fallback: if an email rescue message got no reply within the workspace's window and the lead also gave a phone number,
 * draft a WhatsApp follow-up once. It goes through the normal confidence and blocker rules, so it auto-sends only when those allow it
 * (recent-contact and WhatsApp-template blockers usually send it to the one-tap approval queue instead).
 */
export async function fallbackScan({ perRun = 20 } = {}) {
  const { rows } = await q(`SELECT l.* FROM leads l JOIN workspaces w ON w.id=l.workspace_id
    WHERE w.fallback_enabled AND l.rescue_channel='email' AND l.rescue_sent_at IS NOT NULL
    AND l.rescue_sent_at < now()-make_interval(mins => w.fallback_minutes) AND l.rescue_sent_at > now()-interval '1 day'
    AND l.replied_at IS NULL AND NOT l.opted_out AND l.status NOT IN ('won','lost')
    AND COALESCE(l.context->>'alt_phone','')<>'' AND l.context->>'fallback_done' IS NULL ORDER BY l.rescue_sent_at LIMIT $1`, [perRun]);
  let made = 0;
  for (const lead of rows) {
    const claim = await q(`UPDATE leads SET context=jsonb_set(context,'{fallback_done}','true') WHERE id=$1 AND context->>'fallback_done' IS NULL RETURNING id`, [lead.id]);
    if (!claim.rowCount) continue;
    const ws = await getWorkspace(lead.workspace_id);
    const r = await createDraft({ ws, lead: { ...lead, contact: lead.context.alt_phone }, trigger: 'followup', channel: 'whatsapp' });
    if (r.draft_id) made++;
  }
  return made;
}
