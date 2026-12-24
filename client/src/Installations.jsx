import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';

const today = () => new Date().toISOString().slice(0,10);
const fmt = (value,currency='USD') => `${currency} ${Number(value||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const STATUSES = [['onboarding','Onboarding'],['in_progress','In progress'],['completed','Completed'],['paused','Paused'],['cancelled','Cancelled']];
const METHODS = [['bank_transfer','Bank transfer'],['mobile_money','Mobile money'],['card','Card'],['cash','Cash'],['other','Other']];

export default function Installations(){
  const [rows,setRows]=useState([]),[prospects,setProspects]=useState([]),[summary,setSummary]=useState(null);
  const [selected,setSelected]=useState(null),[tasks,setTasks]=useState([]),[payments,setPayments]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [form,setForm]=useState({prospect_id:'',package_name:'Growth installation',agreed_amount:'249',currency:'USD',start_date:today(),target_date:'',scope:'Lead capture review, follow-up workflow setup, testing and handover.',notes:''});
  const [payment,setPayment]=useState({amount:'',method:'bank_transfer',reference:'',paid_at:today(),notes:''});
  const load=async()=>{setError('');try{const [i,p,s]=await Promise.all([api('/sales-installations'),api('/sales-prospects'),api('/sales-installation-summary')]);setRows(i);setProspects(p);setSummary(s);if(selected){const fresh=i.find(x=>String(x.id)===String(selected.id));if(fresh)setSelected(fresh);}}catch(e){setError(e.message);}};
  useEffect(()=>{load();},[]);
  const wonProspects=useMemo(()=>prospects.filter(p=>p.stage==='won'&&!rows.some(i=>String(i.prospect_id)===String(p.id))),[prospects,rows]);
  const open=async item=>{setSelected(item);setError('');try{const [t,p]=await Promise.all([api(`/sales-installations/${item.id}/tasks`),api(`/sales-installations/${item.id}/payments`)]);setTasks(t);setPayments(p);}catch(e){setError(e.message);}};
  const create=async e=>{e.preventDefault();setBusy(true);setError('');setNotice('');try{const result=await api('/sales-installations',{method:'POST',body:form});setForm(v=>({...v,prospect_id:'',target_date:'',notes:''}));await load();await open(result);setNotice('Installation created with an eight-step onboarding checklist.');}catch(e){setError(e.message);}finally{setBusy(false);}};
  const updateTask=async(task,status)=>{try{const updated=await api(`/sales-installation-tasks/${task.id}`,{method:'PATCH',body:{status}});setTasks(v=>v.map(t=>t.id===updated.id?updated:t));await load();}catch(e){setError(e.message);}};
  const updateStatus=async status=>{if(!selected)return;try{await api(`/sales-installations/${selected.id}`,{method:'PATCH',body:{status,target_date:selected.target_date,scope:selected.scope,notes:selected.notes}});await load();setNotice('Installation status updated.');}catch(e){setError(e.message);}};
  const addPayment=async e=>{e.preventDefault();if(!selected)return;setBusy(true);setError('');try{await api(`/sales-installations/${selected.id}/payments`,{method:'POST',body:payment});setPayment({amount:'',method:'bank_transfer',reference:'',paid_at:today(),notes:''});const p=await api(`/sales-installations/${selected.id}/payments`);setPayments(p);await load();setNotice('Payment recorded. This is a manual record, not a payment processed by LeadRescue.');}catch(e){setError(e.message);}finally{setBusy(false);}};
  const paid=Number(selected?.paid_amount||0),balance=Number(selected?.balance||0);
  return <section>
    <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><div><h2 style={{marginBottom:4}}>Customer onboarding & payments</h2><p className="mut">Turn won prospects into delivered installations. Record actual receipts manually; no payment is processed here.</p></div><button onClick={load} disabled={busy}>Refresh</button></div>
    {error&&<p className="late">{error}</p>}{notice&&<p className="ok">{notice}</p>}
    <div className="grid" style={{marginBottom:16}}>
      <Metric label="Installations" value={summary?.installations??'—'}/><Metric label="Contracted" value={currencyTotals('contracted',summary?.currencies)}/><Metric label="Collected" value={currencyTotals('collected',summary?.currencies)}/><Metric label="Outstanding" value={currencyTotals('outstanding',summary?.currencies)}/><Metric label="Completed" value={summary?.completed??'—'}/>
    </div>
    <div className="grid2">
      <form className="card" onSubmit={create}>
        <h3>Start a customer installation</h3><p className="mut small">Only prospects marked Won can be converted. Each customer can have one installation record.</p>
        <label>Won customer</label><select required value={form.prospect_id} onChange={e=>setForm({...form,prospect_id:e.target.value})}><option value="">Select a won prospect</option>{wonProspects.map(p=><option key={p.id} value={p.id}>{p.company} · {fmt(p.estimated_value)}</option>)}</select>
        <label>Package</label><input required value={form.package_name} onChange={e=>setForm({...form,package_name:e.target.value})}/>
        <div className="row"><div><label>Agreed amount</label><input type="number" min="0.01" step="0.01" required value={form.agreed_amount} onChange={e=>setForm({...form,agreed_amount:e.target.value})}/></div><div><label>Currency (ISO code)</label><input maxLength="3" required value={form.currency} onChange={e=>setForm({...form,currency:e.target.value.toUpperCase()})}/></div></div>
        <div className="row"><div><label>Start date</label><input type="date" value={form.start_date} onChange={e=>setForm({...form,start_date:e.target.value})}/></div><div><label>Target handover date</label><input type="date" value={form.target_date} onChange={e=>setForm({...form,target_date:e.target.value})}/></div></div>
        <label>Agreed scope</label><textarea rows="3" value={form.scope} onChange={e=>setForm({...form,scope:e.target.value})}/>
        <label>Internal notes</label><textarea rows="2" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/>
        <button className="p" disabled={busy||!wonProspects.length}>{busy?'Saving…':'Create installation & checklist'}</button>
        {!wonProspects.length&&<p className="mut small">No eligible Won prospects without an installation. Update the sales pipeline first.</p>}
      </form>
      <div className="card"><h3>Installation register</h3>{!rows.length?<p className="mut">No customer installations yet.</p>:rows.map(item=><button key={item.id} onClick={()=>open(item)} style={{display:'block',width:'100%',textAlign:'left',margin:'8px 0',borderColor:selected?.id===item.id?'#087f73':undefined,background:selected?.id===item.id?'#eff9f6':'white'}}><b>{item.company}</b><div className="mut small">{item.package_name} · {item.status.replace('_',' ')}</div><div className="small">Collected {fmt(item.paid_amount,item.currency)} / {fmt(item.agreed_amount,item.currency)} · {item.completed_tasks}/{item.total_tasks} tasks</div></button>)}</div>
    </div>
    {selected&&<>
      <div className="card" style={{marginTop:16}}>
        <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><div><h3>{selected.company} · Delivery workspace</h3><p className="mut small">{selected.package_name} · {fmt(selected.agreed_amount,selected.currency)} agreed</p></div><select aria-label="Installation status" value={selected.status} onChange={e=>{setSelected({...selected,status:e.target.value});updateStatus(e.target.value);}} style={{maxWidth:190}}>{STATUSES.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></div>
        <div className="grid" style={{margin:'12px 0'}}><Metric label="Collected" value={fmt(paid,selected.currency)}/><Metric label="Balance due" value={fmt(balance,selected.currency)}/><Metric label="Checklist progress" value={`${tasks.filter(t=>t.status==='done').length}/${tasks.length}`}/></div>
        <h3>Implementation checklist</h3><p className="mut small">Mark each step as work is completed. Do not store customer passwords or secrets in task notes.</p>
        {tasks.map(task=><div className="act" key={task.id} style={{alignItems:'center',flexWrap:'wrap'}}><div style={{flex:'1 1 280px'}}><b>{task.sort_order}. {task.title}</b><div className="mut small">{task.details}</div></div><select aria-label={`Status for ${task.title}`} value={task.status} onChange={e=>updateTask(task,e.target.value)} style={{maxWidth:150}}>{[['pending','Pending'],['in_progress','In progress'],['done','Done'],['skipped','Skipped']].map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></div>)}
      </div>
      <div className="grid2" style={{marginTop:16}}>
        <form className="card" onSubmit={addPayment}><h3>Record a payment received</h3><p className="mut small">Record only funds actually received and reconciled. This does not charge the customer.</p>
          <label>Amount ({selected.currency})</label><input type="number" min="0.01" max={balance} step="0.01" required value={payment.amount} onChange={e=>setPayment({...payment,amount:e.target.value})}/>
          <label>Payment method</label><select value={payment.method} onChange={e=>setPayment({...payment,method:e.target.value})}>{METHODS.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select>
          <label>Payment date</label><input type="date" value={payment.paid_at} onChange={e=>setPayment({...payment,paid_at:e.target.value})}/>
          <label>Transaction reference</label><input value={payment.reference} onChange={e=>setPayment({...payment,reference:e.target.value})}/>
          <label>Notes</label><textarea rows="2" value={payment.notes} onChange={e=>setPayment({...payment,notes:e.target.value})}/>
          <button className="p" disabled={busy||balance<=0}>{busy?'Saving…':balance<=0?'Fully paid':'Record received payment'}</button>
        </form>
        <div className="card"><h3>Payment history</h3>{!payments.length?<p className="mut">No payments recorded.</p>:payments.map(p=><div className="act" key={p.id}><div style={{flex:1}}><b>{fmt(p.amount,p.currency)}</b><div className="mut small">{p.method.replace('_',' ')} · {String(p.paid_at).slice(0,10)}</div>{p.reference&&<div className="mut small">Ref: {p.reference}</div>}</div></div>)}</div>
      </div>
    </>}
  </section>;
}
function currencyTotals(key,items=[]){return items.length?items.map(x=>fmt(x[key],x.currency)).join(' · '):'—';}
function Metric({label,value}){return <div className="card"><div className="mut small">{label}</div><div className="big">{value}</div></div>;}
