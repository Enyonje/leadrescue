// Business logic for every way a lead can arrive without anyone typing it in.
// Route parsing/signature checks live in ingest.js; everything here is plain async functions (unit-testable).
import { q } from './db.js';
import { EMAIL_RE, digits, channelFor } from './logic.js';
import { findLead, upsertLead, recordMessage, markLeadReplied, createDraft, normalizeContact, applyStatusChange } from './outreach.js';

const clip = (s, n) => String(s || '').trim().slice(0, n);
const firstOf = (...v) => v.find(x => x && String(x).trim()) || '';
const isMemberEmail = async (wsId, email) => !!(await q(`SELECT 1 FROM workspace_members wm JOIN users u ON u.id=wm.user_id WHERE wm.workspace_id=$1 AND lower(u.email)=lower($2) LIMIT 1`, [wsId, email])).rowCount;

/** Pick the best contact. forms/checkouts: email first (sends without a WhatsApp template); calls/WhatsApp: phone first. */
export const pickContact = ({ email, phone }, prefer = 'email') => {
  const e = EMAIL_RE.test(String(email || '').trim()) ? String(email).trim() : '';
  const p = digits(phone).length >= 8 ? String(phone).trim() : '';
  return prefer === 'phone' ? (p || e) : (e || p);
};

async function finish(ws, up, trigger, extra = {}) {
  if (up.limited) return { ok: false, reason: 'lead_limit', message: 'Plan lead limit reached. Upgrade to capture more leads.' };
  if (up.invalid) return { ok: false, reason: 'no_valid_contact' };
  const draft = await createDraft({ ws, lead: up.lead, trigger, ...extra });
  return { ok: true, lead_id: up.lead.id, created: up.created, draft };
}

/** Speed-to-lead: unanswered phone call -> instant WhatsApp check-in draft (auto-sent when rules allow). */
export async function processMissedCall(ws, p) {
  // Telephony providers report different things (Twilio: DialCallStatus/CallStatus). No status at all = treat as missed.
  const status = String(firstOf(p.DialCallStatus, p.CallStatus, p.status, p.call_status)).toLowerCase();
  if (status && !['no-answer', 'no_answer', 'busy', 'canceled', 'cancelled', 'failed', 'missed', 'unanswered', 'voicemail'].includes(status)) {
    return { ok: true, ignored: 'call_was_answered' };
  }
  const from = firstOf(p.from, p.From, p.caller, p.caller_id, p.phone);
  const at = firstOf(p.called_at, p.Timestamp, p.timestamp) || new Date().toISOString();
  const when = new Date(at); const iso = Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString();
  const contact = normalizeContact(from);
  const up = await upsertLead(ws, { contact, name: clip(firstOf(p.name, p.CallerName, p.caller_name), 120) || `Missed call ${contact}`, source: 'missed_call', received_at: iso,
    notes: `Missed call at ${iso.slice(0, 16).replace('T', ' ')} UTC`, context: { missed_call: { at: iso } } });
  return finish(ws, up, 'missed_call', { channel: 'whatsapp' });
}

const alt = (email, phone, contact) => (channelFor(contact) === 'email' && digits(phone).length >= 8 ? { alt_phone: normalizeContact(phone) } : {});

export async function processForm(ws, p) {
  const email = firstOf(p.email, p.Email, p.e_mail), phone = firstOf(p.phone, p.Phone, p.phone_number, p.mobile, p.tel);
  const contact = pickContact({ email, phone });
  const name = clip(firstOf(p.name, p.full_name, p.fullname, [p.first_name, p.last_name].filter(Boolean).join(' ')), 120);
  const message = clip(firstOf(p.message, p.comments, p.comment, p.enquiry, p.inquiry, p.details), 1000);
  const up = await upsertLead(ws, { contact, name: name || 'Web enquiry', value: Number(p.value) || 0, source: p.source ? clip(p.source, 40) : 'web_form',
    notes: message ? `Web form: ${message}` : 'Web form enquiry', context: { ...alt(email, phone, contact), form: { message, page: clip(p.page || p.url, 300) } } });
  if (up.lead && message) await recordMessage({ workspaceId: ws.id, leadId: up.lead.id, direction: 'in', channel: channelFor(contact) || 'email', body: message });
  return finish(ws, up, 'web_form');
}

