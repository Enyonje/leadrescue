// Customer success autopilot: guide every signup to a first win, nudge automatically, and ask how it is going. No admin needed.
import { q } from './db.js';
import { sendMail } from './mail.js';
import { escHtml, getWorkspace } from './outreach.js';
import { processForm } from './intake.js';
import { signToken, verifyToken } from './tokens.js';

const APP_URL = () => (process.env.APP_URL || 'https://leadrescue.nexusthecore.com').replace(/\/$/, '');
const PUBLIC = () => (process.env.API_PUBLIC_URL || APP_URL()).replace(/\/$/, '');

/** One query gives every milestone for a user's first workspace. */
const MILESTONES = `SELECT DISTINCT ON (u.id) u.id,u.email,u.biz,u.created_at,u.lifecycle_opt_out,w.id AS wid,w.plan,w.autosend_enabled,
  EXISTS(SELECT 1 FROM leads l WHERE l.workspace_id=w.id AND l.source='activation_test') AS test_lead,
  EXISTS(SELECT 1 FROM leads l WHERE l.workspace_id=w.id AND COALESCE(l.source,'')<>'activation_test') AS real_lead,
  EXISTS(SELECT 1 FROM message_logs m WHERE m.workspace_id=w.id AND m.status='sent') AS sent_any,
  EXISTS(SELECT 1 FROM outreach_drafts d WHERE d.workspace_id=w.id AND d.status='draft') AS draft_waiting
  FROM users u JOIN workspaces w ON w.owner_user_id=u.id`;

export const stepsFor = m => [
  { key: 'account', label: 'Create your account', done: true },
  { key: 'test', label: 'Send yourself a test rescue', done: m.test_lead || m.real_lead, cta: { text: 'Send me a test rescue', action: 'test-lead' } },
  { key: 'approve', label: 'Approve your first reply', done: m.sent_any, cta: { text: 'Open Action Center', view: 'actions' } },
  { key: 'connect', label: 'Connect your first real lead source', done: m.real_lead, cta: { text: 'Connect a source', view: 'connect' } },
  { key: 'autonomy', label: 'Choose how much to automate', done: Boolean(m.autosend_enabled), cta: { text: 'Pick a preset', view: 'settings' } },
];

const EMAILS = {
  welcome: m => ({ subject: `Welcome to LeadRescue, ${m.biz}`, body: `Your account is ready. The fastest way to see the value is to send yourself a test rescue: it takes about a minute and you will receive a real reply drafted for a lead.\n\nStart here: ${APP_URL()}/app/` }),
  test_nudge: m => ({ subject: 'See LeadRescue reply to a lead in 60 seconds', body: `You have not tried a test rescue yet. Open the app and press "Send me a test rescue". A drafted reply will appear for you to approve, and it is delivered to your own inbox.\n\n${APP_URL()}/app/` }),
  approve_nudge: m => ({ subject: 'You have replies waiting for your approval', body: `LeadRescue has drafted replies that are waiting for you. Nothing is sent until you approve it, and it takes one tap.\n\n${APP_URL()}/app/` }),
  connect_nudge: m => ({ subject: 'Connect your first real lead source', body: `You have seen how a rescue works. The next step is connecting where your real enquiries arrive (a website form, missed calls, WhatsApp or email forwarding). Most people finish this in a few minutes.\n\n${APP_URL()}/app/` }),
  winback: m => ({ subject: 'Can I help you get set up?', body: `You signed up ${Math.floor((Date.now() - new Date(m.created_at)) / 864e5)} days ago and have not sent a rescue yet. If something was unclear or did not work, just reply to this email and tell us what got in the way.` }),
};
const fb = (uid, n) => `${PUBLIC()}/f/${signToken('f', uid)}/${n}`;
EMAILS.checkin = m => ({ subject: 'How is LeadRescue working for you?', body: `You have been using LeadRescue for a week. One click tells us how it is going (1 is poor, 5 is great):\n\n${[1, 2, 3, 4, 5].map(n => `${n}: ${fb(m.id, n)}`).join('\n')}\n\nReplies to this email reach a real person.` });

/** Which lifecycle email (if any) is due for this user right now. Each kind is sent at most once. */
export function dueKind(m, ageHours) {
  const order = [
    ['welcome', true],
    ['test_nudge', ageHours >= 24 && !m.test_lead && !m.real_lead],
    ['approve_nudge', ageHours >= 48 && (m.test_lead || m.real_lead) && !m.sent_any && m.draft_waiting],
    ['connect_nudge', ageHours >= 72 && !m.real_lead],
    ['checkin', ageHours >= 168 && m.sent_any],
    ['winback', ageHours >= 336 && !m.sent_any && !m.real_lead],
  ];
  return order.filter(([, ok]) => ok).map(([k]) => k);
}

