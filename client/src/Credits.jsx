import { useEffect, useState } from 'react';
import { api } from './api.js';

export default function Credits({ plan, refresh }) {
  const [c, setC] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState('');
  const load = () => api('/credits').then(setC).catch(e => setErr(e.message));
  useEffect(() => { load(); }, [plan]);
  if (!c) return err ? <p className="late">{err}</p> : null;
  const activate = async () => { setBusy('a'); setErr(''); try { await api('/billing/payg/activate', { method: 'POST' }); await load(); await refresh?.(); } catch (e) { setErr(e.message); } finally { setBusy(''); } };
  const buy = async id => { setBusy(id); setErr(''); try { const d = await api('/billing/checkout', { method: 'POST', body: { pack: id } }); location.href = d.url; } catch (e) { setErr(e.message); setBusy(''); } };
  const on = c.plan === 'payg';
  return <div className="card" style={{ marginTop: 16 }}>
    <h3>Pay-as-you-recover <span className="tag">no monthly fee</span></h3>
    <p className="mut">Try LeadRescue with zero commitment. You start with {c.welcome_credits} free credits, and one credit is used each time a message is actually sent. Drafts, reviews, captured leads and failed sends are free.</p>
    {c.plan === 'free' && <button className="p" disabled={!!busy} onClick={activate}>{busy === 'a' ? 'Activating…' : `Start with ${c.welcome_credits} free credits`}</button>}
    {on && <p><span className="big ok">{c.credits}</span> <span className="mut">credits left</span></p>}
    {(on || c.plan === 'free') && <div className="grid" style={{ marginTop: 10 }}>{c.packs.map(p => <div key={p.id} className="card"><b>{p.credits} credits</b><div className="price">${p.usd}</div><div className="mut small">${p.per_message_usd.toFixed(2)} per message sent</div>
      <button disabled={!!busy || !p.available} onClick={() => buy(p.id)}>{p.available ? (busy === p.id ? 'Opening checkout…' : 'Buy pack') : 'Not configured'}</button></div>)}</div>}
    {!['free', 'payg'].includes(c.plan) && <p className="mut small">You are on a subscription plan, which already includes sending.</p>}
    {err && <p className="late">{err}</p>}
  </div>;
}
