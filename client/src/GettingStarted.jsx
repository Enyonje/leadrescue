import { useEffect, useState } from 'react';
import { api } from './api.js';

// First-win checklist. Shown on the dashboard until the customer has a real lead handled; it is the "what do I do now?" answer.
export default function GettingStarted({ go }) {
  const [a, setA] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const load = () => api('/activation').then(setA).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!a || a.complete) return null;
  const run = async s => {
    if (s.cta.action !== 'test-lead') return go(s.cta.view);
    setBusy(true); setMsg('');
    try { await api('/activation/test-lead', { method: 'POST' }); await load(); setMsg('Done. A reply was drafted for a test lead using your own email. Approve it in the Action Center and it will arrive in your inbox.'); }
    catch (e) { setMsg(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="card urgent" style={{ marginBottom: 14 }}>
      <h3>Get your first win · {a.done} of {a.total} done</h3>
      <div style={{ height: 6, background: '#e8f5f3', borderRadius: 4, margin: '6px 0 10px' }}><div style={{ width: `${(a.done / a.total) * 100}%`, height: '100%', background: '#087f73', borderRadius: 4 }} /></div>
      {a.steps.map(s => (
        <div key={s.key} className="act" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ opacity: s.done ? .55 : 1 }}>{s.done ? '✓' : '○'} {s.label}</span>
          {!s.done && s.key === a.next?.key && <button className="p" disabled={busy} onClick={() => run(s)}>{s.cta.text}</button>}
        </div>
      ))}
      {msg && <p className="ok" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}
