import { useEffect, useState } from 'react';
import { api } from './api.js';

const Copy = ({ text }) => { const [ok, setOk] = useState(false); return <button style={{ flex: 'none', minWidth: 0 }} onClick={() => navigator.clipboard?.writeText(text).then(() => { setOk(true); setTimeout(() => setOk(false), 1500); })}>{ok ? 'Copied' : 'Copy'}</button>; };
const Url = ({ label, url, hint }) => <div style={{ marginBottom: 10 }}><label>{label}</label><div className="row" style={{ flexWrap: 'nowrap' }}><input readOnly value={url} onFocus={e => e.target.select()} /><Copy text={url} /></div>{hint && <div className="small mut">{hint}</div>}</div>;

const SPECS = {
  whatsapp: { title: '💬 WhatsApp Business (Cloud API)', blurb: 'Inbound messages become leads and replies stop follow-ups. Sends use your own number.', fields: [['access_token', 'Permanent access token', true], ['phone_number_id', 'Phone number ID'], ['app_secret', 'Meta app secret (verifies webhooks)', true], ['template_name', 'Approved template name (optional)'], ['template_language', 'Template language (e.g. en)']], webhook: 'whatsapp', steps: 'In Meta for Developers → WhatsApp → Configuration, set the callback URL below and the verify token, and subscribe to “messages”.' },
  meta: { title: '📣 Meta Lead Ads (Instant Forms)', blurb: 'Every lead-ad submission gets a reply in seconds, with the form answers as context.', fields: [['page_access_token', 'Page access token', true], ['app_secret', 'Meta app secret', true]], webhook: 'meta', steps: 'Subscribe your Page to the “leadgen” webhook field with the callback URL below and the verify token.' },
  shopify: { title: '🛒 Shopify abandoned checkouts', blurb: 'Abandoned carts are drafted with the items and total; paid orders close the loop as recovered revenue.', fields: [['webhook_secret', 'Webhook signing secret', true], ['abandon_delay_minutes', 'Wait before reminding (minutes, default 60)']], webhook: 'shopify', steps: 'In Shopify → Settings → Notifications → Webhooks, create JSON webhooks for Checkout creation, Checkout update and Order payment pointing at the URL below.' },
  hubspot: { title: 'HubSpot', blurb: 'Pulls the deal stage into drafts and imports stalled open deals.', fields: [['access_token', 'Private app access token', true]], crm: true, steps: 'Create a private app with crm.objects.contacts.read and crm.objects.deals.read scopes.' },
  pipedrive: { title: 'Pipedrive', blurb: 'Pulls the deal stage into drafts and imports stalled open deals.', fields: [['api_token', 'Personal API token', true]], crm: true, steps: 'Find it under Settings → Personal preferences → API.' },
};

function ConnectorCard({ kind, info, urls, token, canManage, reload }) {
  const sp = SPECS[kind]; const [open, setOpen] = useState(false), [f, setF] = useState({}), [msg, setMsg] = useState(''), [busy, setBusy] = useState('');
  const act = async (fn, ok) => { setBusy('x'); setMsg(''); try { const r = await fn(); setMsg(ok(r)); await reload(); } catch (e) { setMsg(e.message); } finally { setBusy(''); } };
  return <div className="card" style={{ marginBottom: 12 }}>
    <div className="row" style={{ alignItems: 'center' }}><div><h3 style={{ margin: 0 }}>{sp.title} {info?.connected && <span className="tag">connected · {info.hint}</span>}</h3><div className="mut small">{sp.blurb}</div></div>
      {canManage && <button style={{ flex: 'none' }} onClick={() => setOpen(!open)}>{open ? 'Close' : info?.connected ? 'Manage' : 'Connect'}</button>}</div>
    {open && canManage && <div style={{ marginTop: 10 }}>
      <p className="small mut">{sp.steps}</p>
      {sp.webhook && <><Url label="Callback / webhook URL" url={urls[sp.webhook]} />{['whatsapp', 'meta'].includes(kind) && <Url label="Verify token" url={token} />}</>}
      {sp.fields.map(([k, label, secret]) => <div key={k}><label>{label}</label><input type={secret ? 'password' : 'text'} autoComplete="off" placeholder={info?.connected && secret ? 'Saved. Leave blank to keep' : ''} value={f[k] || ''} onChange={e => setF({ ...f, [k]: e.target.value })} /></div>)}
      <p><button className="p" disabled={!!busy} onClick={() => act(() => api(`/connect/${kind}`, { method: 'PUT', body: f }), r => { setF({}); return `Connected (${r.hint}).`; })}>{busy ? 'Verifying…' : 'Verify & save'}</button>{' '}
        {sp.crm && info?.connected && <button disabled={!!busy} onClick={() => act(() => api(`/connect/${kind}/import`, { method: 'POST' }), r => `Found ${r.found} stalled deals: imported ${r.imported}, skipped ${r.skipped}, drafted ${r.queued}. Review them in the Action Center.`)}>Import stalled deals</button>}{' '}
        {info?.connected && <button disabled={!!busy} onClick={() => act(() => api(`/connect/${kind}`, { method: 'DELETE' }), () => 'Disconnected.')}>Disconnect</button>}</p>
    </div>}
    {msg && <p className={/^Connected|^Found|^Disconn/.test(msg) ? 'ok' : 'late'}>{msg}</p>}
  </div>;
}

