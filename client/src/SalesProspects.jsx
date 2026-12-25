import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { money, today } from './util.js';

const STAGES = [
  ['researching','Researching'],['qualified','Qualified'],['contacted','Contacted'],
  ['replied','Replied'],['meeting','Meeting booked'],['proposal','Proposal sent'],['won','Won'],['lost','Lost']
];
const EMPTY = { company:'', website:'', contact_name:'', email:'', phone:'', niche:'', estimated_value:'249', stage:'researching', source:'manual', notes:'', next_followup:'' };
const stageName = s => STAGES.find(x=>x[0]===s)?.[1] || s;
const day = d => d ? String(d).slice(0,10) : '';
const readiness = p => Math.round(([p.website,p.email,p.phone,p.contact_name,p.niche].filter(Boolean).length/5)*100);

export default function SalesProspects() {
  const [rows,setRows]=useState([]);
  const [form,setForm]=useState(EMPTY);
  const [editing,setEditing]=useState(null);
  const [showForm,setShowForm]=useState(false);
  const [filter,setFilter]=useState('all');
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [selected,setSelected]=useState(null);
  const [draft,setDraft]=useState(null);
  const [activity,setActivity]=useState([]);
  const [activityText,setActivityText]=useState('');
  const [activityKind,setActivityKind]=useState('note');
  const [importBusy,setImportBusy]=useState(false);
  const [importReport,setImportReport]=useState('');
  const [fileRef,setFileRef]=useState(null);
  const [discoveryQuery,setDiscoveryQuery]=useState('');
  const [discoveryLocation,setDiscoveryLocation]=useState('');
  const [discoveryBusy,setDiscoveryBusy]=useState(false);
  const [discoveryResults,setDiscoveryResults]=useState([]);
  const [selectedDiscovery,setSelectedDiscovery]=useState([]);
  const [analysisBusy,setAnalysisBusy]=useState(false);
  const [proposal,setProposal]=useState(null);
  const [sequence,setSequence]=useState(null);
  const [sequenceDates,setSequenceDates]=useState([]);
  const [queue,setQueue]=useState([]);
  const [queueBusy,setQueueBusy]=useState(false);
  const [sendNote,setSendNote]=useState('');

  const load=()=>api('/sales-prospects').then(setRows).catch(e=>setError(e.message));
  const loadQueue=()=>api('/sales-outreach-queue').then(setQueue).catch(e=>setError(e.message));
  useEffect(()=>{load();loadQueue();},[]);
  const visible=useMemo(()=>rows.filter(p=>{
    const matches=filter==='all'||p.stage===filter;
    const q=search.toLowerCase();
    return matches && (!q||[p.company,p.contact_name,p.email,p.niche].join(' ').toLowerCase().includes(q));
  }),[rows,filter,search]);
  const due=rows.filter(p=>p.next_followup && day(p.next_followup)<=today() && !['won','lost'].includes(p.stage));
  const pipeline=rows.filter(p=>!['won','lost'].includes(p.stage)).reduce((n,p)=>n+Number(p.estimated_value||0),0);
  const won=rows.filter(p=>p.stage==='won').reduce((n,p)=>n+Number(p.estimated_value||0),0);
  const set=k=>e=>setForm(v=>({...v,[k]:e.target.value}));
  const startNew=()=>{setForm({...EMPTY,next_followup:today()});setEditing(null);setShowForm(true);setError('');};
  const edit=p=>{setForm({...p,estimated_value:String(p.estimated_value??249),next_followup:day(p.next_followup)});setEditing(p.id);setShowForm(true);};
  const save=async e=>{e.preventDefault();setBusy(true);setError('');setNotice('');try{
    if(editing) await api(`/sales-prospects/${editing}`,{method:'PATCH',body:form});
    else await api('/sales-prospects',{method:'POST',body:form});
    setShowForm(false);setForm(EMPTY);setEditing(null);await load();setNotice(editing?'Prospect updated.':'Prospect added to your sales pipeline.');
  }catch(err){setError(err.message);}finally{setBusy(false);}};
  const open=async p=>{setSelected(p);setDraft(null);setSequence(null);setProposal(null);setActivity([]);setActivityText('');try{setActivity(await api(`/sales-prospects/${p.id}/activities`));}catch(e){setError(e.message);}};
  const makeDraft=async()=>{try{setDraft(await api(`/sales-prospects/${selected.id}/draft`,{method:'POST',body:{}}));}catch(e){setError(e.message);}};
  const analyzeWebsite=async()=>{setAnalysisBusy(true);setError('');setProposal(null);try{const result=await api(`/sales-prospects/${selected.id}/analyze`,{method:'POST',body:{}});setSelected(result);await load();setNotice('Public website review completed. Verify the observations before outreach.');}catch(e){setError(e.message);}finally{setAnalysisBusy(false);}};
  const makeProposal=async()=>{try{setProposal(await api(`/sales-prospects/${selected.id}/proposal`,{method:'POST',body:{}}));}catch(e){setError(e.message);}};
  const makeSequence=async()=>{try{const result=await api(`/sales-prospects/${selected.id}/outreach-sequence`,{method:'POST',body:{}});setSequence(result);setSequenceDates(result.steps.map((step,i)=>{const d=new Date(Date.now()+Math.max(1,step.delay_days)*86400000);d.setHours(10,0,0,0);return d.toISOString().slice(0,16);}));}catch(e){setError(e.message);}};
  const scheduleSequence=async()=>{if(!sequence)return;setQueueBusy(true);try{const items=sequence.steps.map((step,i)=>({...step,scheduled_at:new Date(sequenceDates[i]).toISOString()}));await api(`/sales-prospects/${selected.id}/outreach-schedule`,{method:'POST',body:{items}});setNotice('Follow-ups scheduled for manual review. LeadRescue will not send them automatically.');setSequence(null);await loadQueue();}catch(e){setError(e.message);}finally{setQueueBusy(false);}};
  const sendNow=async(id)=>{setSendNote('');setError('');try{const r=await api(`/sales-outreach-queue/${id}/send`,{method:'POST'});setSendNote(`Sent to ${r.sent_to}.`);await loadQueue();await load();}catch(e){setError(e.message);}};
  const queueAction=async(id,action)=>{try{await api(`/sales-outreach-queue/${id}`,{method:'PATCH',body:{action}});await loadQueue();await load();}catch(e){setError(e.message);}};
  const optOut=async()=>{if(!confirm(`Record an outreach opt-out for ${selected.company}? This cancels all scheduled outreach.`))return;try{const result=await api(`/sales-prospects/${selected.id}/opt-out`,{method:'POST',body:{}});setSelected({...selected,...result.prospect});setSequence(null);await loadQueue();await load();setNotice(result.message);}catch(e){setError(e.message);}};
  const saveBasis=async e=>{const basis=e.target.value;try{await api(`/sales-prospects/${selected.id}/permission-basis`,{method:'POST',body:{basis}});setSelected({...selected,outreach_permission_basis:basis});}catch(err){setError(err.message);}};
  const copy=async text=>{await navigator.clipboard.writeText(text);setNotice('Copied. Personalize it before sending.');};
  const parseProspectCsv=text=>{
    const rows=[];let row=[],cell='',quoted=false;
    for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===','){row.push(cell.trim());cell='';}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell.trim());cell='';if(row.some(Boolean))rows.push(row);row=[];}else cell+=c;}
    row.push(cell.trim());if(row.some(Boolean))rows.push(row);if(!rows.length)return [];
    const headers=rows.shift().map(x=>x.replace(/^\uFEFF/,'').trim().toLowerCase().replace(/[ -]+/g,'_'));
    const pick=(o,...keys)=>{for(const k of keys)if(o[k])return o[k];return '';};
    return rows.map(values=>{const o={};headers.forEach((h,i)=>o[h]=values[i]||'');return {
      company:pick(o,'company','business','business_name','name','organization'),website:pick(o,'website','url','domain'),contact_name:pick(o,'contact_name','contact','owner','decision_maker'),email:pick(o,'email','email_address'),phone:pick(o,'phone','whatsapp','telephone'),niche:pick(o,'niche','industry','category'),estimated_value:pick(o,'estimated_value','value','deal_value')||249,stage:pick(o,'stage')||'researching',source:pick(o,'source')||'csv_import',notes:pick(o,'notes','signals','research'),next_followup:pick(o,'next_followup','follow_up')
    };}).filter(p=>p.company);
  };
  const importCsv=async e=>{const file=e.target.files?.[0];if(!file)return;setImportBusy(true);setImportReport('');setError('');try{const prospects=parseProspectCsv(await file.text());if(!prospects.length)throw new Error('No valid company rows found. Include a company or business column.');const report=await api('/sales-prospects/import',{method:'POST',body:{prospects}});setImportReport(`Imported ${report.imported}; skipped ${report.duplicates} duplicates and ${report.invalid} invalid rows.`);await load();}catch(err){setError(err.message);}finally{setImportBusy(false);e.target.value='';}};
  const discover=async e=>{e.preventDefault();setDiscoveryBusy(true);setError('');setNotice('');setDiscoveryResults([]);setSelectedDiscovery([]);try{const result=await api('/sales-prospects/discover',{method:'POST',body:{query:discoveryQuery,location:discoveryLocation,limit:20}});setDiscoveryResults(result.results||[]);if(!result.results?.length)setNotice('No matching businesses found. Try a broader search.');}catch(err){setError(err.message);}finally{setDiscoveryBusy(false);}};
  const importDiscovered=async()=>{const prospects=discoveryResults.filter((_,i)=>selectedDiscovery.includes(i));if(!prospects.length)return;setImportBusy(true);setError('');try{const result=await api('/sales-prospects/import',{method:'POST',body:{prospects}});setImportReport(`Added ${result.imported} businesses; skipped ${result.duplicates} duplicates and ${result.invalid} invalid records.`);setDiscoveryResults([]);setSelectedDiscovery([]);await load();}catch(err){setError(err.message);}finally{setImportBusy(false);}};
  const downloadTemplate=()=>{const csv='company,website,contact_name,email,phone,niche,estimated_value,source,notes,next_followup\nExample Business,https://example.com,Jane Doe,jane@example.com,+254700000000,Real estate,249,web research,Responds to property enquiries,\n';const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='leadrescue-prospect-import-template.csv';a.click();URL.revokeObjectURL(a.href);};

  const log=async()=>{if(!activityText.trim())return;try{await api(`/sales-prospects/${selected.id}/activities`,{method:'POST',body:{kind:activityKind,body:activityText}});setActivity(await api(`/sales-prospects/${selected.id}/activities`));setActivityText('');await load();setNotice('Activity saved.');}catch(e){setError(e.message);}};
  const changeStage=async(p,stage)=>{try{await api(`/sales-prospects/${p.id}`,{method:'PATCH',body:{...p,stage,next_followup:day(p.next_followup)}});await load();if(selected?.id===p.id)setSelected({...p,stage});}catch(e){setError(e.message);}};
  const remove=async p=>{if(!confirm(`Delete ${p.company} from your sales pipeline?`))return;try{await api(`/sales-prospects/${p.id}`,{method:'DELETE'});setSelected(null);await load();}catch(e){setError(e.message);}};
  return <section>
    <div className="row" style={{alignItems:'center',justifyContent:'space-between'}}>
      <div><h2 style={{marginBottom:4}}>Sales pipeline</h2><p className="mut">Track businesses you are approaching for LeadRescue installation and automation services.</p></div>
      <button className="p" onClick={startNew}>+ Add prospect</button>
    </div>
    <div className="card" style={{marginBottom:14}}>
      <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><b>Outreach follow-up queue</b><button onClick={loadQueue}>Refresh</button></div>
      {sendNote&&<p className="ok">{sendNote}</p>}
      <p className="mut small">"Send now" emails the prospect with your sender details and an unsubscribe link (set them in the Autopilot tab). Autopilot sends due email steps automatically when it is on.</p>
      <p className="mut small">Scheduled tasks are reminders only. Nothing is sent automatically; mark an item sent only after you have sent it yourself.</p>
      {queue.filter(x=>x.status==='scheduled').length===0?<p className="mut small">No follow-ups scheduled.</p>:queue.filter(x=>x.status==='scheduled').map(item=><div className="act" key={item.id}>
        <div className="row" style={{justifyContent:'space-between'}}><b>{item.company} · {item.channel} · Step {item.step_no}</b><span className="small">{new Date(item.scheduled_at).toLocaleString()}</span></div>
        <div className="mut small">{item.subject||'Manual follow-up'}{item.outreach_opted_out_at?' · OPTED OUT':''}</div>
        <div className="row">{item.channel==='email'&&<button className="p" onClick={()=>sendNow(item.id)} disabled={!!item.outreach_opted_out_at}>Send now</button>}<button onClick={()=>queueAction(item.id,'sent')} disabled={!!item.outreach_opted_out_at}>Mark as sent (I sent it myself)</button><button onClick={()=>queueAction(item.id,'cancelled')}>Cancel</button><button onClick={()=>queueAction(item.id,'skipped')}>Skip</button></div>
      </div>)}
    </div>
    <div className="card" style={{marginBottom:14}}>
      <b>Discover businesses</b>
      <p className="mut small">Search publicly listed businesses by industry and location. Review results and choose which ones to add; no outreach is sent.</p>
      <form className="row" onSubmit={discover}>
        <input required minLength="3" placeholder="Business type (e.g. real estate agencies)" value={discoveryQuery} onChange={e=>setDiscoveryQuery(e.target.value)} />
        <input placeholder="Location (e.g. Nairobi, Kenya)" value={discoveryLocation} onChange={e=>setDiscoveryLocation(e.target.value)} />
        <button className="p" disabled={discoveryBusy}>{discoveryBusy?'Searching…':'Find businesses'}</button>
      </form>
      {discoveryResults.length>0&&<div style={{marginTop:14}}>
        <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><b>{discoveryResults.length} search results</b><button className="p" disabled={!selectedDiscovery.length||importBusy} onClick={importDiscovered}>Add selected ({selectedDiscovery.length})</button></div>
        {discoveryResults.map((p,i)=><label key={p.provider_id||i} className="act" style={{display:'flex',gap:10,alignItems:'flex-start',cursor:'pointer'}}><input type="checkbox" checked={selectedDiscovery.includes(i)} onChange={e=>setSelectedDiscovery(old=>e.target.checked?[...old,i]:old.filter(x=>x!==i))}/><span><b>{p.company}</b><div className="mut small">{p.niche} · {p.address}</div><div className="mut small">{p.website||'No website listed'} {p.phone&&' · '+p.phone}</div></span></label>)}
      </div>}
    </div>
    <div className="card" style={{marginBottom:14}}>
      <div className="row" style={{alignItems:'center',justifyContent:'space-between'}}>
        <div><b>Import researched prospects</b><div className="mut small">Upload a researched business list from CSV. Existing email or website matches are skipped.</div></div>
        <div className="row"><button type="button" onClick={downloadTemplate}>Download CSV template</button><label className="p" style={{display:'inline-block',padding:'9px 12px',borderRadius:8,cursor:'pointer'}}>{importBusy?'Importing…':'Import CSV'}<input type="file" accept=".csv,text/csv" onChange={importCsv} disabled={importBusy} style={{display:'none'}} /></label></div>
      </div>
      {importReport&&<p className="ok">{importReport}</p>}
    </div>
    <div className="grid" style={{marginBottom:14}}>
      <div className="card"><div className="mut">Prospects</div><div className="big">{rows.length}</div></div>
      <div className="card"><div className="mut">Follow-ups due</div><div className="big late">{due.length}</div></div>
      <div className="card"><div className="mut">Open pipeline value</div><div className="big">{money(pipeline)}</div></div>
      <div className="card"><div className="mut">Won value</div><div className="big ok">{money(won)}</div></div>
    </div>
    {notice&&<p className="ok">{notice}</p>}{error&&<p className="late">{error}</p>}
    {due.length>0&&<div className="card" style={{marginBottom:14}}><b>Follow-ups due</b>{due.slice(0,5).map(p=><div className="row" key={p.id} style={{justifyContent:'space-between'}}><span>{p.company} · {day(p.next_followup)}</span><button onClick={()=>open(p)}>Open</button></div>)}</div>}
    {showForm&&<form className="card" onSubmit={save} style={{marginBottom:16}}>
      <h3>{editing?'Edit prospect':'Add business prospect'}</h3>
      <div className="grid2">
        <div><label>Company *</label><input required value={form.company} onChange={set('company')} /></div>
        <div><label>Website</label><input placeholder="https://" value={form.website} onChange={set('website')} /></div>
        <div><label>Contact person</label><input value={form.contact_name} onChange={set('contact_name')} /></div>
        <div><label>Email</label><input type="email" value={form.email} onChange={set('email')} /></div>
        <div><label>Phone / WhatsApp</label><input value={form.phone} onChange={set('phone')} /></div>
        <div><label>Industry / niche</label><input placeholder="Real estate, dealership…" value={form.niche} onChange={set('niche')} /></div>
        <div><label>Potential installation value (USD)</label><input type="number" min="0" value={form.estimated_value} onChange={set('estimated_value')} /></div>
        <div><label>Pipeline stage</label><select value={form.stage} onChange={set('stage')}>{STAGES.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></div>
        <div><label>Lead source</label><input value={form.source} onChange={set('source')} /></div>
        <div><label>Next follow-up</label><input type="date" value={form.next_followup||''} onChange={set('next_followup')} /></div>
      </div>
      <label>Research / customer problem / notes</label><textarea rows="3" value={form.notes} onChange={set('notes')} />
      <p><button className="p" disabled={busy}>{busy?'Saving…':'Save prospect'}</button> <button type="button" onClick={()=>setShowForm(false)}>Cancel</button></p>
    </form>}
    <div className="row" style={{marginBottom:12}}>
      <input placeholder="Search company, contact or niche…" value={search} onChange={e=>setSearch(e.target.value)} />
      <select value={filter} onChange={e=>setFilter(e.target.value)} style={{maxWidth:190}}><option value="all">All stages</option>{STAGES.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select>
    </div>
    <div className="card" style={{overflowX:'auto'}}>
      <table style={{width:'100%',borderCollapse:'collapse',minWidth:720}}>
        <thead><tr>{['Company','Readiness','Stage','Potential value','Next follow-up','Contact',''].map(x=><th key={x} style={{textAlign:'left',padding:9,borderBottom:'1px solid #ddd'}}>{x}</th>)}</tr></thead>
        <tbody>{visible.map(p=><tr key={p.id}>
          <td style={{padding:9,borderBottom:'1px solid #eee'}}><b>{p.company}</b><div className="mut small">{p.niche||p.website}</div></td>
          <td style={{padding:9,borderBottom:'1px solid #eee'}}><b>{readiness(p)}%</b><div className="mut small">contact data</div></td>
          <td style={{padding:9,borderBottom:'1px solid #eee'}}><select value={p.stage} onChange={e=>changeStage(p,e.target.value)}>{STAGES.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></td>
          <td style={{padding:9,borderBottom:'1px solid #eee'}}>{money(p.estimated_value)}</td>
          <td style={{padding:9,borderBottom:'1px solid #eee'}} className={p.next_followup&&day(p.next_followup)<=today()?'late':''}>{day(p.next_followup)||'—'}</td>
          <td style={{padding:9,borderBottom:'1px solid #eee'}}>{p.contact_name||p.email||p.phone||'—'}</td>
          <td style={{padding:9,borderBottom:'1px solid #eee',whiteSpace:'nowrap'}}><button onClick={()=>open(p)}>Open</button> <button onClick={()=>edit(p)}>Edit</button></td>
        </tr>)}</tbody>
      </table>
      {!visible.length&&<p className="mut">No prospects yet. Add your first target business to start tracking outreach.</p>}
    </div>
    {selected&&<div className="card" style={{marginTop:16}}>
      <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><div><h3 style={{marginBottom:4}}>{selected.company}</h3><span className="mut small">{selected.email} {selected.phone&&'· '+selected.phone}</span></div><button onClick={()=>setSelected(null)}>Close</button></div>
      <p>{selected.notes||'No research notes added.'}</p>
      <div className="row"><button className="p" onClick={analyzeWebsite} disabled={analysisBusy||!selected.website}>{analysisBusy?'Reviewing website…':'Analyze public website'}</button><button onClick={makeDraft} disabled={!!selected.outreach_opted_out_at}>Generate outreach draft</button><button onClick={makeProposal}>Generate tailored proposal</button><button onClick={makeSequence} disabled={!!selected.outreach_opted_out_at}>Build outreach sequence</button><button onClick={()=>edit(selected)}>Edit prospect</button><button onClick={()=>remove(selected)}>Delete</button><button onClick={optOut} disabled={!!selected.outreach_opted_out_at}>Record opt-out</button></div>
      {selected.outreach_opted_out_at&&<p className="late">OUTREACH BLOCKED — opted out {new Date(selected.outreach_opted_out_at).toLocaleString()}.</p>}
      <label>Permission / lawful-basis notes (required before scheduling)</label><input defaultValue={selected.outreach_permission_basis||''} onBlur={saveBasis} placeholder="e.g. requested a demo; existing business relationship; other documented basis" /><p className="mut small">Document the applicable basis and verify local rules before contacting. Saving a sequence is blocked until this field is recorded.</p>
      {selected.website_analysis&&<div className="act" style={{marginTop:12}}><b>Public website review · Fit score {selected.fit_score??selected.website_analysis.fit_score}/100</b><p className="mut small">{selected.website_analysis.title||selected.website}</p><div className="grid2">{selected.website_analysis.checks?.map(c=><div key={c.key} className="small">{c.found?'✓':'○'} {c.label}</div>)}</div><p className="mut small">{selected.website_analysis.disclaimer}</p></div>}
      {sequence&&<div className="act" style={{marginTop:12}}><b>Three-step outreach sequence · draft only</b><p className="mut small">Review and edit every message. Dates create reminders; no message is sent by this schedule.</p>
        {sequence.steps.map((step,i)=><div className="act" key={step.step}><b>Step {step.step} · {step.channel}</b><label>Scheduled date and time</label><input type="datetime-local" value={sequenceDates[i]||''} onChange={e=>setSequenceDates(old=>old.map((v,j)=>i===j?e.target.value:v))}/><label>Subject</label><input value={step.subject} onChange={e=>setSequence(old=>({...old,steps:old.steps.map((x,j)=>j===i?{...x,subject:e.target.value}:x)}))}/><label>Message</label><textarea rows="6" value={step.body} onChange={e=>setSequence(old=>({...old,steps:old.steps.map((x,j)=>j===i?{...x,body:e.target.value}:x)}))}/></div>)}
        <button className="p" disabled={queueBusy||!!selected.outreach_opted_out_at} onClick={scheduleSequence}>{queueBusy?'Scheduling…':'Save follow-up reminders'}</button> <button onClick={()=>setSequence(null)}>Discard</button>
        <p className="mut small">{sequence.disclaimer}</p>
      </div>}
      {proposal&&<div style={{marginTop:12}}><label>Proposal subject</label><input value={proposal.subject} onChange={e=>setProposal(o=>({...o,subject:e.target.value}))}/><label>Proposal draft (edit freely)</label><textarea rows="12" value={proposal.body} onChange={e=>setProposal(o=>({...o,body:e.target.value}))}/><p className="mut small">{proposal.disclaimer}</p><button onClick={()=>copy(`Subject: ${proposal.subject}\n\n${proposal.body}`)}>Copy proposal</button>{selected.email&&<> <a className="btn" href={`mailto:${selected.email}?subject=${encodeURIComponent(proposal.subject)}&body=${encodeURIComponent(proposal.body)}`}>Open in my email app</a></>}</div>}
      {draft&&<div style={{marginTop:12}}><label>Subject</label><input value={draft.subject} onChange={e=>setDraft(o=>({...o,subject:e.target.value}))}/><label>Email draft (edit freely)</label><textarea rows="9" value={draft.body} onChange={e=>setDraft(o=>({...o,body:e.target.value}))}/><p className="mut small">{draft.disclaimer}</p><button onClick={()=>copy(`Subject: ${draft.subject}\n\n${draft.body}`)}>Copy email draft</button> <button onClick={()=>copy(draft.body)}>Copy message only</button>{selected.email&&<> <a className="btn" href={`mailto:${selected.email}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`}>Open in my email app</a></>}</div>}
      <h4>Log an interaction</h4><div className="row"><select value={activityKind} onChange={e=>setActivityKind(e.target.value)}><option value="note">Research note</option><option value="email">Email sent</option><option value="linkedin">LinkedIn message sent</option><option value="call">Call</option><option value="reply">Reply received</option><option value="meeting">Meeting</option><option value="proposal">Proposal sent</option></select><input placeholder="What happened? Add date, response or next action…" value={activityText} onChange={e=>setActivityText(e.target.value)}/><button onClick={log}>Save</button></div>
      <h4>Activity history</h4>{activity.map(a=><div key={a.id} className="act"><b>{a.kind.replace('_',' ')}</b> · {a.body}<div className="mut small">{new Date(a.created_at).toLocaleString()}</div></div>)}{!activity.length&&<p className="mut">No activity recorded yet.</p>}
    </div>}
  </section>;
}
