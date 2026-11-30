import { useEffect, useState } from 'react';
import { api, tok, parseCsv, workspace } from './api.js';

const STATUSES = ['new', 'contacted', 'quote sent', 'won', 'lost'];
const PLANS = [
  { id: 'free', name: 'Free', price: 0, note: '10 leads, basic follow-ups' },
  { id: 'starter', name: 'Starter', price: 9, note: 'cc' },
  { id: 'growth', name: 'Growth', price: 19, note: '500 leads, AI drafts when configured' },
  { id: 'business', name: 'Business', price: 49, note: '2,000 leads, team-ready pipeline' },
  { id: 'agency', name: 'Agency', price: 99, note: '20,000 leads + client workspaces' },
];
const money = n => '$' + Math.round(n || 0).toLocaleString();
const today = () => new Date().toISOString().slice(0, 10);
const localDateTime = d => { const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return x.toISOString().slice(0, 16); };

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState('dash');
  const [workspaces, setWorkspaces] = useState([]);

  useEffect(() => {
    if (!tok.get()) return setReady(true);
    api('/me').then(u => { setUser(u); }).catch(() => tok.set(null)).finally(() => setReady(true));
  }, []);

  useEffect(() => { if (user?.id) api('/workspaces').then(setWorkspaces).catch(() => { }); }, [user?.id, user?.workspace?.id]);

  if (!ready) return <p className="center">Loading…</p>;
  if (!user) return <Auth onAuth={(t, u) => { tok.set(t); workspace.set(u.workspace?.id); setUser(u); }} />;

  const tabs = [['dash', 'Dashboard'], ['leads', 'Leads'], ['queue', 'Outreach queue'], ['follow', 'Follow-ups'], ['agency', 'Agency'], ['price', 'Pricing']];
  const logout = () => { tok.set(null); workspace.set(null); setUser(null); setWorkspaces([]); };
  const refreshUser = () => api('/me').then(setUser);
  const switchWorkspace = async id => { workspace.set(id); const u = await api('/me'); setUser(u); setView('dash'); };

  return (
    <>
      <header>
        <div className="logo">Lead<span>Rescue</span> AI <small className="mut">· {user.workspace?.name || user.biz}</small></div>
        <nav>
          {tabs.map(([k, v]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{v}</button>)}
          <button onClick={logout}>Log out</button>
        </nav>
      </header>
      <main>
        {view === 'dash' && <Dashboard key={user.workspace?.id} user={user} setUser={setUser} go={setView} />}
        {view === 'leads' && <Leads key={user.workspace?.id} user={user} go={setView} />}
        {view === 'queue' && <OutreachQueue key={user.workspace?.id} />}
        {view === 'follow' && <FollowUps key={user.workspace?.id} />}
        {view === 'agency' && <Agency key={user.workspace?.id} user={user} workspaces={workspaces} reload={() => api('/workspaces').then(setWorkspaces)} switchWorkspace={switchWorkspace} />}
        {view === 'price' && <Pricing user={user} refresh={refreshUser} />}
      </main>
    </>
  );
}

function Calculator() {
  const [v, setV] = useState({ a: 50, b: 40, c: 200, d: 20 });
  const set = k => e => setV({ ...v, [k]: +e.target.value || 0 });
  const leak = v.a * (v.b / 100) * v.c * (v.d / 100);
  return (
    <div className="card">
      <h3>Free sales-leak calculator</h3>
      <div className="row">
        <div><label>Enquiries / month</label><input type="number" value={v.a} onChange={set('a')} /></div>
        <div><label>% never followed up</label><input type="number" value={v.b} onChange={set('b')} /></div>
        <div><label>Average sale ($)</label><input type="number" value={v.c} onChange={set('c')} /></div>
        <div><label>Close rate (%)</label><input type="number" value={v.d} onChange={set('d')} /></div>
      </div>
      <p>Sales leaking away: <span className="big">{money(leak)}</span> / month</p>
    </div>
  );
}