/**
 * A message arrived from a lead (WhatsApp webhook, forwarded email).
 * - From someone we already messaged  -> it's a REPLY: stop automations, log attribution.
 * - Otherwise                          -> new enquiry: capture the lead and draft an instant answer.
 */
export async function processInbound(ws, { channel, contact, name, body, subject = null, providerId = null, source }) {
  contact = normalizeContact(contact);
  if (!channelFor(contact)) return { ok: false, reason: 'no_valid_contact' };
  let lead = await findLead(ws.id, contact);
  const hadOutbound = lead && (lead.followed || lead.rescue_sent_at || (await q("SELECT 1 FROM lead_messages WHERE lead_id=$1 AND direction='out' LIMIT 1", [lead.id])).rowCount > 0);
  if (lead && hadOutbound) {
    const fresh = await recordMessage({ workspaceId: ws.id, leadId: lead.id, direction: 'in', channel, subject, body, providerId });
    if (!fresh) return { ok: true, duplicate: true };
    const wasReplied = !!lead.replied_at;
    await q("UPDATE leads SET last_contact=CURRENT_DATE,status=CASE WHEN status='lost' THEN 'contacted' ELSE status END WHERE id=$1", [lead.id]);
    if (!wasReplied) await markLeadReplied(ws.id, lead.id);
    return { ok: true, lead_id: lead.id, kind: wasReplied ? 'conversation' : 'reply' };
  }
  const up = await upsertLead(ws, { contact, name: clip(name, 120) || `Unknown ${contact}`, source, notes: clip(body, 500) ? `Inbound ${channel}: ${clip(body, 500)}` : '', context: { form: { message: clip(body, 1000) } } });
  if (up.limited || up.invalid) return finish(ws, up, 'x');
  const fresh = await recordMessage({ workspaceId: ws.id, leadId: up.lead.id, direction: 'in', channel, subject, body, providerId });
  if (!fresh) return { ok: true, duplicate: true };
  lead = up.lead;
  if (lead.replied_at) return { ok: true, lead_id: lead.id, kind: 'conversation' };
  const draft = await createDraft({ ws, lead, trigger: channel === 'whatsapp' ? 'whatsapp_inbound' : 'email_inbound', channel });
  return { ok: true, lead_id: lead.id, created: up.created, kind: 'new_enquiry', draft };
}

/** BCC / forwarded copy of an email the team SENT: resets the stale clock without any copy-paste. */
export async function processLoggedOutbound(ws, { contact, name, body, subject }) {
  contact = normalizeContact(contact);
  if (!channelFor(contact)) return { ok: false, reason: 'no_valid_contact' };
  const up = await upsertLead(ws, { contact, name: clip(name, 120) || contact, status: 'contacted', source: 'email_bcc', notes: '' });
  if (up.limited || up.invalid) return finish(ws, up, 'x');
  await recordMessage({ workspaceId: ws.id, leadId: up.lead.id, direction: 'out', channel: 'email', subject, body });
  await q("UPDATE leads SET last_contact=CURRENT_DATE,followed=true,first_response_at=COALESCE(first_response_at,now()) WHERE id=$1", [up.lead.id]);
  return { ok: true, lead_id: up.lead.id, kind: 'logged_outbound' };
}

/** Normalise the very different inbound-email webhook shapes (generic, Resend, Postmark, Mailgun, SendGrid). */
export function normalizeEmailPayload(b = {}) {
  const d = b.data && typeof b.data === 'object' ? b.data : b;
  const parseAddr = v => {
    if (!v) return { email: '', name: '' };
    const x = Array.isArray(v) ? v[0] : v;
    if (typeof x === 'object') return { email: x.Email || x.email || x.address || '', name: x.Name || x.name || '' };
    const m = String(x).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    return m ? { name: m[1].trim(), email: m[2].trim() } : { email: String(x).trim(), name: '' };
  };
  const from = parseAddr(d.FromFull || d.from || d.sender || d.From);
  const to = parseAddr(d.ToFull?.[0] || d.to || d.recipient || d.To);
  const text = firstOf(d.text, d.TextBody, d['body-plain'], d.body, d.StrippedTextReply, typeof d.html === 'string' ? d.html.replace(/<[^>]+>/g, ' ') : '');
  return { from, to, subject: clip(firstOf(d.subject, d.Subject), 180), body: clip(text, 5000), id: firstOf(d.message_id, d.MessageID, d['Message-Id'], d.email_id, d.id) || null, direction: d.direction };
}

