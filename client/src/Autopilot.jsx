import { useEffect, useState } from 'react';
import { api } from './api.js';

const lines = v => (Array.isArray(v) ? v.join('\n') : '');
const localHour = h => new Date(Date.UTC(2026, 0, 5, h)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const ago = iso => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

export default function Autopilot() {
  const [d, setD] = useState(null), [f, setF] = useState(null), [fb, setFb] = useState(null);
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const load = async () => {
    const x = await api('/acquisition'); setD(x);
    setF(p => p || { enabled: x.enabled, niches: lines(x.config.niches), locations: lines(x.config.locations), daily_discover: x.config.daily_discover, daily_send_cap: x.config.daily_send_cap, min_fit: x.config.min_fit, send_hour_start: x.config.send_hour_start, send_hour_end: x.config.send_hour_end, import_basis: x.config.import_basis, sender_name: x.config.sender_name, postal_address: x.config.postal_address, reply_to: x.config.reply_to });
    api('/feedback-summary').then(setFb).catch(() => {});
  };
  useEffect(() => { load().catch(e => setErr(e.message)); const t = setInterval(() => load().catch(() => {}), 30000); return () => clearInterval(t); }, []);
  if (!d || !f) return <p>{err || 'Loading…'}</p>;
  const set = k => e => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async enabled => {
    setErr(''); setMsg(''); setBusy(true);
    try { const r = await api('/acquisition/settings', { method: 'PUT', body: { ...f, enabled } }); setF({ ...f, enabled: r.enabled }); setMsg(r.enabled ? 'Autopilot is on. Press "Run now" to start immediately.' : 'Saved. Autopilot is off.'); await load(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const run = async () => { setBusy(true); setErr(''); try { const r = await api('/acquisition/run', { method: 'POST' }); setMsg(r.skipped ? `Not run: ${r.skipped.replace(/_/g, ' ')}.` : `Run complete: ${r.discovered} found, ${r.adopted} imported prospects adopted, ${r.ready} reviewed, ${r.sequenced} sequenced, ${r.sent} emails sent.${r.notes?.length ? ' ' + r.notes.join(' ') : ''}`); await load(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const s = d.stats, r = d.report, sum = d.last_summary, by = r.by_status;
  const tiles = [['Found by autopilot', s.discovered], ['Ready / sequenced', s.qualified], ['Contacted', s.contacted], ['Replied', s.replied], ['Signed up', s.signed_up], ['Using it', s.activated], ['Opted out', s.opted_out], ['Sent today', `${r.sent_today}/${d.config.daily_send_cap}`]];
  return (
    <>
      <h2>Acquisition autopilot</h2>
      <p className="mut">Contacts your imported and discovered prospects by email, then stops when they reply, opt out or sign up. {d.enabled ? <b className="ok">ON</b> : <b className="late">OFF</b>}</p>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>Right now</h3>
        <p className={r.gate.ok ? 'ok' : 'late'}><b>{r.gate.ok ? 'Ready to send.' : 'Not sending: '}</b> {r.gate.ok ? '' : r.gate.reason}</p>
        <p className="mut small">Last run: {ago(d.last_run_at)}{sum ? ` · ${sum.sent} sent, ${sum.sequenced} sequenced, ${sum.adopted} imported prospects adopted, ${sum.discovered} found` : ''}. Emails waiting: {r.queue.due_now} due now, {r.queue.later} later. Sent in total: {r.queue.sent_total}.</p>
        {(sum?.notes || []).map(n => <p key={n} className="late small">• {n}</p>)}
        {!d.ready.email && <p className="late">Email sending is off: add RESEND_API_KEY to the server.</p>}
        {!d.ready.cron && <p className="late small">The built-in timer only runs while your server is awake. On a free host, set CRON_SECRET and have a free pinger (cron-job.org) call <code>/api/cron/tick?key=…</code> every 10 minutes, so sending never stops.</p>}
      </div>

      <div className="grid2" style={{ marginBottom: 14 }}>{tiles.map(([k, v]) => <div key={k} className="card"><p className="mut small">{k}</p><b style={{ fontSize: 24 }}>{v}</b></div>)}</div>

      {r.blocked.length > 0 && <div className="card" style={{ marginBottom: 14 }}>
        <h3>Not being contacted, and why</h3>
        {r.blocked.map(b => <p key={b.id} className="small"><b>{b.company}</b>: {b.reason}</p>)}
        <p className="mut small">Waiting for review: {(by.new || 0) + (by.enriching || 0)} · Needs a basis: {by.needs_basis || 0} · No contact details: {by.no_contact || 0} · No public email: {by.no_email || 0} · Low fit: {by.low_fit || 0}</p>
      </div>}

      <div className="card">
        <h3>Imported prospects</h3>
        <p className="mut small">Anyone you upload or add by hand is picked up automatically once they have an email (or a website to find one on). Outreach needs a lawful-basis note per prospect. If your whole list has the same basis, record it once here and it is applied to every imported prospect that has none. Only enter what is true for your list.</p>
        <label>Default lawful-basis note for imported prospects</label><textarea rows="2" value={f.import_basis} onChange={set('import_basis')} placeholder="e.g. Business contacts I compiled from public directories; B2B relevance to enquiry handling" />
        <h3 style={{ marginTop: 16 }}>Optional: find new businesses automatically</h3>
        {!d.ready.discovery && <p className="mut small">Needs GOOGLE_MAPS_API_KEY on the server. Without it, only imported prospects are contacted.</p>}
        <label>Business types (one per line)</label><textarea rows="3" value={f.niches} onChange={set('niches')} placeholder={'dental clinic\nreal estate agency'} />
        <label>Locations (one per line)</label><textarea rows="3" value={f.locations} onChange={set('locations')} placeholder={'Nairobi\nMombasa'} />
        <div className="grid2"><div><label>New prospects per day</label><input type="number" value={f.daily_discover} onChange={set('daily_discover')} /></div><div><label>Minimum website fit (20-95)</label><input type="number" value={f.min_fit} onChange={set('min_fit')} /></div></div>
        <h3 style={{ marginTop: 16 }}>Sending rules</h3>
        <div className="grid2"><div><label>Emails per day (cap)</label><input type="number" value={f.daily_send_cap} onChange={set('daily_send_cap')} /></div><div />
          <div><label>Send from (UTC hour)</label><input type="number" min="0" max="23" value={f.send_hour_start} onChange={set('send_hour_start')} /></div>
          <div><label>Send until (UTC hour)</label><input type="number" min="1" max="24" value={f.send_hour_end} onChange={set('send_hour_end')} /></div></div>
        <p className="mut small">Weekdays only, {localHour(Number(f.send_hour_start))} to {localHour(Number(f.send_hour_end))} in your local time.</p>
        <h3 style={{ marginTop: 16 }}>Sender details (required, shown in every email)</h3>
        <label>Your name</label><input value={f.sender_name} onChange={set('sender_name')} />
        <label>Postal address</label><input value={f.postal_address} onChange={set('postal_address')} />
        <label>Reply-to email (replies land here, the one place a human is needed)</label><input type="email" value={f.reply_to} onChange={set('reply_to')} />
        {err && <p className="late">{err}</p>}{msg && <p className="ok">{msg}</p>}
        <p>
          <button className="p" disabled={busy} onClick={() => save(true)}>{d.enabled ? 'Save and keep running' : 'Turn autopilot on'}</button>{' '}
          {d.enabled && <button disabled={busy} onClick={() => save(false)}>Turn off</button>}{' '}
          {d.enabled && <button disabled={busy} onClick={run}>Run now</button>}
        </p>
        <p className="mut small">You are responsible for lawful outreach where you operate. Email only, robots.txt respected, weekday sending window, a daily cap, an unsubscribe link in every email, and nobody is contacted again after they opt out, reply or sign up.{fb && fb.responses > 0 ? ` Customer satisfaction: ${fb.average}/5 from ${fb.responses} (${fb.unhappy} unhappy).` : ''}</p>
      </div>
    </>
  );
}