function Auth({ onAuth }) {
  const resetToken = new URLSearchParams(location.search).get('reset');
  const [mode, setMode] = useState(resetToken ? 'reset' : 'register');
  const [f, setF] = useState({ email: '', password: '', biz: '' });
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const switchTo = m => { setMode(m); setErr(''); setInfo(''); };
  const submit = async e => {
    e.preventDefault(); setErr(''); setInfo(''); setBusy(true);
    try {
      if (mode === 'forgot') {
        await api('/auth/forgot', { method: 'POST', body: { email: f.email } });
        setInfo('If that email has an account, a reset link is on its way. Check your inbox.');
      } else if (mode === 'reset') {
        const d = await api('/auth/reset', { method: 'POST', body: { token: resetToken, password: f.password } });
        history.replaceState(null, '', location.pathname);
        workspace.set(null); tok.set(d.token);
        const invite = new URLSearchParams(location.search).get('invite');
        if (invite) { await api('/workspaces/accept-invite', { method: 'POST', body: { token: invite } }); history.replaceState(null, '', location.pathname); }
        onAuth(d.token, d.user);
      } else {
        const d = await api(`/auth/${mode}`, { method: 'POST', body: f });
        workspace.set(null); tok.set(d.token);
        const invite = new URLSearchParams(location.search).get('invite');
        if (invite) { await api('/workspaces/accept-invite', { method: 'POST', body: { token: invite } }); history.replaceState(null, '', location.pathname); }
        onAuth(d.token, d.user);
      }
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  const titles = { register: 'Start free (10 leads)', login: 'Welcome back', forgot: 'Reset your password', reset: 'Choose a new password' };
  return (
    <main>
      <div className="hero">
        <h1>Your business is losing customers.<br />We’ll help you find them.</h1>
        <p>Add your leads, see who went cold, and send AI-written follow-ups by email or WhatsApp. No integrations needed.</p>
      </div>
      <div className="grid2">
        <form className="card" onSubmit={submit}>
          <h3>{titles[mode]}</h3>
          {mode === 'register' && <><label>Business name</label><input value={f.biz} onChange={e => setF({ ...f, biz: e.target.value })} /></>}
          {mode !== 'reset' && <><label>Email</label><input type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></>}
          {mode !== 'forgot' && <><label>{mode === 'reset' ? 'New password' : 'Password'} (8+ characters)</label><input type="password" required value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></>}
          {err && <p className="late">{err}</p>}
          {info && <p className="ok">{info}</p>}
          <p>
            <button className="p" disabled={busy}>{{ register: 'Create account', login: 'Log in', forgot: 'Send reset link', reset: 'Set password and log in' }[mode]}</button>{' '}
            {mode !== 'reset' && <button type="button" onClick={() => switchTo(mode === 'register' ? 'login' : 'register')}>{mode === 'register' ? 'I have an account' : 'Create account'}</button>}
          </p>
          {mode === 'login' && <p className="small"><a href="#" onClick={e => { e.preventDefault(); switchTo('forgot'); }}>Forgot password?</a></p>}
        </form>
        <Calculator />
      </div>
    </main>
  );
}

function Dashboard({ user, setUser, go }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [biz, setBiz] = useState(user.biz);
  useEffect(() => { api('/stats').then(setS).catch(e => setErr(e.message)); }, []);
  if (!s) return <p>{err || 'Loading…'}</p>;
  const cards = [
    ['Leads', `${s.leads}/${s.limit}`], ['Gone cold (3+ days)', s.cold, 'late'], ['Revenue at risk', money(s.at_risk)],
    ['Open pipeline', money(s.pipeline)], ['Recovered revenue', money(s.recovered), 'ok'], ['Total won', money(s.won)],
  ];
  return (
    <>
      <h2>Dashboard</h2>
      <div className="grid">{cards.map(([a, b, c]) => <div className="card" key={a}><div className="mut">{a}</div><div className={'big ' + (c || '')}>{b}</div></div>)}</div>
      <h2>Reminders due</h2>
      <div className="card">
        {s.due.length ? s.due.map(l => <div key={l.id}>{l.name} <span className="late">due {l.next_followup}</span> <button onClick={() => go('follow')}>Follow up</button></div>)
          : <span className="mut">Nothing due. Set a “next follow-up” date on a lead.</span>}
      </div>
      <h2>Business name <span className="mut small">(used in messages)</span></h2>
      <div className="row"><input value={biz} onChange={e => setBiz(e.target.value)} />
        <button onClick={() => api('/me', { method: 'PATCH', body: { biz } }).then(setUser)}>Save</button></div>
    </>
  );
}

const blank = { name: '', contact: '', value: '', status: 'new', notes: '', last_contact: today(), next_followup: '' };

function Leads({ user, go }) {
  const [leads, setLeads] = useState([]);
  const [f, setF] = useState(blank);
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(null);
  const load = () => api('/leads').then(setLeads);
  useEffect(() => { load(); }, []);
  const fail = e => { if (e.status === 402) { alert(e.message); go('price'); } else setMsg(e.message); };
  const add = async () => {
    setMsg(''); try {
      if (editing) await api(`/leads/${editing}`, { method: 'PATCH', body: f });
      else await api('/leads', { method: 'POST', body: f });
      setF(blank); setEditing(null); load();
    } catch (e) { fail(e); }
  };
  const upd = (id, patch) => api(`/leads/${id}`, { method: 'PATCH', body: patch }).then(load);
  const del = id => { if (confirm('Delete this lead permanently?')) api(`/leads/${id}`, { method: 'DELETE' }).then(load).catch(fail); };
  const edit = l => { setEditing(l.id); setF({ name: l.name, contact: l.contact || '', value: l.value || '', status: l.status, notes: l.notes || '', last_contact: l.last_contact?.slice(0, 10) || today(), next_followup: l.next_followup?.slice(0, 10) || '' }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const importCsv = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('CSV must be 1 MB or smaller.');
      const d = await api('/leads/bulk', { method: 'POST', body: { leads: parseCsv(await file.text()) } });
      setMsg(`Imported ${d.imported}, created ${d.queued || 0} personalised outreach drafts${d.skipped ? `, skipped ${d.skipped} (plan limit or missing name)` : ''}. Review them in Outreach queue.`);
      load();
    } catch (err) { fail(err); } finally { e.target.value = ''; }
  };
  const k = key => e => setF({ ...f, [key]: e.target.value });
  return (
    <>
      <h2>Add lead</h2>
      <div className="card">
        <div className="row">
          <div><label>Name</label><input value={f.name} onChange={k('name')} /></div>
          <div><label>Email / phone</label><input value={f.contact} onChange={k('contact')} /></div>
          <div><label>Value ($)</label><input type="number" value={f.value} onChange={k('value')} /></div>
          <div><label>Status</label><select value={f.status} onChange={k('status')}>{STATUSES.map(s => <option key={s}>{s}</option>)}</select></div>
        </div>
        <label>Notes or pasted conversation</label><textarea rows="3" value={f.notes} onChange={k('notes')} />
        <div className="row">
          <div><label>Last contact</label><input type="date" value={f.last_contact} onChange={k('last_contact')} /></div>
          <div><label>Next follow-up</label><input type="date" value={f.next_followup} onChange={k('next_followup')} /></div>
        </div>
        <p>
          <button className="p" onClick={add}>{editing ? "Save changes" : "Add lead"}</button>{" "}{editing && <button onClick={() => { setEditing(null); setF(blank); }}>Cancel edit</button>}{' '}
          <label className="btn">Import CSV<input type="file" accept=".csv" hidden onChange={importCsv} /></label>{' '}
          <span className="mut small">Columns: name, contact, value, status, notes, last_contact, next_followup</span>
        </p>
        {msg && <p className="late">{msg}</p>}
      </div>
      <h2>Leads ({leads.length}/{user.limit})</h2>
      <div className="card tw">
        <table>
          <thead><tr><th>Name</th><th>Status</th><th>Value</th><th>Score</th><th>Last contact</th><th>Actions</th></tr></thead>
          <tbody>
            {leads.map(l => (
              <tr key={l.id}>
                <td>{l.name}<br /><span className="mut small">{l.contact}</span></td>
                <td><select value={l.status} onChange={e => upd(l.id, { status: e.target.value })}>{STATUSES.map(s => <option key={s}>{s}</option>)}</select></td>
                <td>{money(l.value)}</td><td>{l.score}</td>
                <td className={l.stale ? 'late' : ''}>{l.days_silent}d ago</td>
                <td><button onClick={() => edit(l)}>Edit</button> <button onClick={() => api(`/leads/${l.id}/replied`, { method: 'POST' }).then(load).catch(fail)}>Mark replied</button> <button onClick={() => { if (confirm('Stop all future outreach to this lead?')) api(`/leads/${l.id}/opt-out`, { method: 'POST' }).then(load).catch(fail); }}>Opt out</button> <button onClick={() => del(l.id)}>Delete</button></td>
              </tr>
            ))}
            {!leads.length && <tr><td colSpan="6" className="mut">No leads yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function OutreachQueue() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [edits, setEdits] = useState({});
  const load = () => api('/outreach').then(setItems).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  const save = async d => {
    const edit = edits[d.id] || {};
    setBusy(String(d.id)); setError('');
    try { await api(`/outreach/${d.id}`, { method: 'PATCH', body: { body: edit.body ?? d.body, subject: edit.subject ?? d.subject } }); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const send = async id => {
    setBusy(String(id)); setError('');
    try { await api(`/outreach/${id}/send`, { method: 'POST' }); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  const schedule = async id => {
    const value = prompt('Schedule for (local date/time), e.g. 2026-12-02T10:00');
    if (!value) return;
    setBusy(String(id)); setError('');
    try { await api(`/outreach/${id}/schedule`, { method: 'POST', body: { scheduled_at: new Date(value).toISOString() } }); await load(); }
    catch (e) { setError(e.message); } finally { setBusy(''); }
  };
  if (!items) return <p>{error || 'Loading outreach drafts…'}</p>;
  const visible = items.filter(x => ['draft','failed','scheduled'].includes(x.status));
  return <>
    <h2>Outreach queue</h2>
    <p className="mut">New CSV imports are analysed and personalised drafts are queued here. Review each draft before sending or scheduling.</p>
    {visible.map(d => <div className="card" key={d.id} style={{ marginBottom: 12 }}>
      <div className="row"><div><b>{d.lead_name}</b> <span className="tag">{d.channel}</span> <span className="tag">{d.status}</span><div className="mut small">{d.recipient} · {money(d.lead_value)}</div></div></div>
      {d.subject && <><label>Subject</label><input value={edits[d.id]?.subject ?? d.subject} onChange={e => setEdits(v => ({...v,[d.id]:{...v[d.id],subject:e.target.value}}))} /></>}
      <label>Message</label><textarea rows="6" value={edits[d.id]?.body ?? d.body} onChange={e => setEdits(v => ({...v,[d.id]:{...v[d.id],body:e.target.value}}))} />
      {d.error && <p className="late">{d.error}</p>}
      {d.status !== 'scheduled' && <p><button disabled={!!busy} onClick={() => save(d)}>Save edits</button>{' '}<button className="p" disabled={!!busy} onClick={() => send(d.id)}>{busy === String(d.id) ? 'Sending…' : 'Approve & send now'}</button>{' '}<button disabled={!!busy} onClick={() => schedule(d.id)}>Schedule send</button></p>}
    </div>)}
    {!visible.length && <div className="card mut">No drafts waiting for review.</div>}
    {error && <p className="late">{error}</p>}
  </>;
}

function FollowUps() {
  const [leads, setLeads] = useState(null);
  const [scheduled, setScheduled] = useState([]);
  const [error, setError] = useState('');
  const load = () => Promise.all([api('/leads'), api('/scheduled')]).then(([all, jobs]) => { const pending = new Set(jobs.filter(j => ['pending', 'processing'].includes(j.status)).map(j => Number(j.lead_id))); setLeads(all.filter(l => !pending.has(Number(l.id)) && (l.stale || (l.next_followup && l.next_followup.slice(0, 10) <= today())))); setScheduled(jobs); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);
  const cancel = async id => { try { await api(`/scheduled/${id}`, { method: 'DELETE' }); load(); } catch (e) { setError(e.message); } };
  if (!leads) return <p>{error || 'Loading…'}</p>;
  return <>
    <h2>Follow-ups to send</h2><p className="mut">Review messages, send immediately, or schedule automatic delivery. Scheduled sends run while the API worker is online.</p>
    {leads.map(l => <FollowCard key={l.id} lead={l} done={load} />)}
    {!leads.length && <div className="card mut">No cold leads right now. 🎉</div>}
    <h2>Scheduled deliveries</h2><div className="card tw"><table><thead><tr><th>Lead</th><th>Channel</th><th>Scheduled</th><th>Status</th><th>Action</th></tr></thead><tbody>
      {scheduled.map(j => <tr key={j.id}><td>{j.name}</td><td>{j.channel}</td><td>{new Date(j.scheduled_at).toLocaleString()}</td><td className={j.status === 'failed' ? 'late' : j.status === 'sent' ? 'ok' : ''}>{j.status}{j.error ? ` — ${j.error}` : ''}</td><td>{j.status === 'pending' && <button onClick={() => cancel(j.id)}>Cancel</button>}</td></tr>)}
      {!scheduled.length && <tr><td colSpan="5" className="mut">No scheduled messages yet.</td></tr>}
    </tbody></table></div>
    {error && <p className="late">{error}</p>}
  </>;
}

function FollowCard({ lead: l, done }) {
  const [ch, setCh] = useState('email');
  const [text, setText] = useState('');
  const [subject, setSubject] = useState(`Following up — ${l.name}`);
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [sendAt, setSendAt] = useState(localDateTime(new Date(Date.now() + 3600000)));
  useEffect(() => {
    setText('Writing…');
    api(`/leads/${l.id}/message?channel=${ch}`).then(d => { let draft = d.text || ''; if (ch === 'email' && draft.startsWith('Subject: ')) { const lines = draft.split('\n'); setSubject(lines[0].slice(9).trim()); draft = lines.slice(2).join('\n').trim(); } setText(draft); setSrc(d.source); }).catch(e => setText(e.message));
  }, [l.id, ch]);
  const send = async () => {
    setBusy(true); setNotice('');
    try {
      await api(`/leads/${l.id}/send`, { method: 'POST', body: { channel: ch, text, subject } });
      setNotice(`${ch === 'email' ? 'Email' : 'WhatsApp message'} sent successfully.`); done();
    } catch (e) { setNotice(e.message); } finally { setBusy(false); }
  };
  const schedule = async () => { setBusy(true); setNotice(''); try { const d = await api(`/leads/${l.id}/schedule`, { method: 'POST', body: { channel: ch, text, subject, scheduled_at: new Date(sendAt).toISOString() } }); setNotice(`Scheduled for ${new Date(d.scheduled_at).toLocaleString()}.`); done(); } catch (e) { setNotice(e.message); } finally { setBusy(false); } };
  const wa = () => window.open(`https://wa.me/${(l.contact || '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`, '_blank');
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <b>{l.name}</b> <span className="tag">{l.status}</span> <span className="tag">score {l.score}</span>{' '}
      <span className="late">{l.days_silent} days silent</span> · {money(l.value)}
      {ch === 'email' && <><label>Email subject</label><input value={subject} onChange={e => setSubject(e.target.value)} /></>}
      <textarea className="msg" rows="7" value={text} onChange={e => setText(e.target.value)} />
      <div className="mut small">{src === 'ai' ? 'AI-written' : 'Template'} · review and edit before sending. Sending requires configured provider credentials.</div>
      {notice && <p className={notice.includes('successfully') ? 'ok' : 'late'}>{notice}</p>}
      <p>
        <button onClick={() => { setCh(ch === 'email' ? 'whatsapp' : 'email'); setNotice(''); }}>Switch to {ch === 'email' ? 'WhatsApp' : 'email'}</button>{' '}
        <button onClick={() => navigator.clipboard?.writeText(text)}>Copy</button>{' '}
        {ch === 'whatsapp' && <button onClick={wa}>Open WhatsApp Web</button>}{' '}
        <button className="p" disabled={busy || !text.trim()} onClick={send}>{busy ? 'Sending…' : `Send ${ch === 'email' ? 'email' : 'WhatsApp'} now`}</button>
        <input aria-label="Schedule send" type="datetime-local" value={sendAt} onChange={e => setSendAt(e.target.value)} style={{ maxWidth: 220 }} />
        <button disabled={busy || !text.trim()} onClick={schedule}>Schedule automatic send</button>
        <button onClick={() => api(`/leads/${l.id}/sent`, { method: 'POST' }).then(done).catch(e => setNotice(e.message))}>Mark sent manually</button>
      </p>
    </div>
  );
}

function Agency({ user, workspaces, reload, switchWorkspace }) {
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [role, setRole] = useState('member');
  const [members, setMembers] = useState([]); const [notice, setNotice] = useState('');
  const loadMembers = () => api(`/workspaces/${user.workspace.id}/members`).then(setMembers).catch(e => setNotice(e.message));
  useEffect(() => { if (user.workspace?.id) loadMembers(); }, [user.workspace?.id]);
  const create = async () => { try { const w = await api('/workspaces', { method: 'POST', body: { name } }); setName(''); await reload(); await switchWorkspace(w.id); } catch (e) { setNotice(e.message); } };
  const invite = async () => { try { const r = await api(`/workspaces/${user.workspace.id}/invites`, { method: 'POST', body: { email, role } }); setNotice(r.message); setEmail(''); } catch (e) { setNotice(e.message); } };
  const remove = async id => { if (!confirm('Remove this member from the workspace?')) return; try { await api(`/workspaces/${user.workspace.id}/members/${id}`, { method: 'DELETE' }); loadMembers(); } catch (e) { setNotice(e.message); } };
  return <>
    <h2>Agency workspaces</h2><p className="mut">Manage separate client workspaces. Members only see workspaces they belong to.</p>
    <div className="card"><h3>Your workspaces</h3>{workspaces.map(w => <div className="row" key={w.id} style={{ marginTop: 8 }}><div><b>{w.name}</b><div className="mut small">{w.plan} · {w.role}</div></div><button className={w.id === user.workspace.id ? 'p' : ''} onClick={() => switchWorkspace(w.id)}>{w.id === user.workspace.id ? 'Current' : 'Switch workspace'}</button></div>)}</div>
    <div className="grid2" style={{ marginTop: 14 }}><div className="card"><h3>Create workspace</h3><p className="mut small">Requires Business or Agency subscription.</p><label>Workspace / client name</label><input value={name} onChange={e => setName(e.target.value)} placeholder="Client company" /><p><button className="p" onClick={create}>Create workspace</button></p></div>
      <div className="card"><h3>Invite a teammate</h3><label>Email address</label><input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="teammate@example.com" /><label>Role</label><select value={role} onChange={e => setRole(e.target.value)}><option value="member">Member</option><option value="admin">Admin</option></select><p><button className="p" onClick={invite}>Send invitation</button></p></div></div>
    <h2>Current workspace members</h2><div className="card">{members.map(m => <div className="row" key={m.id}><div>{m.email}<div className="mut small">{m.role}</div></div>{m.id !== user.id && user.workspace.role === 'owner' && <button onClick={() => remove(m.id)}>Remove</button>}</div>)}{!members.length && <span className="mut">No members found.</span>}</div>
    {notice && <p className="late">{notice}</p>}
  </>;
}

function Pricing({ user, refresh }) {
  const [busy, setBusy] = useState(''); const [error, setError] = useState('');
  const checkout = async id => { setBusy(id); setError(''); try { const d = await api('/billing/checkout', { method: 'POST', body: { plan: id } }); location.href = d.url; } catch (e) { setError(e.message); setBusy(''); } };
  const test = id => api('/dev/plan', { method: 'POST', body: { plan: id } }).then(refresh);
  return <>
    <h2>Pricing</h2>
    <div className="grid">
      {PLANS.map(p => <div className={'card ' + (user.plan === p.id ? 'cur' : '')} key={p.id}>
        <h3>{p.name}</h3><div className="price">${p.price}<small>/mo</small></div><ul><li>{p.note}</li></ul>
        {user.plan === p.id ? <span className="ok">Current plan</span> : p.id !== 'free' && <button className="p" disabled={!!busy} onClick={() => checkout(p.id)}>{busy === p.id ? 'Opening checkout…' : `Choose ${p.name}`}</button>}
        {import.meta.env.DEV && p.id !== 'free' && <p><button onClick={() => test(p.id)}>Test-switch (dev only)</button></p>}
      </div>)}
    </div>
    {error && <p className="late">{error}</p>}
    <p className="mut small">Payments are processed securely by Paddle. Your subscription changes only after a verified provider webhook is received.</p>
  </>;
}
