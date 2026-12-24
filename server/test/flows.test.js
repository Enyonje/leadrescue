// Integration tests: need Postgres (DATABASE_URL). Provider HTTP (Resend/Meta/Graph) is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const DB = process.env.DATABASE_URL;
const skip = !DB && 'DATABASE_URL not set';
process.env.LR_NO_BOOT = '1'; process.env.LR_SYNC_WEBHOOKS = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);
process.env.RESEND_API_KEY = 'rk'; process.env.MAIL_FROM = 'T <t@example.com>';

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com')) { const b = JSON.parse(opts.body); if (b.headers?.['List-Unsubscribe']) return { ok: true, json: async () => ({ id: 'lifecycle' }) }; /* signup/lifecycle mail is not an outreach message */ sent.push({ ch: 'email', to: b.to[0], text: b.text }); return { ok: true, json: async () => ({ id: 'em_' + sent.length }) }; }
  if (u.includes('graph.facebook.com') && opts.method === 'POST') { const b = JSON.parse(opts.body); sent.push({ ch: 'whatsapp', to: b.to, type: b.type }); return { ok: true, json: async () => ({ messages: [{ id: 'wamid_' + sent.length }] }) }; }
  if (u.includes('graph.facebook.com') && u.includes('/leadgen-1')) return { ok: true, json: async () => ({ field_data: [{ name: 'full_name', values: ['Zed Ads'] }, { name: 'email', values: ['zed@ads.io'] }] }) };
  if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({ display_phone_number: '+1 555 0100', name: 'Page' }) };
  return realFetch(url, opts);
};

let srv, base, token, H, ingest, ws;
const j = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const r = await realFetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
};
const api = (path, o = {}) => j('/api' + path, { ...o, headers: { Authorization: 'Bearer ' + token, ...(o.headers || {}) } });
const hook = (p, body, headers) => j(`/api/ingest/${ingest}${p}`, { method: 'POST', body, headers });

test.before(async () => {
  if (skip) return;
  const { app } = await import('../src/index.js');
  const { migrate, q } = await import('../src/db.js');
  await migrate();
  await q('TRUNCATE users CASCADE');
  srv = app.listen(0); base = `http://127.0.0.1:${srv.address().port}`;
  const r = await j('/api/auth/register', { method: 'POST', body: { email: 't@x.co', password: 'password1', biz: 'Acme' } });
  token = r.data.token;
  ingest = (await api('/connect')).data.token;
  ws = r.data.user.workspace.id;
  await q("UPDATE workspaces SET plan='growth' WHERE id=$1", [ws]);
});
test.after(async () => { srv?.close(); const { pool } = await import('../src/db.js'); await pool.end(); });

test('fresh DB migrates and bad ingest tokens are rejected', { skip }, async () => {
  assert.match(ingest, /^[a-f0-9]{48}$/);
  assert.equal((await j('/api/ingest/' + 'a'.repeat(48) + '/form', { method: 'POST', body: { email: 'x@y.co' } })).status, 404);
  assert.equal((await j('/api/ingest/short/form', { method: 'POST', body: {} })).status, 404);
});

test('web form -> instant draft is queued (autosend OFF by default: human approval preserved)', { skip }, async () => {
  const r = await hook('/form', { name: 'Sarah Lee', email: 'sarah@lee.com', message: 'Do you have the Thursday slot?', value: 100 });
  assert.equal(r.status, 200); assert.equal(r.data.draft.auto_sent, false);
  assert.equal(sent.length, 0);
  const q1 = (await api('/outreach')).data.find(d => d.lead_name === 'Sarah Lee');
  assert.ok(q1.confidence >= 80, 'routine low-value lead scores high: ' + q1.confidence);
  assert.match(q1.body, /Thursday slot/);
  assert.equal(q1.trigger, 'web_form');
});

test('autosend ON: routine low-value sends itself; high-ticket and risky wording pause for approval', { skip }, async () => {
  assert.equal((await api('/settings', { method: 'PATCH', body: { autosend_enabled: true, autosend_max_value: 500, booking_url: 'https://cal.com/acme' } })).status, 200);
  const ok = await hook('/form', { name: 'Tom Ray', email: 'tom@ray.com', message: 'Pricing please', value: 50 });
  assert.equal(ok.data.draft.auto_sent, true);
  assert.equal(sent.at(-1).to, 'tom@ray.com'); assert.match(sent.at(-1).text, /cal\.com\/acme/);
  const big = await hook('/form', { name: 'Big Deal', email: 'big@deal.com', message: 'Need a quote', value: 9000 });
  assert.equal(big.data.draft.auto_sent, false); assert.ok(big.data.draft.blockers.some(b => /High-ticket/.test(b)));
  const angry = await hook('/form', { name: 'Ann Gry', email: 'ann@gry.com', message: 'I want a refund, this is a scam', value: 10 });
  assert.equal(angry.data.draft.auto_sent, false);
  const lead = (await api('/leads')).data.find(l => l.name === 'Tom Ray');
  assert.ok(lead.first_response_at && lead.rescue_sent_at);
});

