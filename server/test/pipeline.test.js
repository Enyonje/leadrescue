// End-to-end checks for the Sales Pipeline + Autopilot, reproducing "I uploaded prospects and nobody was contacted".
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LR_NO_BOOT = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';
process.env.RESEND_API_KEY = 'test-key';
const skip = !process.env.DATABASE_URL && 'DATABASE_URL not set';
const T = Date.now();
process.env.OPERATOR_EMAILS = `owner${T}@lr.test`;

let app, server, base, op, cust;
const realFetch = globalThis.fetch; const allMail = [];
const sales = () => allMail.filter(m => m.reply_to); // prospect outreach only (lifecycle/welcome mail has no reply-to)
const call = async (path, { token, method = 'GET', body, headers = {} } = {}) => {
  const r = await realFetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
test.before(async () => {
  if (skip) return;
  const { migrate } = await import('../src/db.js'); await migrate(); // production runs this at boot
  ({ app } = await import('../src/index.js'));
  server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = async (url, o) => { if (String(url).startsWith('https://api.resend.com')) { allMail.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ id: 'm' + allMail.length }) }; } return realFetch(url, o); };
  const reg = async (email) => (await call('/api/auth/register', { method: 'POST', body: { email, password: 'password123', biz: 'Biz' } })).data;
  op = await reg(`owner${T}@lr.test`); cust = await reg(`customer${T}@lr.test`);
});
test.after(() => { globalThis.fetch = realFetch; server?.close(); });

const TUE = new Date('2026-12-29T10:00:00Z'), SAT = new Date('2026-12-26T10:00:00Z');
const settings = (extra = {}) => ({ enabled: true, sender_name: 'Evans', postal_address: '1 Moi Ave, Nairobi', reply_to: 'evans@lr.test', daily_send_cap: 10, ...extra });

test('uploaded prospects are adopted, contacted, and every blocked one is explained', { skip }, async () => {
  const { runAcquisition } = await import('../src/acquisition.js');
  const imp = await call('/api/sales-prospects/import', { token: op.token, method: 'POST', body: { prospects: [
    { company: `Alpha ${T}`, email: `a${T}@alpha.co.ke`, website: 'https://alpha.co.ke' },
    { company: `Beta ${T}`, email: `b${T}@beta.co.ke` },
    { company: `Gamma ${T}`, website: 'https://gamma.co.ke' },
    { company: `Delta ${T}`, phone: '+254700000001' },
  ] } });
  assert.equal(imp.data.imported, 4);
  const list = (await call('/api/sales-prospects', { token: op.token })).data;
  const id = n => list.find(p => p.company === `${n} ${T}`).id;
  await call(`/api/sales-prospects/${id('Beta')}/permission-basis`, { token: op.token, method: 'POST', body: { basis: 'Published on their site; B2B relevance.' } });

  assert.equal((await call('/api/acquisition/settings', { token: op.token, method: 'PUT', body: settings() })).status, 200, 'can be enabled without discovery niches');
  const deps = { searchPlaces: async () => [], findContact: async site => (site.includes('gamma') ? { email: `info@gamma.co.ke`, source_url: 'https://gamma.co.ke/contact', review: { fit_score: 30, potential_gaps: ['Contact form'] } } : null) };

  const r1 = await runAcquisition({ now: TUE, deps });
  assert.equal(r1.sent, 2, 'Beta (has basis) and Gamma (email found, low fit is bypassed for imports) are emailed');
  assert.ok(sales().length === 2 && sales().every(m => /Unsubscribe:/.test(m.text) && m.reply_to === 'evans@lr.test'));
  const st = (await call('/api/acquisition', { token: op.token })).data;
  const reasons = Object.fromEntries(st.report.blocked.map(b => [b.company, b.reason]));
  assert.match(reasons[`Alpha ${T}`], /lawful-basis/); assert.match(reasons[`Delta ${T}`], /nothing to contact/);
  assert.equal(st.stats.contacted >= 2, true);
  assert.ok(st.last_summary?.at, 'the last run is recorded');

  // one default basis note unblocks the whole import
  await call('/api/acquisition/settings', { token: op.token, method: 'PUT', body: settings({ import_basis: 'Business contact from a directory I compiled; B2B relevance' }) });
  const r2 = await runAcquisition({ now: TUE, deps });
  assert.equal(r2.sent, 1, 'Alpha is adopted and contacted once the default basis exists');
  assert.equal(sales().length, 3);
  const alpha = (await call('/api/sales-prospects', { token: op.token })).data.find(p => p.id === id('Alpha'));
  assert.match(alpha.outreach_permission_basis, /applied/);
});

