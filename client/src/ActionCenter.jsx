import { useEffect, useState } from 'react';
import { api } from './api.js';
import { money, localDateTime, ago } from './util.js';

const TRIGGERS = { missed_call: '📞 Missed call', web_form: '📝 Web form', whatsapp_inbound: '💬 WhatsApp enquiry', email_inbound: '✉️ Email enquiry', meta_lead_ad: '📣 Lead ad', abandoned_checkout: '🛒 Abandoned checkout', crm_stalled_deal: '📊 Stalled CRM deal', csv: 'Imported lead', followup: 'Follow-up', demo: 'Sample lead', manual: 'Manual' };
const URGENT = new Set(['missed_call', 'web_form', 'whatsapp_inbound', 'email_inbound', 'meta_lead_ad']);

function Confidence({ d }) {
  const [open, setOpen] = useState(false);
  if (d.confidence === null || d.confidence === undefined) return null;
  const blocked = (d.blockers || []).length > 0;
  const tone = blocked ? 'late' : d.confidence >= 85 ? 'ok' : '';
  return <div className="conf">
    <div className="row" style={{ alignItems: 'center', gap: 8 }}>
      <div className="bar" style={{ maxWidth: 160 }}><div className={blocked ? 'bad' : ''} style={{ width: `${d.confidence}%` }} /></div>
      <span className={tone} style={{ flex: 'none', minWidth: 0 }}>Confidence {d.confidence}</span>
      <a href="#" style={{ flex: 'none', minWidth: 0 }} className="small" onClick={e => { e.preventDefault(); setOpen(!open); }}>{open ? 'Hide why' : blocked ? 'Why it needs approval' : 'Why this score'}</a>
    </div>
    {open && <ul className="small" style={{ margin: '6px 0 0' }}>
      {(d.blockers || []).map(b => <li key={b} className="late">Stops auto-send: {b}</li>)}
      {(d.confidence_reasons || []).map((r, i) => <li key={i} className={r.ok ? 'ok' : 'mut'}>{r.ok ? '✓' : '–'} {r.text}</li>)}
    </ul>}
  </div>;
}

function ReviewQueue({ onChange }) {
  const [items, setItems] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [edits, setEdits] = useState({}), [note, setNote] = useState('');
  const [scheduleAt, setScheduleAt] = useState(localDateTime(new Date(Date.now() + 3600000)));
  const load = () => api('/outreach').then(x => { setItems(x); onChange?.(x.filter(d => ['draft', 'failed'].includes(d.status)).length); }).catch(e => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, []);
  const run = async (key, fn, ok) => { setBusy(key); setError(''); setNote(''); try { await fn(); if (ok) setNote(ok); await load(); } catch (e) { setError(e.message); await load(); } finally { setBusy(''); } };
  const patch = d => api(`/outreach/${d.id}`, { method: 'PATCH', body: { body: edits[d.id]?.body ?? d.body, subject: edits[d.id]?.subject ?? d.subject } });
  if (!items) return <p>{error || 'Loading…'}</p>;
  const visible = items.filter(x => ['draft', 'failed', 'scheduled'].includes(x.status));
  const safe = visible.filter(d => d.status === 'draft' && !(d.blockers || []).length && d.confidence >= 80);
  return <>
    <div className="row" style={{ alignItems: 'center', marginBottom: 12 }}>
      <p className="mut" style={{ margin: 0 }}>Newest enquiries first. Nothing here has been sent. Approve with one tap, edit first, or dismiss.</p>
      {safe.length > 0 && <button className="p" style={{ flex: 'none' }} disabled={!!busy} onClick={() => run('all', async () => { const r = await api('/outreach/approve-safe', { method: 'POST' }); setNote(`Sent ${r.sent}${r.failed ? `, ${r.failed} failed (${r.errors[0] || ''})` : ''}.`); })}>{busy === 'all' ? 'Sending…' : `Approve ${safe.length} safe draft${safe.length > 1 ? 's' : ''}`}</button>}
    </div>
    {note && <p className="ok">{note}</p>}
    {visible.map(d => {
      const urgent = URGENT.has(d.trigger) && d.status === 'draft';
      const held = d.send_after && new Date(d.send_after) > new Date();
      return <div className={'card' + (urgent ? ' urgent' : '')} key={d.id} style={{ marginBottom: 12 }}>
        <div className="row" style={{ alignItems: 'center' }}><div><b>{d.lead_name}</b> <span className="tag">{d.channel}</span> <span className="tag">{TRIGGERS[d.trigger] || d.trigger}</span> {d.status !== 'draft' && <span className="tag">{d.status}</span>}
          <div className="mut small">{d.recipient} · {money(d.lead_value)} · {ago(d.created_at)}{held ? ` · holding until ${new Date(d.send_after).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} so we don't interrupt a live checkout` : ''}</div></div></div>
        <Confidence d={d} />
        {d.subject !== null && d.subject !== undefined && <><label>Subject</label><input value={edits[d.id]?.subject ?? d.subject} onChange={e => setEdits(v => ({ ...v, [d.id]: { ...v[d.id], subject: e.target.value } }))} /></>}
        <label>Message</label><textarea rows="5" value={edits[d.id]?.body ?? d.body} onChange={e => setEdits(v => ({ ...v, [d.id]: { ...v[d.id], body: e.target.value } }))} />
        {d.error && <p className="late">{d.error}</p>}
        {d.status !== 'scheduled' && <p>
          <button className="p" disabled={!!busy} onClick={() => run(String(d.id), async () => { if (edits[d.id]) await patch(d); await api(`/outreach/${d.id}/send`, { method: 'POST' }); }, `Sent to ${d.lead_name}.`)}>{busy === String(d.id) ? 'Sending…' : 'Approve & send'}</button>{' '}
          <button disabled={!!busy} onClick={() => run(String(d.id), () => patch(d))}>Save edits</button>{' '}
          <input aria-label="Schedule date and time" type="datetime-local" value={scheduleAt} onChange={e => setScheduleAt(e.target.value)} style={{ maxWidth: 210, display: 'inline-block' }} />{' '}
          <button disabled={!!busy} onClick={() => run(String(d.id), async () => { if (edits[d.id]) await patch(d); await api(`/outreach/${d.id}/schedule`, { method: 'POST', body: { scheduled_at: new Date(scheduleAt).toISOString() } }); })}>Schedule</button>{' '}
          <button disabled={!!busy} onClick={() => run(String(d.id), () => api(`/outreach/${d.id}/dismiss`, { method: 'POST' }))}>Dismiss</button></p>}
      </div>;
    })}
    {!visible.length && <div className="card mut">Nothing waiting. New missed calls, forms and enquiries will appear here within seconds.</div>}
    {error && <p className="late">{error}</p>}
  </>;
}