export async function processEmail(ws, payload) {
  const m = normalizeEmailPayload(payload);
  if (!EMAIL_RE.test(m.from.email)) return { ok: false, reason: 'no_valid_sender' };
  if (!m.body && !m.subject) return { ok: false, reason: 'empty_message' };
  const fromIsTeam = m.direction === 'out' || (m.direction !== 'in' && await isMemberEmail(ws.id, m.from.email));
  if (fromIsTeam) {
    if (!EMAIL_RE.test(m.to.email)) return { ok: false, reason: 'no_valid_recipient' };
    return processLoggedOutbound(ws, { contact: m.to.email, name: m.to.name, body: m.body || m.subject, subject: m.subject });
  }
  return processInbound(ws, { channel: 'email', contact: m.from.email, name: m.from.name, body: m.body || m.subject, subject: m.subject, providerId: m.id ? `email:${m.id}` : null, source: 'email_inbound' });
}

/** Meta WhatsApp Cloud API webhook body -> processInbound for each text message. */
export async function processWhatsAppWebhook(ws, body) {
  const out = [];
  for (const entry of body?.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {}; const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));
    for (const m of v.messages || []) {
      const text = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || (m.type && m.type !== 'text' ? `[${m.type} message]` : '');
      if (!text) continue;
      out.push(await processInbound(ws, { channel: 'whatsapp', contact: `+${digits(m.from)}`, name: names[m.from], body: text, providerId: m.id ? `wa:${m.id}` : null, source: 'whatsapp_inbound' }));
    }
  }
  return out;
}

/** Shopify checkouts/create|update -> abandoned-cart rescue (held back so we never interrupt a live checkout). */
export async function processShopifyCheckout(ws, p, { delayMinutes = 60 } = {}) {
  if (p.completed_at) return { ok: true, ignored: 'checkout_completed' };
  const cust = p.customer || {};
  const contact = pickContact({ email: firstOf(p.email, cust.email), phone: firstOf(p.phone, cust.phone, p.billing_address?.phone, p.shipping_address?.phone) });
  const name = firstOf([cust.first_name, cust.last_name].filter(Boolean).join(' '), p.billing_address?.name, p.shipping_address?.name);
  const items = (p.line_items || []).map(i => `${i.quantity > 1 ? i.quantity + '× ' : ''}${i.title || i.name}`).filter(Boolean);
  if (!contact || !items.length) return { ok: true, ignored: 'no_contact_or_items' };
  const token = String(firstOf(p.token, p.id));
  const total = Number(p.total_price || p.subtotal_price) || 0;
  const existing = await findLead(ws.id, contact);
  const alreadyHandled = existing?.context?.cart?.token === token && existing.context.cart.drafted;
  const up = await upsertLead(ws, { contact, name: clip(name, 120) || 'Online shopper', value: total, source: 'shopify', external_id: token, received_at: p.created_at,
    notes: `Abandoned checkout: ${items.slice(0, 3).join(', ')}`, context: { ...alt(firstOf(p.email, cust.email), firstOf(p.phone, cust.phone, p.billing_address?.phone, p.shipping_address?.phone), contact), cart: { token, items, total, currency: p.presentment_currency || p.currency || 'USD', url: p.abandoned_checkout_url || '', drafted: !!alreadyHandled } } });
  if (alreadyHandled || up.limited || up.invalid) return alreadyHandled ? { ok: true, lead_id: up.lead?.id, ignored: 'already_drafted' } : finish(ws, up, 'x');
  const out = await finish(ws, up, 'abandoned_checkout', { sendAfter: new Date(Date.now() + delayMinutes * 60000).toISOString() });
  if (out.draft?.draft_id) await q(`UPDATE leads SET context=jsonb_set(context,'{cart,drafted}','true') WHERE id=$1`, [up.lead.id]);
  return out;
}

