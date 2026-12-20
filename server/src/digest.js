// Daily win digest: one email per workspace per day summarising the last 24h. Email only; SMS needs a provider that is not built in.
import { q } from './db.js';
import { sendMail } from './mail.js';
import { escHtml } from './outreach.js';

const money = (n, cur) => new Intl.NumberFormat('en', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 0 }).format(Number(n) || 0);

export async function digestStats(wsId) {
  // Bookings and wins count only when they happen after a LeadRescue-assisted message (same rule as the dashboard).
  const { rows } = await q(`SELECT
    (SELECT count(*) FROM message_logs WHERE workspace_id=$1 AND status='sent' AND created_at>now()-interval '24 hours')::int AS sent,
    (SELECT count(*) FROM lead_messages WHERE workspace_id=$1 AND direction='in' AND created_at>now()-interval '24 hours')::int AS replies,
    (SELECT count(*) FROM leads WHERE workspace_id=$1 AND rescue_sent_at IS NOT NULL AND booked_at>=rescue_sent_at AND booked_at>now()-interval '24 hours')::int AS booked,
    (SELECT count(*) FROM leads WHERE workspace_id=$1 AND rescue_sent_at IS NOT NULL AND won_at>=rescue_sent_at AND won_at>now()-interval '24 hours')::int AS won,
    (SELECT COALESCE(sum(value),0) FROM leads WHERE workspace_id=$1 AND rescue_sent_at IS NOT NULL AND won_at>=rescue_sent_at AND won_at>now()-interval '24 hours')::float AS won_value,
    (SELECT count(*) FROM outreach_drafts WHERE workspace_id=$1 AND status='draft')::int AS pending`, [wsId]);
  return rows[0];
}

export function composeDigest(ws, s) {
  const cur = ws.currency;
  const lines = [
    `In the last 24 hours LeadRescue sent ${s.sent} message${s.sent === 1 ? '' : 's'} and received ${s.replies} repl${s.replies === 1 ? 'y' : 'ies'}.`,
    `${s.booked} call${s.booked === 1 ? '' : 's'} booked and ${s.won} deal${s.won === 1 ? '' : 's'} won after a rescue message, worth ${money(s.won_value, cur)}.`,
    s.pending ? `${s.pending} draft${s.pending === 1 ? ' is' : 's are'} waiting for your one-tap approval.` : 'Nothing is waiting for approval.',
  ];
  const base = (process.env.APP_URL || '').replace(/\/$/, '');
  if (base) lines.push(`Open your dashboard: ${base}/app/`);
  return { subject: `${ws.name}: ${money(s.won_value, cur)} recovered, ${s.sent} sent, ${s.pending} to approve`, text: lines.join('\n\n'), html: lines.map(l => `<p>${escHtml(l)}</p>`).join('') };
}

export async function sendDigestFor(ws, email, { force = false } = {}) {
  const s = await digestStats(ws.id);
  if (!force && !s.sent && !s.replies && !s.won && !s.booked && !s.pending) return { skipped: 'no_activity' };
  const m = composeDigest(ws, s);
  await sendMail(email, m.subject, m.html, m.text);
  return { sent: true, stats: s };
}

/** Worker pass (every ~10 min): once per UTC day per workspace, at or after its digest hour. The UPDATE claims the day so multiple instances never double-send. */
export async function sendDigests() {
  const { rows } = await q(`SELECT w.*,u.email AS owner_email FROM workspaces w JOIN users u ON u.id=w.owner_user_id
    WHERE w.digest_enabled AND (w.digest_last_sent IS NULL OR w.digest_last_sent<(now() AT TIME ZONE 'utc')::date)
    AND EXTRACT(HOUR FROM now() AT TIME ZONE 'utc')>=w.digest_hour LIMIT 50`);
  let n = 0;
  for (const ws of rows) {
    const claim = await q(`UPDATE workspaces SET digest_last_sent=(now() AT TIME ZONE 'utc')::date WHERE id=$1 AND (digest_last_sent IS NULL OR digest_last_sent<(now() AT TIME ZONE 'utc')::date) RETURNING id`, [ws.id]);
    if (!claim.rowCount) continue;
    try { const r = await sendDigestFor(ws, ws.owner_email); if (r.sent) n++; } catch (e) { console.warn('Digest failed:', ws.id, e.message); }
  }
  return n;
}
