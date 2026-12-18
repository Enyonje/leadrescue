import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { money, duration } from './util.js';

// Smoothly counts up to the latest value so a live update feels like money arriving.
function useCountUp(target) {
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current, t0 = performance.now(), dur = 900; let raf;
    const step = t => { const p = Math.min(1, (t - t0) / dur); setV(start + (target - start) * (1 - Math.pow(1 - p, 3))); if (p < 1) raf = requestAnimationFrame(step); else from.current = target; };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

/** Live Recovered Revenue counter. Polls so a win that lands while you watch shows up. */
export function RevenueHero({ initial, onStats }) {
  const [s, setS] = useState(initial);
  useEffect(() => {
    const t = setInterval(() => api('/stats').then(x => { setS(x); onStats?.(x); }).catch(() => { }), 20000);
    return () => clearInterval(t);
  }, []);
  const shown = useCountUp(s.recovered);
  const nothing = !s.recovered && !s.in_play;
  return (
    <div className="hero-rev">
      <div className="rev-main">
        <div className="rev-label"><span className="live-dot" /> Recovered revenue <span className="mut small">· live</span></div>
        <div className="rev-num">{money(shown)}</div>
        <div className="mut small">{nothing ? 'Wins after a LeadRescue message will be counted here automatically.' : `${s.recovered_count} deal${s.recovered_count === 1 ? '' : 's'} won back after a rescue message`}</div>
      </div>
      <div className="rev-side">
        <div><div className="mut small">Last 30 days</div><b>{money(s.recovered_30d)}</b></div>
        <div><div className="mut small">Still in play</div><b>{money(s.in_play)}</b><div className="mut small">{s.in_play_count} replied or booked</div></div>
        <div><div className="mut small">At risk now</div><b className="late">{money(s.at_risk)}</b><div className="mut small">{s.cold} cold</div></div>
        {s.roi_multiple !== null && <div><div className="mut small">Return on cost</div><b className="ok">{s.roi_multiple}×</b><div className="mut small">{money(s.cost_30d)} / 30d</div></div>}
      </div>
      {(s.recovered_overdue > 0 || s.recovered_instant > 0) && <div className="small mut rev-split">From overdue leads: <b>{money(s.recovered_overdue)}</b> · From instant replies: <b>{money(s.recovered_instant)}</b>. A win counts only if it happens after a message LeadRescue helped send.</div>}
    </div>
  );
}

const CH = { email: '✉️ Email', whatsapp: '💬 WhatsApp', other: 'Other' };
const SRC = { manual: 'Manual', csv: 'CSV import', demo: 'Sample', missed_call: '📞 Missed call', web_form: '📝 Web form', whatsapp_inbound: '💬 WhatsApp inbound', email_inbound: '✉️ Email inbound', email_bcc: 'Email BCC', meta_lead_ads: '📣 Meta Lead Ads', shopify: '🛒 Shopify', hubspot: 'HubSpot', pipedrive: 'Pipedrive' };

export function Diagnostics() {
  const [d, setD] = useState(null);
  useEffect(() => { api('/insights').then(setD).catch(() => setD(false)); }, []);
  if (d === null) return <p className="mut">Loading diagnostics…</p>;
  if (!d) return null;
  const rt = d.response_time, f = d.funnel;
  const maxCold = Math.max(1, ...d.channels.map(c => c.cold_value));
  return <>
    <h2>Response-time diagnostics</h2>
    <div className="grid">
      <div className="card"><div className="mut">Before LeadRescue</div><div className="big late">{duration(rt.before_hours)}</div>
        <div className="mut small">{rt.before_source === 'declared' ? 'Your declared typical response time' : rt.before_source === 'measured' ? `Median wait of ${rt.before_n} overdue leads before we reached them` : 'Not enough data yet. Set your typical response time in Settings.'}</div></div>
      <div className="card"><div className="mut">After LeadRescue</div><div className="big ok">{rt.after_minutes === null ? '—' : `${rt.after_minutes} min`}</div>
        <div className="mut small">{rt.after_n ? `Median first reply on ${rt.after_n} live enquiries${rt.under_60s_pct !== null ? ` · ${rt.under_60s_pct}% within 60 s` : ''}` : 'Connect a missed-call, form or WhatsApp source to start measuring.'}</div></div>
      <div className="card"><div className="mut">Faster by</div><div className="big">{rt.improvement_pct === null ? '—' : `${rt.improvement_pct}%`}</div><div className="mut small">Median, not average, so one outlier cannot flatter the number.</div></div>
    </div>
    <h2>Rescue funnel</h2>
    <div className="card funnel">{[['Rescue messages', f.rescued], ['Replied', f.replied], ['Meeting booked', f.booked], ['Won', f.won]].map(([a, b], i, arr) => <div key={a} className="fstep"><div className="big">{b}</div><div className="mut small">{a}</div>{i > 0 && arr[0][1] > 0 && <div className="small mut">{Math.round((b / arr[0][1]) * 100)}%</div>}</div>)}
      {f.hours_to_win !== null && <div className="fstep"><div className="big">{duration(f.hours_to_win)}</div><div className="mut small">Avg rescue → win</div></div>}</div>
    <h2>Where warm deals leak</h2>
    <div className="card">
      {d.channels.length === 0 && <span className="mut">No leads yet.</span>}
      {d.channels.map(c => <div key={c.channel} className="leak">
        <div className="row" style={{ alignItems: 'center' }}><b style={{ flex: 'none', minWidth: 110 }}>{CH[c.channel] || c.channel}{d.leakiest_channel === c.channel && <span className="tag late-tag">leaks most</span>}</b>
          <div className="bar"><div style={{ width: `${(c.cold_value / maxCold) * 100}%` }} /></div><span style={{ flex: 'none', minWidth: 90, textAlign: 'right' }}><b>{money(c.cold_value)}</b></span></div>
        <div className="mut small">{c.cold} silent open lead{c.cold === 1 ? '' : 's'} · {c.leads} total · {c.reply_rate === null ? 'no rescues yet' : `${c.reply_rate}% reply to rescue`} · {money(c.recovered_value)} recovered · {money(c.lost_value)} lost</div>
      </div>)}
      {d.sources.length > 1 && <p className="mut small" style={{ marginTop: 14 }}>By source: {d.sources.map(s => `${SRC[s.source] || s.source} (${s.leads})`).join(' · ')}</p>}
    </div>
  </>;
}
