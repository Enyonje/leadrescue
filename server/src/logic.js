export const PLAN_LIMITS = { free: 10, payg: 200, starter: 100, growth: 500, pro: 2500, business: 2500, agency: 2500 };
// Monthly list price (USD) per plan, used only for the ROI multiple on the dashboard.
export const PLAN_PRICES = { free: 0, payg: 0, starter: 9, growth: 29, pro: 79, business: 49, agency: 199 };
export const STATUSES = ['new', 'contacted', 'quote sent', 'meeting booked', 'won', 'lost'];
export const daysSince = d => Math.max(0, Math.floor((Date.now() - new Date(d)) / 864e5));
export const isOpen = l => l.status !== 'won' && l.status !== 'lost';
export const isStale = l => isOpen(l) && daysSince(l.last_contact) >= 3;

export const EMAIL_RE = /^\S+@\S+\.\S+$/;
export const digits = s => String(s || '').replace(/\D/g, '');
export const channelFor = contact => {
  const c = String(contact || '').trim();
  if (EMAIL_RE.test(c)) return 'email';
  return digits(c).length >= 8 ? 'whatsapp' : null;
};

export function score(l) {
  let s = 30;
  const v = Number(l.value) || 0;
  s += v >= 1000 ? 25 : v >= 300 ? 15 : v > 0 ? 5 : 0;
  s += l.status === 'quote sent' ? 20 : l.status === 'meeting booked' ? 20 : l.status === 'contacted' ? 10 : 0;
  const d = daysSince(l.last_contact);
  s += d <= 3 ? 15 : d > 14 ? -10 : 0;
  s += (l.notes || '').length > 30 ? 10 : 0;
  return Math.max(0, Math.min(100, s));
}

export const decorate = l => ({ ...l, score: score(l), stale: isStale(l), days_silent: daysSince(l.last_contact), channel: channelFor(l.contact) });

const money = (n, cur = 'USD') => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(n) || 0); } catch { return `${cur} ${Math.round(Number(n) || 0)}`; } };
const snippet = (s, n = 70) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, '') + '…'; };

/** Plain-language facts about a lead that a draft may safely reference. ctx = { thread, deal, cart, form, booking_url } */
export function contextFacts(l, ctx = {}) {
  const facts = [];
  const c = { ...(l.context || {}), ...ctx };
  if (c.cart?.items?.length) facts.push(`Left a cart with ${c.cart.items.slice(0, 3).join(', ')}${c.cart.items.length > 3 ? ' and more' : ''}${c.cart.total ? ` (total ${money(c.cart.total, c.cart.currency)})` : ''}.`);
  if (c.deal?.stage) facts.push(`CRM deal "${c.deal.title || 'Open deal'}" is at stage "${c.deal.stage}"${c.deal.amount ? ` worth ${money(c.deal.amount, c.deal.currency)}` : ''}.`);
  if (c.form?.message) facts.push(`Their enquiry said: "${snippet(c.form.message, 160)}"`);
  if (c.missed_call) facts.push('They called and nobody picked up.');
  const thread = (ctx.thread || []).slice(-5);
  if (thread.length) facts.push('Recent messages (oldest first): ' + thread.map(m => `${m.direction === 'in' ? 'THEM' : 'US'}: ${snippet(m.body, 140)}`).join(' | '));
  return facts;
}