/** Shopify orders/create|paid -> close the loop: mark the matching lead won so recovered revenue is real, not estimated. */
export async function processShopifyOrder(ws, p) {
  const cust = p.customer || {};
  const token = String(firstOf(p.checkout_token, p.token));
  let lead = token ? (await q('SELECT * FROM leads WHERE workspace_id=$1 AND external_id=$2 LIMIT 1', [ws.id, token])).rows[0] : null;
  if (!lead) lead = await findLead(ws.id, firstOf(p.email, cust.email)) || await findLead(ws.id, firstOf(p.phone, cust.phone));
  if (!lead || ['won'].includes(lead.status)) return { ok: true, ignored: 'no_matching_open_lead' };
  const total = Number(p.total_price || p.current_total_price) || Number(lead.value) || 0;
  await q("UPDATE leads SET status='won',value=$3 WHERE id=$1 AND workspace_id=$2", [lead.id, ws.id, total]);
  await applyStatusChange(ws.id, lead.id, lead.status, 'won');
  await q(`UPDATE outreach_drafts SET status='cancelled',error='Order completed',updated_at=now() WHERE lead_id=$1 AND status IN ('draft','scheduled')`, [lead.id]);
  await q(`UPDATE scheduled_messages SET status='cancelled',error='Order completed' WHERE lead_id=$1 AND status='pending'`, [lead.id]);
  return { ok: true, lead_id: lead.id, kind: 'won', value: total };
}

/** Meta Lead Ads: Graph `field_data` array -> lead + instant reply. */
export async function processMetaLead(ws, lead) {
  const f = Object.fromEntries((lead.field_data || []).map(x => [String(x.name).toLowerCase(), (x.values || [])[0]]));
  const contact = pickContact({ email: f.email, phone: firstOf(f.phone_number, f.phone, f.whatsapp_number) });
  const name = firstOf(f.full_name, [f.first_name, f.last_name].filter(Boolean).join(' '));
  const extras = Object.entries(f).filter(([k]) => !['email', 'phone_number', 'phone', 'full_name', 'first_name', 'last_name'].includes(k)).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('; ');
  const up = await upsertLead(ws, { contact, name: clip(name, 120) || 'Lead ad contact', source: 'meta_lead_ads', external_id: lead.id ? `meta:${lead.id}` : null, received_at: lead.created_time,
    notes: extras ? `Lead ad answers: ${clip(extras, 400)}` : 'Meta lead ad', context: { ...alt(f.email, firstOf(f.phone_number, f.phone, f.whatsapp_number), contact), form: { message: clip(extras, 400) } } });
  return finish(ws, up, 'meta_lead_ad');
}

/** Import stalled open deals from a CRM as leads, with the deal stage attached as context. */
export async function importCrmDeals(ws, deals) {
  let imported = 0, skipped = 0, queued = 0;
  for (const d of deals) {
    const dupe = (await q('SELECT 1 FROM leads WHERE workspace_id=$1 AND external_id=$2', [ws.id, d.external_id])).rowCount;
    if (dupe) { skipped++; continue; }
    const up = await upsertLead(ws, { contact: d.contact, name: d.name, value: d.value, source: d.deal.source, external_id: d.external_id, last_contact: /^\d{4}-\d{2}-\d{2}$/.test(d.last_contact) ? d.last_contact : null,
      touch: false, notes: `${d.deal.source} deal: ${d.deal.title} (${d.deal.stage})`, context: { deal: d.deal, crm_checked_at: new Date().toISOString() } });
    if (!up.lead) { skipped++; continue; }
    if (!up.created) { skipped++; continue; }
    imported++;
    const r = await createDraft({ ws, lead: up.lead, trigger: 'crm_stalled_deal' });
    if (r.draft_id) queued++;
  }
  return { imported, skipped, queued };
}
