// Revenue attribution + diagnostics. Everything here is computed from recorded events, never estimated.
import { q } from './db.js';
import { PLAN_LIMITS, PLAN_PRICES, decorate, isStale } from './logic.js';

const INSTANT_SOURCES = ['missed_call', 'web_form', 'whatsapp_inbound', 'email_inbound', 'meta_lead_ads'];
const n = v => Number(v) || 0;

export async function computeStats(ws) {
  const { rows } = await q('SELECT * FROM leads WHERE workspace_id=$1', [ws.id]);
  const open = rows.filter(l => l.status !== 'won' && l.status !== 'lost');
  const sum = a => a.reduce((t, l) => t + Number(l.value), 0);
  const cold = rows.filter(isStale);
  const today = new Date().toISOString().slice(0, 10);
  const rec = rows.filter(l => l.recovered && l.status === 'won');
  const inWindow = l => new Date(l.won_at || l.created_at).getTime() >= Date.now() - 30 * 864e5;
  const playing = open.filter(l => l.rescue_sent_at && (l.replied_at || l.booked_at));
  const spend = n((await q(`SELECT COALESCE(SUM(amount_cents),0)::int AS c FROM credit_ledger WHERE workspace_id=$1 AND delta>0 AND amount_cents>0 AND created_at>now()-interval '30 days'`, [ws.id])).rows[0].c) / 100;
  const cost30 = ws.plan === 'payg' ? spend : (PLAN_PRICES[ws.plan] || 0);
  const recovered30 = sum(rec.filter(inWindow));
  return {
    leads: rows.length, limit: PLAN_LIMITS[ws.plan], cold: cold.length, at_risk: sum(cold), pipeline: sum(open),
    won: sum(rows.filter(l => l.status === 'won')),
    recovered: sum(rec), recovered_count: rec.length, recovered_30d: recovered30,
    recovered_overdue: sum(rec.filter(l => n(l.rescue_overdue_days) >= 3)), recovered_instant: sum(rec.filter(l => n(l.rescue_overdue_days) < 3)),
    in_play: sum(playing), in_play_count: playing.length,
    cost_30d: cost30, roi_multiple: cost30 > 0 ? Math.round((recovered30 / cost30) * 10) / 10 : null,
    plan: ws.plan, as_of: new Date().toISOString(),
    due: rows.filter(l => l.next_followup && l.next_followup <= today && l.status !== 'won' && l.status !== 'lost').map(decorate),
  };
}

