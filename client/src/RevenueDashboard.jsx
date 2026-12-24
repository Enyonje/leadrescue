import { useEffect, useMemo, useState } from 'react';
import { api, workspace } from './api.js';
import { money } from './util.js';

const STAGES = [
  ['researching','Researching'],['qualified','Qualified'],['contacted','Contacted'],
  ['replied','Replied'],['meeting','Meetings'],['proposal','Proposals'],['won','Won'],['lost','Lost']
];
const n = value => Number(value || 0);
const targetKey = () => `lr_sales_target_${workspace.get() || 'default'}`;

export default function RevenueDashboard() {
  const [data,setData] = useState(null);
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState('');
  const [target,setTarget] = useState(() => Number(localStorage.getItem(targetKey()) || 747));
  const [actionBusy,setActionBusy] = useState(null);
  const load = async () => {
    setBusy(true); setError('');
    try { setData(await api('/sales-revenue-dashboard')); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  useEffect(() => { load(); }, []);
  const summary = data?.summary || {};
  const stageMap = useMemo(() => Object.fromEntries((data?.stages || []).map(x => [x.stage,x])),[data]);
  const progress = Math.min(100, target > 0 ? n(summary.won_value) / target * 100 : 0);
  const maxMonth = Math.max(1,...(data?.monthly || []).map(x=>n(x.revenue)));
  const queueAction = async (id,action) => {
    setActionBusy(id); setError('');
    try { await api(`/sales-outreach-queue/${id}`,{method:'PATCH',body:{action}}); await load(); }
    catch(e) { setError(e.message); }
    finally { setActionBusy(null); }
  };
  const saveTarget = value => { const amount=Math.max(1,Number(value)||1); setTarget(amount); localStorage.setItem(targetKey(),String(amount)); };

  return <section>
    <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}>
      <div><h2 style={{marginBottom:4}}>Revenue dashboard</h2><p className="mut">Measure the sales pipeline, customer conversions and follow-up workload for this workspace.</p></div>
      <button onClick={load} disabled={busy}>{busy?'Refreshing…':'Refresh metrics'}</button>
    </div>
    {error&&<p className="late">{error}</p>}
    {busy&&!data?<div className="card">Loading revenue metrics…</div>:data&&<>
      <div className="hero-rev">
        <div><div className="rev-label">Won installation revenue</div><div className="rev-num">{money(summary.won_value)}</div><div className="mut">Recorded value of won prospects</div></div>
        <div className="rev-side">
          <div><div className="mut">Won this month</div><b>{money(summary.won_this_month)}</b></div>
          <div><div className="mut">Open pipeline</div><b>{money(summary.pipeline_value)}</b></div>
          <div><div className="mut">Won customers</div><b>{n(summary.won_count)}</b></div>
        </div>
        <div className="rev-split">
          <div className="row" style={{alignItems:'center',justifyContent:'space-between'}}><b>First three installation customers target</b><span>{money(summary.won_value)} / {money(target)}</span></div>
          <div className="bar" style={{height:12,margin:'9px 0'}}><div style={{width:`${progress}%`,background:'#7cf5c8'}} /></div>
          <div className="row" style={{alignItems:'center'}}><span className="mut small">{progress.toFixed(0)}% of target</span><label style={{margin:0,display:'flex',gap:8,alignItems:'center',color:'white'}}>Target ($)<input aria-label="Revenue target in dollars" type="number" min="1" value={target} onChange={e=>saveTarget(e.target.value)} style={{width:120,background:'white',color:'#17212b'}} /></label></div>
        </div>
      </div>
      <div className="grid" style={{marginBottom:16}}>
        <Metric label="Total prospects" value={n(summary.total_prospects)} />
        <Metric label="Active prospects" value={n(summary.active_prospects)} />
        <Metric label="Contacted" value={n(summary.contacted_count)} />
        <Metric label="Replies" value={n(summary.replied_count)} />
        <Metric label="Meetings" value={n(summary.meeting_count)} />
        <Metric label="Proposals" value={n(summary.proposal_count)} />
        <Metric label="Overdue follow-ups" value={n(summary.overdue_followups)} alert={n(summary.overdue_followups)>0} />
        <Metric label="Prospect-to-won rate" value={`${n(summary.total_prospects)?(n(summary.won_count)/n(summary.total_prospects)*100).toFixed(1):'0.0'}%`} />
      </div>
      <div className="grid2">
        <div className="card">
          <h3>Pipeline by stage</h3><p className="mut small">Current prospect counts and potential deal value.</p>
          {STAGES.map(([key,label])=>{const item=stageMap[key]||{};const count=n(item.count);const width=n(summary.total_prospects)?count/n(summary.total_prospects)*100:0;return <div key={key} style={{margin:'13px 0'}}><div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><b>{label}</b><span className="mut small">{count} · {money(item.value)}</span></div><div className="bar"><div style={{width:`${width}%`}} /></div></div>;})}
        </div>
        <div className="card">
          <h3>Won revenue · last six months</h3><p className="mut small">Based on the date a prospect was moved into Won.</p>
          {(data.monthly||[]).map(m=><div key={m.month_key} style={{margin:'16px 0'}}><div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><b>{m.label}</b><span>{money(m.revenue)} · {m.deals} deals</span></div><div className="bar" style={{height:12}}><div style={{width:`${n(m.revenue)/maxMonth*100}%`}} /></div></div>)}
        </div>
      </div>
      <div className="card" style={{marginTop:16}}>
        <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><div><h3>Upcoming outreach reminders</h3><p className="mut small">Manual tasks only. LeadRescue does not send these messages.</p></div><span className="tag">{data.upcoming?.length||0} scheduled</span></div>
        {!data.upcoming?.length?<p className="mut">No scheduled outreach reminders.</p>:(data.upcoming||[]).map(item=><div className="act" key={item.id} style={{alignItems:'center',flexWrap:'wrap'}}>
          <div style={{flex:'2 1 260px'}}><b>{item.company}</b><div className="mut small">{item.channel} · Step {item.step_no} · {item.subject||'Follow-up'}</div><div className="mut small">{new Date(item.scheduled_at).toLocaleString()}</div>{item.outreach_opted_out_at&&<span className="late small">Opted out — sending blocked</span>}</div>
          <button disabled={!!actionBusy||!!item.outreach_opted_out_at} onClick={()=>queueAction(item.id,'sent')}>{actionBusy===item.id?'Saving…':'Mark sent'}</button>
          <button disabled={!!actionBusy} onClick={()=>queueAction(item.id,'cancelled')}>Cancel</button>
        </div>)}
      </div>
      <p className="mut small" style={{marginTop:12}}>Reporting note: won revenue is based on the prospect's estimated installation value when marked Won. It is pipeline tracking, not verified payment collection. The target is saved in this browser for the current workspace.</p>
    </>}
  </section>;
}

function Metric({label,value,alert=false}) { return <div className="card"><div className="mut">{label}</div><div className={`big ${alert?'late':''}`}>{value}</div></div>; }