test('weekend and cap are explained, never silent', { skip }, async () => {
  const { runAcquisition, sendGate } = await import('../src/acquisition.js');
  const r = await runAcquisition({ now: SAT, deps: { searchPlaces: async () => [] } });
  assert.equal(r.sent, 0); assert.ok(r.notes.some(n => /weekdays/.test(n)), 'tells you it is the weekend');
  const base = { enabled: true, config: { sender_name: 'E', postal_address: 'x', reply_to: 'e@x.co', send_hour_start: 6, send_hour_end: 15, daily_send_cap: 5 } };
  assert.match(sendGate(base, 5, TUE).reason, /Daily cap/);
  assert.match(sendGate(base, 0, new Date('2026-12-29T20:00:00Z')).reason, /sending window/);
  assert.equal(sendGate(base, 0, TUE).ok, true);
  assert.match(sendGate({ ...base, enabled: false }, 0, TUE).reason, /switched off/);
});

test('"Send now" in the pipeline queue really sends, and refuses unsafe sends', { skip }, async () => {
  const { q } = await import('../src/db.js');
  const mk = async (company, over = {}) => {
    const p = (await call('/api/sales-prospects', { token: op.token, method: 'POST', body: { company: `${company} ${T}`, email: `${company.toLowerCase()}${T}@x.co`, ...over } })).data;
    await call(`/api/sales-prospects/${p.id}/permission-basis`, { token: op.token, method: 'POST', body: { basis: over.nobasis ? '' : 'Documented basis' } });
    const when = new Date(Date.now() + 3600e3).toISOString();
    const s = await call(`/api/sales-prospects/${p.id}/outreach-schedule`, { token: op.token, method: 'POST', body: { items: [{ step: 1, channel: 'email', scheduled_at: when, subject: 'Hello', body: 'Hi there' }] } });
    return { p, item: s.data.scheduled?.[0], s };
  };
  const good = await mk('Sendable');
  const before = sales().length;
  const sent = await call(`/api/sales-outreach-queue/${good.item.id}/send`, { token: op.token, method: 'POST' });
  assert.equal(sent.status, 200); assert.equal(sales().length, before + 1);
  assert.match(sales().at(-1).text, /Evans, LeadRescue/); assert.ok(sales().at(-1).headers['List-Unsubscribe']);
  assert.equal((await call(`/api/sales-outreach-queue/${good.item.id}/send`, { token: op.token, method: 'POST' })).status, 409, 'cannot send the same step twice');

  const opted = await mk('Optedout'); await call(`/api/sales-prospects/${opted.p.id}/opt-out`, { token: op.token, method: 'POST' });
  const blocked = await call(`/api/sales-outreach-queue/${opted.item.id}/send`, { token: op.token, method: 'POST' });
  assert.ok([404, 409].includes(blocked.status)); assert.equal(sales().length, before + 1, 'nothing sent to an opted-out prospect');
  assert.equal((await call(`/api/sales-outreach-queue/${good.item.id}/send`, { token: cust.token, method: 'POST' })).status, 403, 'customers cannot use it');
});

test('scheduler endpoint is locked, and runs every worker when called', { skip }, async () => {
  assert.equal((await call('/api/cron/tick')).status, 501, 'disabled until CRON_SECRET is set');
  process.env.CRON_SECRET = 'cron-secret-cron-secret';
  assert.equal((await call('/api/cron/tick?key=wrong-secret-wrong-secre')).status, 401);
  const ok = await call('/api/cron/tick', { headers: { 'x-cron-secret': 'cron-secret-cron-secret' } });
  assert.equal(ok.status, 200);
  for (const k of ['deliver', 'auto_send', 'fallback', 'autopilot_cold', 'digests', 'acquisition', 'lifecycle']) assert.ok(k in ok.data.results, k);
  assert.ok(!Object.values(ok.data.results).some(r => r && r.error), JSON.stringify(ok.data.results));
});

test('feature sweep: no GET route returns a server error for a customer or the operator', { skip }, async () => {
  const routes = [...new Set(app._router.stack.filter(l => l.route?.methods?.get).map(l => l.route.path))]
    .filter(p => typeof p === 'string' && p.startsWith('/api/') && !p.includes(':') && !p.includes('*') && !/webhook|cron|oauth|events|stream|export/.test(p));
  assert.ok(routes.length > 15, `found ${routes.length} routes`);
  const failures = [];
  for (const [who, token] of [['customer', cust.token], ['operator', op.token]]) {
    for (const p of routes) {
      const c = new AbortController(); const t = setTimeout(() => c.abort(), 4000);
      try { const r = await realFetch(base + p, { headers: { Authorization: 'Bearer ' + token }, signal: c.signal }); if (r.status >= 500 && r.status !== 501) failures.push(`${who} ${p} -> ${r.status}`); }
      catch { /* timeouts on streaming endpoints are fine */ } finally { clearTimeout(t); }
    }
  }
  assert.deepEqual(failures, []);
});
