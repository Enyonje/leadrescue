import { useEffect, useMemo, useState } from 'react';
import { api, workspace } from './api.js';
import { money } from './util.js';

const key = suffix => `lr_saleskit_${workspace.get() || 'default'}_${suffix}`;
const DEFAULTS = { businessName: 'LeadRescue AI', installFee: 249, monthlyFee: 19, currency: 'USD', deliveryDays: 5, supportDays: 14, paymentTerms: '50% to begin; 50% after acceptance testing.', scope: 'Enquiry capture review, lead pipeline setup, follow-up workflow configuration, authorized email/WhatsApp connection, testing and handover.' };
const DEMO_STEPS = [
  ['Discover the current process', 'Ask where enquiries arrive, who owns them, and how the team knows which enquiries still need a reply.'],
  ['Show one enquiry arriving', 'Use a clearly labelled sample enquiry. Demonstrate how it is captured and assigned without using real customer personal data.'],
  ['Show follow-up visibility', 'Show the lead status, last contact and next follow-up date. Explain that the team can see what needs attention.'],
  ['Show a quiet enquiry being rescued', 'Demonstrate an editable follow-up draft and explain the approval controls. Do not send it to a real person during the demo.'],
  ['Show reporting and handover', 'Show pipeline visibility, overdue follow-ups and how the customer team will own the daily workflow.'],
];
const CHECKS = ['Confirm prospect website and business details', 'Review public website findings and verify them manually', 'Prepare a sample enquiry using fictional data', 'Confirm demo environment contains no real customer data', 'Ask discovery questions before screen sharing', 'Show the enquiry-to-follow-up workflow', 'Explain approval, opt-out and access controls', 'Agree a specific next step and decision date'];
const n = v => Math.max(0, Number(v) || 0);