export function templateMessage(l, biz, channel, ctx = {}) {
  const first = (l.name || 'there').split(' ')[0];
  const quote = l.status === 'quote sent';
  const d = daysSince(l.last_contact);
  const trigger = ctx.trigger || 'followup';
  const c = { ...(l.context || {}), ...ctx };
  const book = ctx.booking_url ? ` You can pick a time here: ${ctx.booking_url}` : '';
  const lastIn = [...(ctx.thread || [])].reverse().find(m => m.direction === 'in');
  const ref = l.notes ? ` about ${l.notes.slice(0, 60).replace(/\s+\S*$/, '')}` : '';
  let wa, subject, body;
  if (trigger === 'missed_call') {
    wa = `Hi ${first}, it's ${biz}. Sorry we missed your call! How can we help? Reply here and we'll get straight back to you.${book}`;
    subject = `Sorry we missed your call`;
    body = `Hi ${first},\n\nSorry we missed your call. Tell us what you need and we'll get straight back to you.${book}`;
  } else if (trigger === 'abandoned_checkout' && c.cart) {
    const items = c.cart.items?.slice(0, 2).join(' & ') || 'your order';
    const link = c.cart.url ? ` You can finish here: ${c.cart.url}` : '';
    wa = `Hi ${first}, it's ${biz} 👋 I noticed ${items} is still in your cart. Any questions I can answer before you check out?${link}`;
    subject = `Still thinking about ${items}?`;
    body = `Hi ${first},\n\nYou left ${items} in your cart. If you have any questions about sizing, delivery or payment, just reply and I'll help.${link}\n\nBest regards,\n${biz}`;
  } else if (trigger === 'web_form' || trigger === 'meta_lead_ad' || trigger === 'whatsapp_inbound' || trigger === 'email_inbound') {
    const what = c.form?.message ? ` about "${snippet(c.form.message, 60)}"` : lastIn ? ` about "${snippet(lastIn.body, 60)}"` : '';
    wa = `Hi ${first}, it's ${biz}. Thanks for reaching out${what}! I'm on it. Is there a time today that suits you for a quick chat?${book}`;
    subject = `Thanks for getting in touch`;
    body = `Hi ${first},\n\nThanks for reaching out${what}. I'm on it and will come back to you shortly. If it's easier to talk, just reply to this email.${book}\n\nBest regards,\n${biz}`;
  } else if (c.deal?.stage) {
    wa = `Hi ${first}, it's ${biz}. Checking in on where things stand with ${c.deal.title || 'your proposal'} (we're at "${c.deal.stage}"). Anything I can clear up so we can move forward?${book}`;
    subject = `Next step on ${c.deal.title || 'your proposal'}`;
    body = `Hi ${first},\n\nI wanted to check in on ${c.deal.title || 'your proposal'}. We're currently at "${c.deal.stage}". Is there anything I can clarify so we can move forward?${book}\n\nBest regards,\n${biz}`;
  } else if (lastIn && d >= 1) {
    wa = `Hi ${first}, it's ${biz}. Following up on your message ("${snippet(lastIn.body, 60)}"). Still keen to help. Shall we get this moving?${book}`;
    subject = `Following up on your message`;
    body = `Hi ${first},\n\nFollowing up on your message ("${snippet(lastIn.body, 80)}"). I'd still love to help. A short reply is all I need.${book}\n\nBest regards,\n${biz}`;
  } else if (quote) {
    wa = `Hi ${first}! It's ${biz}. Just checking you got the quote we sent ${d} days ago. Happy to adjust anything or answer questions. Shall we get you started this week?${book}`;
    subject = `Your quote from ${biz}`;
    body = `Hi ${first},\n\nI wanted to follow up on the quote we sent ${d} days ago. If anything needs changing (scope, timing or price), tell me and I'll update it quickly.\n\nWould you like to go ahead? I can lock in a start date this week.${book}\n\nBest regards,\n${biz}`;
  } else {
    wa = `Hi ${first}, it's ${biz} 👋 I'm following up on your enquiry${ref}. Is it still something you're looking for? I can help today.${book}`;
    subject = `Following up on your enquiry`;
    body = `Hi ${first},\n\nThanks for getting in touch${ref}. I realise I haven't followed up properly, and I'd like to fix that. Are you still interested? A short reply is all I need to get things moving.${book}\n\nBest regards,\n${biz}`;
  }
  return channel === 'whatsapp' ? wa : `Subject: ${subject}\n\n${body}`;
}