export async function sendLifecycle(userId, kind, m = null) {
  m = m || (await q(`${MILESTONES} WHERE u.id=$1 ORDER BY u.id,w.id`, [userId])).rows[0];
  if (!m || m.lifecycle_opt_out) return { skipped: 'opted_out' };
  const claim = await q('INSERT INTO lifecycle_events(user_id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id', [m.id, kind]);
  if (!claim.rowCount) return { skipped: 'already_sent' };
  const e = EMAILS[kind](m);
  const unsub = `${PUBLIC()}/u/${signToken('l', m.id)}`;
  const text = `${e.body}\n\n--\nLeadRescue. Don't want these tips? Unsubscribe: ${unsub}`;
  try {
    await sendMail(m.email, e.subject, `<div style="white-space:pre-wrap;font-family:system-ui,sans-serif;font-size:14px">${escHtml(text)}</div>`, text, { headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
    return { sent: kind };
  } catch (err) {
    await q('DELETE FROM lifecycle_events WHERE user_id=$1 AND kind=$2', [m.id, kind]); // allow a retry on the next tick
    throw err;
  }
}

export async function lifecycleTick() {
  if (!process.env.RESEND_API_KEY) return 0;
  const { rows } = await q(`${MILESTONES} WHERE NOT u.lifecycle_opt_out AND u.created_at>now()-interval '60 days' ORDER BY u.id,w.id`);
  const done = new Set((await q('SELECT user_id||\':\'||kind AS k FROM lifecycle_events')).rows.map(r => r.k));
  let n = 0;
  for (const m of rows) {
    const age = (Date.now() - new Date(m.created_at)) / 36e5;
    const kind = dueKind(m, age).find(k => !done.has(`${m.id}:${k}`)); // at most one email per user per tick
    if (!kind) continue;
    try { if ((await sendLifecycle(m.id, kind, m)).sent) n++; } catch (e) { console.warn('Lifecycle email failed:', e.message); }
  }
  return n;
}

export function mountLifecycle(app, { auth, wrap, bad }) {
  app.get('/api/activation', auth, wrap(async (req, res) => {
    const m = (await q(`${MILESTONES} WHERE w.id=$1`, [req.workspaceId])).rows[0];
    const steps = stepsFor(m);
    res.json({ steps, done: steps.filter(s => s.done).length, total: steps.length, complete: steps.every(s => s.done), next: steps.find(s => !s.done) || null });
  }));
  // The first win uses the person's own email, so the rescue they see is real, not a mock.
  app.post('/api/activation/test-lead', auth, wrap(async (req, res) => {
    const existing = await q(`SELECT id FROM leads WHERE workspace_id=$1 AND source='activation_test' LIMIT 1`, [req.workspaceId]);
    if (existing.rowCount) return res.json({ ok: true, already: true });
    const ws = await getWorkspace(req.workspaceId);
    await processForm(ws, { email: req.user.email, name: 'Test lead (you)', message: 'Hi, I found your business online and would like to know if you can help me this week. What are the next steps?', source: 'activation_test' });
    res.status(201).json({ ok: true });
  }));
  app.get('/f/:token/:score', wrap(async (req, res) => {
    const t = verifyToken(req.params.token), score = Number(req.params.score);
    if (!t || t.kind !== 'f' || !(score >= 1 && score <= 5)) return res.status(400).type('html').send('<p style="font-family:system-ui;margin:15vh auto;max-width:420px">This link is not valid.</p>');
    await q('INSERT INTO feedback(user_id,score) VALUES($1,$2)', [t.id, score]);
    res.type('html').send(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui,sans-serif;max-width:440px;margin:15vh auto;padding:0 20px"><h1 style="font-size:22px">Thank you</h1><p>${score <= 3 ? 'Sorry it has not been great. Reply to our email and tell us what went wrong, and a real person will help.' : 'Glad it is working. Your feedback helps us improve.'}</p></body>`);
  }));
  app.get('/api/feedback-summary', auth, wrap(async (req, res) => {
    const { isOperatorUser } = await import('./acquisition.js');
    if (!isOperatorUser(req.user)) return bad(res, 'Operator only.', 403);
    const { rows } = await q(`SELECT count(*)::int AS responses, round(avg(score),2)::float AS average, count(*) FILTER (WHERE score<=3)::int AS unhappy FROM feedback`);
    res.json(rows[0]);
  }));
}