export default function Connect() {
  const [d, setD] = useState(null), [err, setErr] = useState('');
  const load = () => api('/connect').then(setD).catch(e => setErr(e.message));
  useEffect(() => { load(); }, []);
  if (!d) return <p>{err || 'Loading…'}</p>;
  const { urls, token, capabilities: cap, can_manage: can } = d;
  const snippet = urls ? `<form id="lead-form">\n  <input name="name" placeholder="Name"><input name="email" type="email" placeholder="Email">\n  <input name="phone" placeholder="WhatsApp number"><textarea name="message"></textarea>\n  <button>Send</button>\n</form>\n<script>\ndocument.getElementById('lead-form').addEventListener('submit', async e => {\n  e.preventDefault();\n  await fetch('${urls.form}', { method: 'POST', headers: {'Content-Type':'application/json'},\n    body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });\n  e.target.reset(); alert('Thanks! We will reply shortly.');\n});\n</script>` : '';
  return <>
    <h2>Connect your lead sources</h2>
    <p className="mut">Leads should arrive on their own. Each source below creates the lead, drafts a context-aware reply and (if you allow it) sends within seconds.</p>
    <div className="grid" style={{ marginBottom: 12 }}>
      <div className="card"><div className="mut">Email sending</div><div className={'big ' + (cap.email ? 'ok' : 'late')}>{cap.email ? 'Ready' : 'Not set up'}</div></div>
      <div className="card"><div className="mut">WhatsApp sending</div><div className={'big ' + (cap.whatsapp ? 'ok' : 'late')}>{cap.whatsapp ? 'Ready' : 'Not connected'}</div><div className="mut small">{cap.whatsapp ? (cap.whatsapp_template ? 'Template set: can message outside the 24h window' : 'No template: replies only within 24h of a customer message') : 'Connect below'}</div></div>
    </div>
    {!can && <div className="card mut">Only workspace owners and admins can view webhook URLs and manage connectors.</div>}
    {can && <>
      <div className="card" style={{ marginBottom: 12 }}>
        <h3>⚡ Speed-to-lead triggers</h3>
        <Url label="📞 Missed-call webhook" url={urls.missed_call} hint="Point your phone system's “call status” callback here (Twilio-style CallStatus/From fields work as-is). Unanswered calls become leads and get a WhatsApp check-in." />
        <Url label="📝 Web-form webhook" url={urls.form} hint="POST JSON or form fields: name, email, phone, message, value." />
        <details><summary className="small">Copy-paste website form snippet</summary><pre className="snip">{snippet}</pre><Copy text={snippet} /></details>
        <Url label="✉️ Email forwarding / BCC webhook" url={urls.email} hint="Use with Resend, Postmark, Mailgun or SendGrid inbound routing, or Zapier/Make. Mail you BCC from your own address resets the cold-lead clock automatically." />
        <Url label="🔌 Generic webhook (Zapier / Make / n8n)" url={urls.generic} />
        <p><button onClick={() => window.confirm('Rotating the token breaks every URL above until you update them. Continue?') && api('/connect/rotate-token', { method: 'POST' }).then(load)}>Rotate token</button></p>
      </div>
      {Object.keys(SPECS).map(k => <ConnectorCard key={k} kind={k} info={d.connectors[k]} urls={urls} token={token} canManage={can} reload={load} />)}
    </>}
  </>;
}
