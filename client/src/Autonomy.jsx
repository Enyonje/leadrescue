import { useEffect, useState } from 'react';
import { api } from './api.js';

export default function AutonomySettings() {
  const [presets, setPresets] = useState([]), [s, setS] = useState(null), [notice, setNotice] = useState(''), [f, setF] = useState({});
  const apply = v => { setS(v); setF({ min: v.autosend_min_confidence, max: v.autosend_max_value, cap: v.autosend_daily_cap, booking: v.booking_url || '', baseline: v.baseline_response_hours ?? '', dh: v.digest_hour, fm: v.fallback_minutes }); };
  useEffect(() => { api('/presets').then(setPresets).catch(() => {}); }, []);
  useEffect(() => { api('/settings').then(apply).catch(e => setNotice(e.message)); }, []);
  const save = async (patch, msg = 'Saved.', url = null) => { try { apply(await (url ? api(url, { method: 'POST' }) : api('/settings', { method: 'PATCH', body: patch }))); setNotice(msg); } catch (e) { setNotice(e.message); } };
  if (!s) return <p className="mut">{notice || 'Loading…'}</p>;
  return <>
    <div className="card">
      <h3>Auto-send rules <span className="tag">tiered autonomy</span></h3>
      <p className="mut">Off by default: nothing goes out until you approve it. When on, routine, low-value replies that score above your confidence threshold send themselves in seconds. Anything high-ticket, sensitive, commercial (discounts, guarantees, legal wording) or low-confidence waits in the 1-tap approval queue with the reasons shown.</p>
      <label className="row"><span>Enable confidence-based auto-send</span><input type="checkbox" checked={!!s.autosend_enabled} onChange={e => save({ autosend_enabled: e.target.checked }, e.target.checked ? 'Auto-send enabled for routine, high-confidence replies.' : 'Auto-send is off. Everything needs your approval.')} /></label>
      <div className="row" style={{ marginTop: 6 }}>
        <div><label>Minimum confidence (50–100)</label><input type="number" min="50" max="100" value={f.min} onChange={e => setF({ ...f, min: e.target.value })} /></div>
        <div><label>Never auto-send above lead value</label><input type="number" min="0" value={f.max} onChange={e => setF({ ...f, max: e.target.value })} /></div>
        <div><label>Daily auto-send cap</label><input type="number" min="0" max="500" value={f.cap} onChange={e => setF({ ...f, cap: e.target.value })} /></div>
      </div>
      <p><button onClick={() => save({ autosend_min_confidence: f.min, autosend_max_value: f.max, autosend_daily_cap: f.cap }, 'Auto-send thresholds saved.')}>Save thresholds</button></p>
      <label className="row"><span>Autopilot for cold leads: draft a nudge for leads silent 3+ days (and auto-send the safe ones)</span><input type="checkbox" checked={!!s.autopilot_cold_enabled} disabled={!s.autosend_enabled} onChange={e => save({ autopilot_cold_enabled: e.target.checked })} /></label>
      <p className="small mut">WhatsApp note: Meta only allows free-form text within 24 hours of the customer's last message. Without an approved template, proactive WhatsApp messages are never auto-sent; they wait for your approval. CSV imports are never auto-sent.</p>
    </div>
    <div className="card">
      <h3>Booking link &amp; response baseline</h3>
      <label>Booking link included in instant replies</label><input placeholder="https://cal.com/your-name" value={f.booking} onChange={e => setF({ ...f, booking: e.target.value })} />
      <label>How long did you typically take to reply before LeadRescue? (hours, optional)</label><input type="number" min="0" value={f.baseline} onChange={e => setF({ ...f, baseline: e.target.value })} />
      <p><button onClick={() => save({ booking_url: f.booking, baseline_response_hours: f.baseline === '' ? '' : Number(f.baseline) }, 'Saved.')}>Save</button></p>
    </div>
    <div className="card">
      <h3>Industry presets</h3>
      <p className="mut small">One click sets tone, thresholds, fallback and digest for your kind of business. Auto-send stays off until you switch it on above.</p>
      {presets.map(p => <div key={p.id} className="row" style={{ marginBottom: 8 }}><span><b>{p.name}</b><br /><span className="mut small">{p.blurb} Connect: {p.connect}.</span></span><button onClick={() => save(null, 'Preset applied. Review the settings below.', `/presets/${p.id}/apply`)}>Apply</button></div>)}
    </div>
    <div className="card">
      <h3>Daily win digest</h3>
      <label className="row"><span>Email me a summary of the last 24 hours (skipped on days with no activity)</span><input type="checkbox" checked={!!s.digest_enabled} onChange={e => save({ digest_enabled: e.target.checked })} /></label>
      <label>Send at or after this hour (UTC, 0–23)</label><input type="number" min="0" max="23" value={f.dh} onChange={e => setF({ ...f, dh: e.target.value })} />
      <p><button onClick={() => save({ digest_hour: f.dh }, 'Digest time saved.')}>Save time</button> <button onClick={async () => { try { const r = await api('/digest/test', { method: 'POST' }); setNotice('Test digest sent to ' + r.sent_to); } catch (e) { setNotice(e.message); } }}>Send me a test digest</button></p>
    </div>
    <div className="card">
      <h3>Email to WhatsApp fallback</h3>
      <p className="mut small">If an emailed lead gave a phone number and has not replied, a WhatsApp follow-up is drafted once. It follows the same safety rules, so it usually waits for your approval.</p>
      <label className="row"><span>Enable fallback</span><input type="checkbox" checked={!!s.fallback_enabled} onChange={e => save({ fallback_enabled: e.target.checked })} /></label>
      <label>Minutes to wait for a reply (1–60)</label><input type="number" min="1" max="60" value={f.fm} onChange={e => setF({ ...f, fm: e.target.value })} />
      <p><button onClick={() => save({ fallback_minutes: f.fm }, 'Fallback time saved.')}>Save</button></p>
    </div>
    {notice && <p className="mut">{notice}</p>}
  </>;
}