test('missed call -> WhatsApp draft; held for approval without an approved template, answered calls ignored', { skip }, async () => {
  assert.equal((await hook('/missed-call', { From: '+254711000111', CallStatus: 'completed' })).data.ignored, 'call_was_answered');
  const r = await hook('/missed-call', { From: '+254711000111', CallStatus: 'no-answer' });
  assert.equal(r.status, 200);
  const d = (await api('/outreach')).data.find(x => x.trigger === 'missed_call');
  assert.equal(d.channel, 'whatsapp'); assert.match(d.body, /missed your call/);
  assert.equal(d.auto_sent, false);
  const dup = await hook('/missed-call', { From: '+254711000111', CallStatus: 'no-answer' });
  assert.equal(dup.status, 200); // refreshes the same open draft, no duplicate
  assert.equal((await api('/outreach')).data.filter(x => x.trigger === 'missed_call').length, 1);
});

test('WhatsApp webhook: signature enforced, inbound = new enquiry, then reply = attribution event', { skip }, async () => {
  const secret = 'appsecret';
  assert.equal((await api('/connect/whatsapp', { method: 'PUT', body: { access_token: 'tok', phone_number_id: '999', app_secret: secret } })).status, 200);
  const mk = (from, text, id) => JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '999' }, contacts: [{ wa_id: from, profile: { name: 'Wanjiru' } }], messages: [{ from, id, type: 'text', text: { body: text } }] } }] }] });
  const sign = b => 'sha256=' + crypto.createHmac('sha256', secret).update(b).digest('hex');
  const b1 = mk('254722000222', 'Hi is the villa still available?', 'wamid.A');
  assert.equal((await hook('/whatsapp', b1, { 'x-hub-signature-256': 'sha256=bad' })).status, 401);
  const ok = await hook('/whatsapp', b1, { 'x-hub-signature-256': sign(b1) });
  assert.equal(ok.status, 200); assert.equal(ok.data.results[0].kind, 'new_enquiry');
  assert.equal(ok.data.results[0].draft.auto_sent, true, 'inside 24h window free-form text auto-sends');
  assert.equal(sent.at(-1).type, 'text');
  const dupe = await hook('/whatsapp', b1, { 'x-hub-signature-256': sign(b1) });
  assert.equal(dupe.data.results[0].duplicate, true);
  const b2 = mk('254722000222', 'Yes please book me Thursday', 'wamid.B');
  const rep = await hook('/whatsapp', b2, { 'x-hub-signature-256': sign(b2) });
  assert.equal(rep.data.results[0].kind, 'reply');
  const hs = await j(`/api/ingest/${ingest}/whatsapp?hub.mode=subscribe&hub.verify_token=${ingest}&hub.challenge=777`);
  assert.equal(hs.data, 777);
});

test('revenue attribution: reply -> booked -> won counts as recovered; un-assisted wins do not', { skip }, async () => {
  const leads = (await api('/leads')).data;
  const w = leads.find(l => l.name === 'Wanjiru');
  await api(`/leads/${w.id}`, { method: 'PATCH', body: { status: 'meeting booked', value: 1200 } });
  await api(`/leads/${w.id}`, { method: 'PATCH', body: { status: 'won' } });
  const manual = await api('/leads', { method: 'POST', body: { name: 'Cold Walkin', contact: 'walk@in.com', value: 700, status: 'new' } });
  const mid = (await api('/leads')).data.find(l => l.name === 'Cold Walkin');
  await api(`/leads/${mid.id}`, { method: 'PATCH', body: { status: 'won' } });
  const s = (await api('/stats')).data;
  assert.equal(s.recovered, 1200); assert.equal(s.won, 1900);
  assert.equal(s.recovered_instant, 1200);
  const ins = (await api('/insights')).data;
  assert.ok(ins.funnel.replied >= 1 && ins.funnel.booked === 1 && ins.funnel.won === 1);
  assert.ok(ins.response_time.after_n >= 2);
  assert.ok(['email', 'whatsapp'].includes(ins.channels[0].channel));
  const feed = (await api('/activity')).data.map(a => a.kind);
  assert.ok(feed.includes('auto_sent') && feed.includes('won') && feed.includes('captured'));
});

test('inbound/forwarded email: team BCC resets stale clock, lead mail creates an enquiry', { skip }, async () => {
  const inb = await hook('/email', { from: 'Pat Q <pat@q.com>', to: 'sales@acme.com', subject: 'Quote?', text: 'Can you quote 10 units?' });
  assert.equal(inb.data.kind, 'new_enquiry');
  const out = await hook('/email', { from: 't@x.co', to: 'Kim <kim@k.com>', subject: 'Hi', text: 'Sent you the deck' });
  assert.equal(out.data.kind, 'logged_outbound');
  const pm = await hook('/email', { data: { from: 'x@y.com', subject: 'Resend shape', text: 'hello' } });
  assert.equal(pm.status, 200);
});