export default function SalesKit() {
  const [prospects, setProspects] = useState([]);
  const [prospectId, setProspectId] = useState('');
  const [cfg, setCfg] = useState(() => ({ ...DEFAULTS, ...JSON.parse(localStorage.getItem(key('config')) || '{}') }));
  const [checks, setChecks] = useState(() => JSON.parse(localStorage.getItem(key('checks')) || '{}'));
  const [enquiries, setEnquiries] = useState(40);
  const [missedPct, setMissedPct] = useState(25);
  const [avgSale, setAvgSale] = useState(200);
  const [closePct, setClosePct] = useState(20);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api('/sales-prospects').then(rows => { setProspects(rows); if (rows.length) setProspectId(String(rows[0].id)); }).catch(e => setError(e.message)); }, []);
  useEffect(() => { localStorage.setItem(key('config'), JSON.stringify(cfg)); }, [cfg]);
  useEffect(() => { localStorage.setItem(key('checks'), JSON.stringify(checks)); }, [checks]);
  const prospect = prospects.find(p => String(p.id) === prospectId);
  const currency = cfg.currency || 'USD';
  const fmt = value => new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(n(value));
  const estimated = n(enquiries) * (n(missedPct) / 100) * n(avgSale) * (n(closePct) / 100);
  const completed = CHECKS.filter((_, i) => checks[i]).length;
  const proposal = useMemo(() => {
    const customer = prospect?.company || '[Customer business]';
    const contact = prospect?.contact_name || 'Team';
    const site = prospect?.website || 'To be confirmed';
    return `${cfg.businessName}\nENQUIRY FOLLOW-UP IMPLEMENTATION PROPOSAL\n\nPrepared for: ${customer}\nAttention: ${contact}\nWebsite: ${site}\nDate: ${new Date().toLocaleDateString()}\n\nTHE OBJECTIVE\nHelp ${customer} organize incoming enquiries, make follow-up ownership visible and reduce the chance that interested prospects are forgotten. The workflow will be configured around your actual enquiry channels and team process.\n\nPROPOSED IMPLEMENTATION\n${cfg.scope}\n\nDELIVERABLES\n• A mapped enquiry-handling workflow.\n• A configured LeadRescue workspace and agreed pipeline stages.\n• Follow-up reminders and editable message templates.\n• Testing with sample enquiries and a handover walkthrough.\n• ${n(cfg.supportDays)} days of post-handover implementation support.\n\nINVESTMENT\nOne-time implementation: ${fmt(cfg.installFee)} ${currency}.\nLeadRescue subscription: ${fmt(cfg.monthlyFee)} ${currency} per month, if applicable to the selected plan. Subscription billing and plan limits are subject to the current checkout terms.\nPayment terms: ${cfg.paymentTerms}\nEstimated delivery: ${n(cfg.deliveryDays)} business days after requirements, access and initial payment are received.\n\nCUSTOMER INPUTS\nProvide the relevant enquiry channels, workflow owner, approved message wording and authorized access. Never share passwords in email or proposal documents; use the product's supported connection flow.\n\nACCEPTANCE\nWe will test the agreed workflow with sample data and review it with your team before handover. Any work outside the agreed scope will be quoted separately.\n\nIMPORTANT\nThis proposal describes an implementation service, not a guarantee of recovered revenue, conversion improvement or a specific number of leads. Any website observations must be verified with your team. No customer messages will be sent without the agreed authorization and controls.\n\nNEXT STEP\nIf the scope and investment are suitable, reply with your preferred kickoff date and the person responsible for the enquiry workflow.\n\nPrepared by ${cfg.businessName}`;
  }, [cfg, prospect]);
  const set = field => e => setCfg(old => ({ ...old, [field]: e.target.value }));
  const copy = async text => { try { await navigator.clipboard.writeText(text); setNotice('Copied to clipboard. Review and personalize before sharing.'); } catch { setError('Clipboard access was blocked. Select and copy the text manually.'); } };
  const download = () => { const blob = new Blob([proposal], { type: 'text/plain;charset=utf-8' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `LeadRescue-proposal-${(prospect?.company || 'customer').replace(/[^a-z0-9-_]+/gi, '-')}.txt`; a.click(); URL.revokeObjectURL(url); setNotice('Proposal downloaded. Review all details before sending.'); };
  const resetChecks = () => { setChecks({}); setNotice('Demo checklist reset.'); };

  return <section>
    <div className="row" style={{justifyContent:'space-between',alignItems:'center'}}><div><h2 style={{marginBottom:4}}>Sales Kit</h2><p className="mut">A repeatable demo, editable offer and customer-ready proposal for qualified prospects.</p></div><span className="tag">Workspace saved</span></div>
    {error && <p className="late">{error}</p>}{notice && <p className="ok">{notice}</p>}
    <div className="grid2">
      <div className="card">
        <h3>Offer settings</h3><p className="mut small">These are editable starting prices, not validated market rates. Keep the installation fee separate from the product subscription.</p>
        <label>Business / provider name</label><input value={cfg.businessName} onChange={set('businessName')} />
        <div className="row"><div><label>One-time installation ({currency})</label><input type="number" min="0" value={cfg.installFee} onChange={set('installFee')} /></div><div><label>Monthly subscription ({currency})</label><input type="number" min="0" value={cfg.monthlyFee} onChange={set('monthlyFee')} /></div></div>
        <div className="row"><div><label>Currency</label><select value={currency} onChange={set('currency')}><option>USD</option><option>KES</option><option>GBP</option><option>EUR</option></select></div><div><label>Estimated delivery (business days)</label><input type="number" min="1" value={cfg.deliveryDays} onChange={set('deliveryDays')} /></div><div><label>Support after handover (days)</label><input type="number" min="0" value={cfg.supportDays} onChange={set('supportDays')} /></div></div>
        <label>Payment terms</label><input value={cfg.paymentTerms} onChange={set('paymentTerms')} />
        <label>Implementation scope</label><textarea rows="4" value={cfg.scope} onChange={set('scope')} />
      </div>
      <div className="card">
        <h3>Sales discovery calculator</h3><p className="mut small">Illustrative estimate only. Use figures the prospect provides; do not present this as proven lost revenue.</p>
        <div className="row"><div><label>Enquiries per month</label><input type="number" min="0" value={enquiries} onChange={e=>setEnquiries(e.target.value)} /></div><div><label>Not followed up (%)</label><input type="number" min="0" max="100" value={missedPct} onChange={e=>setMissedPct(e.target.value)} /></div></div>
        <div className="row"><div><label>Average sale value ({currency})</label><input type="number" min="0" value={avgSale} onChange={e=>setAvgSale(e.target.value)} /></div><div><label>Close rate (%)</label><input type="number" min="0" max="100" value={closePct} onChange={e=>setClosePct(e.target.value)} /></div></div>
        <div className="hero-rev" style={{marginTop:16}}><div><div className="rev-label">Illustrative monthly opportunity</div><div className="rev-num">{fmt(estimated)}</div><div className="mut">Potential value represented by the assumptions entered, not guaranteed or verified revenue.</div></div></div>
        <p className="small mut">Formula: enquiries × not-followed-up rate × average sale × close rate. Ask the prospect to validate each input.</p>
      </div>
    </div>
    <h2>10-minute product demonstration</h2>
    <div className="card"><p className="mut">Use a test workspace and fictional enquiry details. Adapt the flow to the prospect's actual process; never expose another customer's data.</p>{DEMO_STEPS.map(([title,body],i)=><div className="act" key={title}><div style={{minWidth:34}}><span className="tag">{i+1}</span></div><div><b>{title}</b><p className="mut" style={{margin:'3px 0'}}>{body}</p></div></div>)}</div>
    <h2>Pre-demo checklist <span className="mut small">{completed}/{CHECKS.length} complete</span></h2>
    <div className="card"><div className="bar" style={{marginBottom:12}}><div style={{width:`${completed/CHECKS.length*100}%`}} /></div>{CHECKS.map((item,i)=><label key={item} style={{display:'flex',gap:10,alignItems:'center',fontSize:14,fontWeight:500}}><input type="checkbox" checked={!!checks[i]} onChange={e=>setChecks(old=>({...old,[i]:e.target.checked}))} style={{width:18,flex:'0 0 18px'}} />{item}</label>)}<button style={{marginTop:10}} onClick={resetChecks}>Reset checklist</button></div>
    <h2>Customer proposal generator</h2>
    <div className="card"><label>Select a prospect</label><select value={prospectId} onChange={e=>setProspectId(e.target.value)}><option value="">Generic proposal</option>{prospects.map(p=><option key={p.id} value={p.id}>{p.company} · {p.stage}</option>)}</select><p className="mut small">The proposal uses the selected prospect's saved business/contact details. Confirm scope, currency, subscription and payment terms before sending.</p><textarea className="msg" rows="22" readOnly value={proposal} /><div className="row"><button className="p" onClick={()=>copy(proposal)}>Copy proposal</button><button onClick={download}>Download proposal (.txt)</button></div></div>
  </section>;
}