const ACT = { auto_sent: ['⚡', 'Auto-sent'], approved_sent: ['✅', 'Sent after your approval'], replied: ['💬', 'Replied to a rescue message'], booked: ['📅', 'Booked a meeting'], won: ['💰', 'Won'], captured: ['📥', 'Captured'] };
function Activity() {
  const [rows, setRows] = useState(null);
  useEffect(() => { api('/activity').then(setRows).catch(() => setRows([])); }, []);
  if (!rows) return <p>Loading…</p>;
  return <div className="card">{rows.map((r, i) => <div key={i} className="act"><span>{ACT[r.kind]?.[0]}</span><div><b>{r.lead_name}</b> · {ACT[r.kind]?.[1]}{r.kind === 'won' ? ` ${money(r.value)}` : ''}{r.channel ? ` via ${r.channel}` : ''}{r.detail ? ` (${String(r.detail).replace(/_/g, ' ')})` : ''}{r.kind === 'auto_sent' && r.confidence ? ` · confidence ${r.confidence}` : ''}<div className="mut small">{ago(r.at)}</div></div></div>)}
    {!rows.length && <span className="mut">Activity appears here as leads are captured and messages go out.</span>}</div>;
}

function Onboarding({ go, reload }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const demo = async () => { setBusy(true); try { await api('/demo', { method: 'POST' }); reload(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  return <div className="card" style={{ textAlign: 'center', padding: 34 }}>
    <h3 style={{ fontSize: 20 }}>Your Action Center is empty because there are no leads yet</h3>
    <p className="mut" style={{ maxWidth: 560, margin: '8px auto 18px' }}>It fills itself as soon as leads arrive. Connect a source, or load five realistic overdue leads to see AI drafting and one-tap approval right now.</p>
    <button className="p" disabled={busy} onClick={demo}>{busy ? 'Loading…' : 'Load 5 sample overdue leads'}</button>{' '}
    <button onClick={() => go('connect')}>Connect missed calls, forms or WhatsApp</button>{' '}
    <button onClick={() => go('leads')}>Import a CSV</button>
    {err && <p className="late">{err}</p>}
  </div>;
}

export default function ActionCenter({ FollowUps, go }) {
  const [tab, setTab] = useState('review'), [s, setS] = useState(null), [ins, setIns] = useState(null), [waiting, setWaiting] = useState(null), [k, setK] = useState(0);
  const load = () => { api('/stats').then(setS).catch(() => { }); api('/insights').then(setIns).catch(() => { }); };
  useEffect(load, [k]);
  if (!s) return <p>Loading…</p>;
  if (s.leads === 0) return <><h2>Action Center</h2><Onboarding go={go} reload={() => setK(k + 1)} /></>;
  return <>
    <h2>Action Center</h2>
    <div className="grid" style={{ marginBottom: 6 }}>
      <div className="card"><div className="mut">Waiting for your approval</div><div className="big">{waiting ?? ins?.autonomy.waiting_for_approval ?? '…'}</div></div>
      <div className="card"><div className="mut">Auto-sent today</div><div className="big ok">{ins?.autonomy.auto_sent_today ?? '…'}</div><div className="mut small">{ins?.autonomy.enabled ? 'Auto-send is on' : <a href="#" onClick={e => { e.preventDefault(); go('settings'); }}>Auto-send is off</a>}</div></div>
      <div className="card"><div className="mut">Revenue at risk</div><div className="big late">{money(s.at_risk)}</div><div className="mut small">{s.cold} gone cold</div></div>
      <div className="card"><div className="mut">Recovered</div><div className="big ok">{money(s.recovered)}</div></div>
    </div>
    <div className="action-tabs">{[['review', `Needs Review${waiting ? ` (${waiting})` : ''}`], ['cold', 'Gone Cold'], ['scheduled', 'Scheduled'], ['activity', 'Activity']].map(([key, v]) => <button key={key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{v}</button>)}</div>
    {tab === 'review' && <ReviewQueue onChange={setWaiting} />}
    {tab === 'cold' && <FollowUps mode="cold" />}
    {tab === 'scheduled' && <FollowUps mode="scheduled" />}
    {tab === 'activity' && <Activity />}
  </>;
}