// Uses any OpenAI-compatible API if AI_API_KEY is set; otherwise (or on error) falls back to templates.
export async function aiMessage(l, biz, channel, tone = 'Friendly, professional and concise', ctx = {}) {
  const { AI_API_KEY, AI_API_URL, AI_MODEL } = process.env;
  if (!AI_API_KEY) return { text: templateMessage(l, biz, channel, ctx), source: 'template' };
  try {
    const facts = contextFacts(l, ctx);
    const prompt = `Write a short ${channel === 'whatsapp' ? 'WhatsApp message' : 'sales email (include a Subject line)'} from "${biz}" to a prospect. Brand voice: ${String(tone || 'Friendly and professional').slice(0, 300)}.
Situation: ${ctx.trigger && ctx.trigger !== 'followup' ? ctx.trigger.replace(/_/g, ' ') : 'follow-up on a silent lead'}.
Prospect: ${l.name}. Status: ${l.status}. Days since last contact: ${daysSince(l.last_contact)}. Potential value: $${l.value}. Notes: ${l.notes || 'none'}.
${facts.length ? 'Known context (the ONLY facts you may reference):\n- ' + facts.join('\n- ') : ''}
${ctx.booking_url ? `Booking link to include: ${ctx.booking_url}` : ''}
Rules: reference the specific context above so it does not read like a generic bump. Never invent prices, discounts, availability, delivery dates or promises. End with one clear, easy next step. Output only the message.`;
    const r = await fetch(AI_API_URL || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AI_API_KEY}` },
      body: JSON.stringify({ model: AI_MODEL || 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 350 }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`AI ${r.status}`);
    const data = await r.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('empty');
    return { text, source: 'ai' };
  } catch (e) {
    console.warn('AI fallback:', e.message);
    return { text: templateMessage(l, biz, channel, ctx), source: 'template' };
  }
}

/** Split "Subject: ...\n\nbody" drafts. Handles real newlines only (the old demo path split on a literal backslash-n). */
export function splitDraft(text, channel) {
  let subject = null, body = String(text || '').trim();
  if (channel === 'email' && /^subject:/i.test(body)) {
    const lines = body.split(/\r?\n/);
    subject = lines.shift().replace(/^subject:\s*/i, '').trim().slice(0, 180);
    body = lines.join('\n').trim();
  }
  return { subject, body };
}

// ---------------- Tiered autonomy: confidence engine ----------------
const RISKY_DRAFT = /\b(discount|refund|guarantee|warranty|contract|legal|lawsuit|sue|penalt(y|ies)|free of charge|price match|% off|\d+\s?%)\b/i;
const SENSITIVE_LEAD = /\b(angry|complain\w*|scam|fraud|refund|chargeback|lawyer|legal|sue|cancel\w*|unsubscribe|stop messaging|harass\w*|report you)\b/i;
const ROUTINE_TRIGGERS = new Set(['missed_call', 'web_form', 'meta_lead_ad', 'whatsapp_inbound', 'email_inbound', 'abandoned_checkout']);

/**
 * Score how safe a draft is to send without a human. Pure function so it is unit-testable.
 * Returns { score 0-100, reasons: [{ok,text}], blockers: [string] }.
 * `blockers` are hard stops: they force the draft into the 1-click approval queue regardless of score.
 */
export function assessConfidence({ lead, draft, channel, trigger = 'manual', thread = [], workspace = {}, caps = {}, lastOutboundHoursAgo = null }) {
  const reasons = [], blockers = [];
  let s = 50;
  const add = (pts, ok, text) => { s += pts; reasons.push({ ok, text }); };
  const value = Number(lead.value) || 0;
  const max = Number(workspace.autosend_max_value ?? 500);
  const body = String(draft.body || '');

  if (ROUTINE_TRIGGERS.has(trigger)) add(20, true, 'Routine first-response situation');
  else if (lead.status === 'quote sent' || lead.status === 'meeting booked') add(-10, false, 'Active deal: a person should look at it');
  else add(8, true, 'Standard follow-up nudge');

  if (value <= max * 0.25) add(15, true, 'Low-value lead');
  else if (value <= max) add(5, true, 'Within your auto-send value limit');
  else blockers.push(`High-ticket lead (${value} is above your auto-send limit of ${max})`);

  const valid = channel === 'email' ? EMAIL_RE.test(String(lead.contact || '')) : digits(lead.contact).length >= 8 && digits(lead.contact).length <= 15;
  if (valid) add(10, true, `Valid ${channel === 'email' ? 'email address' : 'phone number'}`);
  else blockers.push(`No valid ${channel === 'email' ? 'email address' : 'phone number'} on file`);

  if (thread.length || lead.context?.cart || lead.context?.deal || lead.context?.form) add(5, true, 'Draft is grounded in real thread/deal context');
  if (draft.source === 'ai') add(2, true, 'AI-personalised');

  if (body.length <= 600) add(5, true, 'Short, simple message'); else if (body.length > 900) add(-15, false, 'Long message');
  if (RISKY_DRAFT.test(body)) { add(-25, false, 'Mentions pricing, discounts, guarantees or legal terms'); blockers.push('Draft makes a commercial commitment'); }
  if (SENSITIVE_LEAD.test(`${lead.notes || ''} ${thread.map(m => m.direction === 'in' ? m.body : '').join(' ')}`)) blockers.push('Lead notes/messages look like a complaint or dispute');
  if (lead.opted_out) blockers.push('Lead opted out');
  if (lead.replied_at) blockers.push('Lead already replied: a person should answer');
  if (['won', 'lost'].includes(lead.status)) blockers.push(`Lead is ${lead.status}`);
  if (lastOutboundHoursAgo !== null && lastOutboundHoursAgo < 12) blockers.push('We already messaged this lead in the last 12 hours');

  const waWindowOpen = trigger === 'whatsapp_inbound';
  if (channel === 'whatsapp' && !waWindowOpen && !caps.whatsapp_template) {
    add(-30, false, "WhatsApp only allows free-form text within 24h of the customer's last message; no approved template is configured");
  }
  if (channel === 'whatsapp' && !caps.whatsapp) blockers.push('WhatsApp sending is not connected');
  if (channel === 'email' && !caps.email) blockers.push('Email sending is not configured');
  if (workspace.plan === 'payg' && Number(workspace.credits) <= 0) blockers.push('Out of recovery credits');

  return { score: Math.max(0, Math.min(100, Math.round(s))), reasons, blockers };
}

export function autoSendDecision(assessment, workspace, autoSentToday = 0) {
  if (!workspace.autosend_enabled) return { send: false, why: 'Auto-send is off' };
  if (assessment.blockers.length) return { send: false, why: assessment.blockers[0] };
  if (assessment.score < Number(workspace.autosend_min_confidence ?? 85)) return { send: false, why: `Confidence ${assessment.score} is below your ${workspace.autosend_min_confidence ?? 85} threshold` };
  if (autoSentToday >= Number(workspace.autosend_daily_cap ?? 25)) return { send: false, why: 'Daily auto-send cap reached' };
  return { send: true, why: 'High confidence, routine, within your rules' };
}