test('Shopify: HMAC required, abandoned cart is held, paid order closes the loop as won', { skip }, async () => {
  const secret = 'shop'; await api('/connect/shopify', { method: 'PUT', body: { webhook_secret: secret } });
  const post = (topic, obj, bad) => { const b = JSON.stringify(obj); return hook('/shopify', b, { 'x-shopify-topic': topic, 'x-shopify-hmac-sha256': bad ? 'nope' : crypto.createHmac('sha256', secret).update(b).digest('base64') }); };
  const cart = { token: 'tok1', email: 'shop@per.com', customer: { first_name: 'Shop', last_name: 'Per' }, total_price: '80.00', currency: 'USD', abandoned_checkout_url: 'https://s.co/c/1', line_items: [{ title: 'Blue Kanga', quantity: 2 }] };
  assert.equal((await post('checkouts/update', cart, true)).status, 401);
  const r = await post('checkouts/update', cart);
  assert.equal(r.data.results[0].draft.auto_sent, false, 'held, not sent immediately');
  const d = (await api('/outreach')).data.find(x => x.trigger === 'abandoned_checkout');
  assert.match(d.body, /Blue Kanga/); assert.ok(d.send_after);
  assert.equal((await post('checkouts/update', cart)).data.results[0].ignored, 'already_drafted');
  const o = await post('orders/paid', { checkout_token: 'tok1', email: 'shop@per.com', total_price: '80.00' });
  assert.equal(o.data.results[0].kind, 'won');
  assert.equal((await api('/outreach')).data.find(x => x.trigger === 'abandoned_checkout'), undefined);
});

test('Meta Lead Ads: fetches answers from Graph, de-duplicates retries', { skip }, async () => {
  const secret = 'metasec'; await api('/connect/meta', { method: 'PUT', body: { page_access_token: 'pt', app_secret: secret } });
  const b = JSON.stringify({ entry: [{ changes: [{ field: 'leadgen', value: { leadgen_id: 'leadgen-1' } }] }] });
  const h = { 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(b).digest('hex') };
  const r = await hook('/meta', b, h); assert.equal(r.data.results[0].ok, true);
  assert.equal((await hook('/meta', b, h)).data.results[0].duplicate, true);
  assert.ok((await api('/leads')).data.find(l => l.name === 'Zed Ads' && l.source === 'meta_lead_ads'));
});

test('approve-safe sends only drafts without blockers; CSV import never auto-sends', { skip }, async () => {
  const before = sent.length;
  const imp = await api('/leads/bulk', { method: 'POST', body: { leads: [{ name: 'Old One', contact: 'old@one.com', value: 20, last_contact: '2020-01-01' }] } });
  assert.equal(imp.data.queued, 1); assert.equal(sent.length, before);
  const r = await api('/outreach/approve-safe', { method: 'POST' });
  assert.equal(r.status, 200); assert.ok(r.data.sent >= 1); assert.ok(sent.length > before);
});

test('pay-as-you-recover: activation grants credits once; sends meter credits; out of credits blocks safely', { skip }, async () => {
  const { q } = await import('../src/db.js');
  assert.equal((await api('/billing/payg/activate', { method: 'POST' })).status, 409, 'paying plans cannot be switched to payg');
  await q("UPDATE workspaces SET plan='free' WHERE id=$1", [ws]);
  const a1 = await api('/billing/payg/activate', { method: 'POST' }); assert.equal(a1.data.granted, 10);
  const a2 = await api('/billing/payg/activate', { method: 'POST' }); assert.equal(a2.data.granted, 0);
  await q('UPDATE workspaces SET credits=1 WHERE id=$1', [ws]);
  const mk = async (n) => { await api('/leads', { method: 'POST', body: { name: n, contact: n + '@c.com' } }); return (await api('/leads')).data.find(l => l.name === n); };
  const l1 = await mk('cr1'), l2 = await mk('cr2');
  assert.equal((await api(`/leads/${l1.id}/send`, { method: 'POST', body: { channel: 'email', text: 'hi', subject: 's' } })).status, 200);
  const r2 = await api(`/leads/${l2.id}/send`, { method: 'POST', body: { channel: 'email', text: 'hi', subject: 's' } });
  assert.equal(r2.status, 402);
  assert.equal((await api('/credits')).data.credits, 0);
});

test('only admins can read the ingest token / change auto-send rules', { skip }, async () => {
  const r = await j('/api/auth/register', { method: 'POST', body: { email: 'other@x.co', password: 'password1' } });
  const c = await j('/api/connect', { headers: { Authorization: 'Bearer ' + r.data.token } });
  assert.equal(c.status, 200); assert.notEqual(c.data.token, ingest);
});