export async function computeInsights(ws) {
  const id = ws.id;
  const rt = (await q(`SELECT
      COUNT(*) FILTER (WHERE source = ANY($2))::int AS after_n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - COALESCE(received_at, created_at)))::float8) FILTER (WHERE source = ANY($2)) AS after_sec,
      COUNT(*) FILTER (WHERE source = ANY($2) AND first_response_at - COALESCE(received_at, created_at) <= interval '60 seconds')::int AS under60,
      COUNT(*) FILTER (WHERE COALESCE(rescue_overdue_days,0) >= 3)::int AS before_n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY (rescue_overdue_days * 24)::float8) FILTER (WHERE COALESCE(rescue_overdue_days,0) >= 3) AS before_hours
    FROM leads WHERE workspace_id=$1 AND first_response_at IS NOT NULL`, [id, INSTANT_SOURCES])).rows[0];
  const declared = ws.baseline_response_hours === null || ws.baseline_response_hours === undefined ? null : n(ws.baseline_response_hours);
  const afterMin = rt.after_sec === null ? null : Math.round(n(rt.after_sec) / 6) / 10;
  const beforeH = declared ?? (rt.before_hours === null ? null : n(rt.before_hours));
  const response_time = {
    before_hours: beforeH, before_source: declared !== null ? 'declared' : (rt.before_n ? 'measured' : null), before_n: n(rt.before_n),
    after_minutes: afterMin, after_n: n(rt.after_n), under_60s_pct: n(rt.after_n) ? Math.round((n(rt.under60) / n(rt.after_n)) * 100) : null,
    improvement_pct: beforeH && afterMin !== null ? Math.max(0, Math.round((1 - (afterMin / 60) / beforeH) * 100)) : null,
  };

  const chan = (await q(`SELECT CASE WHEN contact ~ '@' THEN 'email' WHEN length(regexp_replace(contact,'\\D','','g'))>=8 THEN 'whatsapp' ELSE 'other' END AS channel,
      COUNT(*)::int AS leads,
      COUNT(*) FILTER (WHERE status NOT IN ('won','lost') AND last_contact <= CURRENT_DATE-3)::int AS cold,
      COALESCE(SUM(value) FILTER (WHERE status NOT IN ('won','lost') AND last_contact <= CURRENT_DATE-3),0) AS cold_value,
      COUNT(*) FILTER (WHERE rescue_sent_at IS NOT NULL)::int AS rescued,
      COUNT(*) FILTER (WHERE rescue_sent_at IS NOT NULL AND replied_at IS NOT NULL)::int AS replied,
      COUNT(*) FILTER (WHERE status='won')::int AS won,
      COALESCE(SUM(value) FILTER (WHERE status='lost'),0) AS lost_value,
      COALESCE(SUM(value) FILTER (WHERE recovered AND status='won'),0) AS recovered_value
    FROM leads WHERE workspace_id=$1 GROUP BY 1 ORDER BY cold_value DESC`, [id])).rows.map(r => ({ ...r, cold_value: n(r.cold_value), lost_value: n(r.lost_value), recovered_value: n(r.recovered_value), reply_rate: r.rescued ? Math.round((r.replied / r.rescued) * 100) : null }));
  const top = chan.find(c => c.cold_value > 0);

  const sources = (await q(`SELECT source, COUNT(*)::int AS leads, COUNT(*) FILTER (WHERE status='won')::int AS won,
      COALESCE(SUM(value) FILTER (WHERE status NOT IN ('won','lost') AND last_contact <= CURRENT_DATE-3),0) AS cold_value
    FROM leads WHERE workspace_id=$1 GROUP BY source ORDER BY leads DESC`, [id])).rows.map(r => ({ ...r, cold_value: n(r.cold_value) }));

  const f = (await q(`SELECT
      (SELECT COUNT(*) FROM leads WHERE workspace_id=$1 AND rescue_sent_at IS NOT NULL)::int AS rescued,
      (SELECT COUNT(*) FROM recovery_events WHERE workspace_id=$1 AND kind='replied')::int AS replied,
      (SELECT COUNT(*) FROM recovery_events WHERE workspace_id=$1 AND kind='booked')::int AS booked,
      (SELECT COUNT(*) FROM recovery_events WHERE workspace_id=$1 AND kind='won')::int AS won,
      (SELECT COUNT(*) FROM outreach_drafts WHERE workspace_id=$1 AND auto_sent AND sent_at > now()-interval '30 days')::int AS auto_30d,
      (SELECT COUNT(*) FROM outreach_drafts WHERE workspace_id=$1 AND status IN ('draft','failed'))::int AS waiting,
      (SELECT COUNT(*) FROM outreach_drafts WHERE workspace_id=$1 AND auto_sent AND sent_at >= date_trunc('day',now()))::int AS auto_today,
      (SELECT ROUND(AVG(hours_after_rescue)::numeric,1) FROM recovery_events WHERE workspace_id=$1 AND kind='won') AS hours_to_win`, [id])).rows[0];

  return { response_time, channels: chan, leakiest_channel: top ? top.channel : null, sources, funnel: { rescued: f.rescued, replied: f.replied, booked: f.booked, won: f.won, hours_to_win: f.hours_to_win === null ? null : n(f.hours_to_win) },
    autonomy: { auto_sent_30d: f.auto_30d, auto_sent_today: f.auto_today, waiting_for_approval: f.waiting, enabled: ws.autosend_enabled } };
}

export async function activityFeed(workspaceId, limit = 60) {
  const { rows } = await q(`
    SELECT * FROM (
      SELECT CASE WHEN d.auto_sent THEN 'auto_sent' ELSE 'approved_sent' END AS kind, d.sent_at AS at, l.id AS lead_id, l.name AS lead_name, d.channel, 0 AS value, d.trigger AS detail, d.confidence
        FROM outreach_drafts d JOIN leads l ON l.id=d.lead_id WHERE d.workspace_id=$1 AND d.status='sent' AND d.sent_at IS NOT NULL
      UNION ALL
      SELECT e.kind, e.created_at, l.id, l.name, e.channel, e.value, NULL, NULL FROM recovery_events e JOIN leads l ON l.id=e.lead_id WHERE e.workspace_id=$1
      UNION ALL
      SELECT 'captured', COALESCE(l.received_at,l.created_at), l.id, l.name, CASE WHEN l.contact ~ '@' THEN 'email' ELSE 'whatsapp' END, l.value, l.source, NULL
        FROM leads l WHERE l.workspace_id=$1 AND l.source NOT IN ('manual','csv','demo')
    ) x ORDER BY at DESC NULLS LAST LIMIT $2`, [workspaceId, limit]);
  return rows.map(r => ({ ...r, value: n(r.value) }));
}
