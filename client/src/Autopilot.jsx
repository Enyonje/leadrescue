import { useEffect, useState } from 'react';
import { api } from './api.js';

const lines = v => (Array.isArray(v) ? v.join('\n') : '');
export default function Autopilot() {
  const [d, setD] = useState(null), [f, setF] = useState(null), [fb, setFb] = useState(null);
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const load = async () => {
    const x = await api('/acquisition'); setD(x);
    setF(p => p || { enabled: x.enabled, niches: lines(x.config.niches), locations: lines(x.config.locations), daily_discover: x.config.daily_discover, daily_send_cap: x.config.daily_send_cap, min_fit: x.config.min_fit, sender_name: x.config.sender_name, postal_address: x.config.postal_address, reply_to: x.config.reply_to });
    api('/feedback-summary').then(setFb).catch(() => {});
  };
  useEffect(() => { load().catch(e => setErr(e.message)); }, []);
  if (!d || !f) return <p>{err || 'Loading…'}</p>;
  const set = k => e => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async enabled => {
    setErr(''); setMsg(''); setBusy(true);
    try { const r = await api('/acquisition/settings', { method: 'PUT', body: { ...f, enabled } }); setF({ ...f, enabled: r.enabled }); setMsg(r.enabled ? 'Autopilot is on. It runs every 15 minutes.' : 'Saved. Autopilot is off.'); await load(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const run = async () => { setBusy(true); setErr(''); try { const r = await api('/acquisition/run', { method: 'POST' }); setMsg(r.skipped ? `Not run: ${r.skipped.replace(/_/g, ' ')}.` : `Run complete: ${r.discovered} found, ${r.ready} ready, ${r.sequenced} sequenced, ${r.sent} sent.`); await load(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const s = d.stats;
  const tiles = [['Found', s.discovered], ['Reviewing', s.reviewing], ['Ready to contact', s.qualified], ['Contacted', s.contacted], ['Replied', s.replied], ['Signed up', s.signed_up], ['Using it', s.activated], ['Opted out', s.opted_out]];
  return (
    <>
      <h2>Acquisition autopilot</h2>
      <p className="mut">Finds businesses, reviews their public website, finds a published business email, sends a 3-email sequence, and stops the moment they sign up, reply or unsubscribe. {d.enabled ? <b className="ok">ON</b> : <b>OFF</b>}</p>
      <div className="grid2" style={{ marginBottom: 14 }}>{tiles.map(([k, v]) => <div key={k} className="card"><p className="mut small">{k}</p><b style={{ fontSize: 24 }}>{v}</b></div>)}</div>
      <p className="mut small">Sent today: {s.sent_today} of {d.config.daily_send_cap}. No email found: {s.no_email}. Not a good fit: {s.low_fit}.{fb && fb.responses > 0 ? ` Customer satisfaction: ${fb.average}/5 from ${fb.responses} (${fb.unhappy} unhappy).` : ''}</p>
      {!d.ready.email && <p className="late">Sending is off: add RESEND_API_KEY to the server.</p>}
      {!d.ready.discovery && <p className="late">Automatic discovery is off: add GOOGLE_MAPS_API_KEY, or import prospects on the Sales Pipeline tab. Everything else still works on imported prospects.</p>}
      <div className="card">
        <h3>Who to find</h3>
        <label>Business types (one per line)</label><textarea rows="3" value={f.niches} onChange={set('niches')} placeholder={'dental clinic\nreal estate agency'} />
        <label>Locations (one per line)</label><textarea rows="3" value={f.locations} onChange={set('locations')} placeholder={'Nairobi\nMombasa'} />
        <div className="grid2"><div><label>New prospects per day</label><input type="number" value={f.daily_discover} onChange={set('daily_discover')} /></div><div><label>Emails per day (cap)</label><input type="number" value={f.daily_send_cap} onChange={set('daily_send_cap')} /></div></div>
        <label>Minimum website fit score (20-95)</label><input type="number" value={f.min_fit} onChange={set('min_fit')} />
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
        <p className="mut small">You are responsible for lawful outreach where you operate. Email only, business addresses published on the company's own website, robots.txt respected, weekday working hours, a daily cap, an unsubscribe link in every email, and nobody is contacted again after they opt out, reply or sign up.</p>
      </div>
    </>
  );
}
