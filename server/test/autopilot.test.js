import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LR_NO_BOOT = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';
process.env.RESEND_API_KEY = 'test-key';
const { signToken, verifyToken } = await import('../src/tokens.js');
const { robotsDisallows, extractEmails, pickBestEmail } = await import('../src/web.js');
const { buildSequence, renderEmail } = await import('../src/acquisition.js');
const { dueKind, stepsFor } = await import('../src/lifecycle.js');

test('signed tokens round-trip and reject tampering', () => {
  const t = signToken('p', 42);
  assert.deepEqual(verifyToken(t), { kind: 'p', id: 42 });
  assert.equal(verifyToken(t.slice(0, -2) + 'xx'), null);
  assert.equal(verifyToken('garbage'), null);
});
test('robots.txt: disallow rules are honoured, missing file allows', () => {
  assert.equal(robotsDisallows('User-agent: *\nDisallow: /contact', '/contact'), true);
  assert.equal(robotsDisallows('User-agent: *\nDisallow: /private\nAllow: /private/open', '/private/open'), false);
  assert.equal(robotsDisallows('User-agent: *\nDisallow: /', '/'), true);
  assert.equal(robotsDisallows(null, '/'), false);
});
test('email extraction ignores junk and prefers same-domain role addresses', () => {
  const html = '<a href="mailto:info@acme.co.ke">x</a> logo@2x.png noreply@acme.co.ke someone@gmail.com wix@sentry.io';
  const emails = extractEmails(html);
  assert.ok(!emails.some(e => /noreply|sentry|png/.test(e)));
  assert.equal(pickBestEmail(emails, 'www.acme.co.ke'), 'info@acme.co.ke');
});
test('sequence is 3 plain emails with a signed ref link and an honest hedge', () => {
  const p = { id: 7, company: 'Acme Dental', contact_name: '', website_analysis: { potential_gaps: ['Enquiry / quote / booking call-to-action'] } };
  const s = buildSequence(p, { sender_name: 'Evans' });
  assert.equal(s.length, 3); assert.deepEqual(s.map(x => x.days), [0, 4, 9]);
  assert.match(s[0].body, /ref=/); assert.match(s[0].body, /may have missed them/);
  assert.equal(verifyToken(s[0].body.match(/ref=([\w.-]+)/)[1]).id, 7);
});
test('every outbound email carries identity, address and a one-click unsubscribe', () => {
  const m = renderEmail({ id: 7 }, { subject: 'Hi', body: 'Body' }, { sender_name: 'Evans', postal_address: '1 Moi Ave, Nairobi', reply_to: 'e@x.co' });
  assert.match(m.text, /Evans, LeadRescue/); assert.match(m.text, /1 Moi Ave/); assert.match(m.text, /\/u\//);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
});
test('lifecycle emails follow the customer journey and stay quiet when not needed', () => {
  const fresh = { test_lead: false, real_lead: false, sent_any: false, draft_waiting: false };
  assert.deepEqual(dueKind(fresh, 1), ['welcome']);
  assert.ok(dueKind(fresh, 30).includes('test_nudge'));
  assert.ok(!dueKind({ ...fresh, test_lead: true }, 30).includes('test_nudge'));
  assert.ok(dueKind({ ...fresh, test_lead: true, draft_waiting: true }, 60).includes('approve_nudge'));
  assert.ok(dueKind({ test_lead: true, real_lead: true, sent_any: true }, 200).includes('checkin'));
  assert.ok(!dueKind({ test_lead: true, real_lead: true, sent_any: true }, 400).includes('winback'));
  const steps = stepsFor({ test_lead: true, real_lead: false, sent_any: false, autosend_enabled: false });
  assert.deepEqual(steps.map(x => x.done), [true, true, false, false, false]);
});

const db = process.env.DATABASE_URL ? await import('../src/db.js') : null;
const opts = { skip: !db && 'DATABASE_URL not set' };
if (db) { const { migrate } = db; await migrate(); }

test('autopilot safety rules end to end', opts, async () => {
  const { q } = db;
  const { sequenceTick, sendTick, getSettings, convertSignup, handleUnsubscribe, isOperatorUser } = await import('../src/acquisition.js');
  const tag = Date.now();
  process.env.OPERATOR_EMAILS = `op${tag}@lr.test`;
  const u = (await q(`INSERT INTO users(email,password_hash,biz) VALUES($1,'x','Op') RETURNING *`, [`op${tag}@lr.test`])).rows[0];
  const ws = (await q(`INSERT INTO workspaces(name,owner_user_id,plan) VALUES('Op',$1,'free') RETURNING id`, [u.id])).rows[0].id;
  assert.equal(isOperatorUser(u), true); assert.equal(isOperatorUser({ id: 1, email: 'someone@else.com' }), false);
  await q(`INSERT INTO acq_settings(workspace_id,enabled,config) VALUES($1,true,$2::jsonb)`, [ws, JSON.stringify({ sender_name: 'Evans', postal_address: '1 Moi Ave', reply_to: 'e@x.co', daily_send_cap: 2, send_hour_start: 6, send_hour_end: 15 })]);
  const mk = async (name, email, site, fit) => (await q(`INSERT INTO sales_prospects(workspace_id,company,website,email,stage,auto_status,fit_score,source,outreach_permission_basis,website_analysis) VALUES($1,$2,$3,$4,'qualified','ready',$5,'autopilot_places','published on site','{"potential_gaps":["Phone number visible"]}') RETURNING id`, [ws, name, site, email, fit])).rows[0].id; // distinct scores make the send order deterministic
  const ids = [await mk(`A${tag}`, `a${tag}@alpha.co.ke`, 'https://alpha.co.ke', 90), await mk(`B${tag}`, `b${tag}@beta.co.ke`, 'https://beta.co.ke', 80), await mk(`C${tag}`, `c${tag}@gamma.co.ke`, 'https://gamma.co.ke', 70)];
  const st = await getSettings(ws);
  assert.equal(await sequenceTick(ws, st), 3);
  assert.equal(await sequenceTick(ws, st), 0, 'sequencing is idempotent');

  const sentBodies = []; const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => { sentBodies.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ id: 'm1' }) }; };
  try {
    assert.equal(await sendTick(ws, st, new Date('2026-12-26T10:00:00Z')), 0, 'nothing is sent on a Saturday');
    assert.equal(await sendTick(ws, st, new Date('2026-12-28T20:00:00Z')), 0, 'nothing is sent outside working hours');
    assert.equal(await sendTick(ws, st, new Date('2026-12-28T10:00:00Z')), 2, 'daily cap of 2 is respected');
    assert.equal(await sendTick(ws, st, new Date('2026-12-28T10:05:00Z')), 0, 'cap holds for the rest of the day');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(sentBodies.length, 2);
  assert.ok(sentBodies.every(b => b.headers['List-Unsubscribe'] && b.reply_to === 'e@x.co' && /Unsubscribe:/.test(b.text)));

  const contacted = (await q(`SELECT id FROM sales_prospects WHERE id=ANY($1) AND stage='contacted' ORDER BY id`, [ids])).rows.map(r => r.id);
  assert.equal(contacted.length, 2);
  // opt-out stops everything for that prospect
  const optOut = contacted[0];
  assert.equal(await handleUnsubscribe(signToken('p', optOut)), true);
  assert.equal((await q(`SELECT count(*)::int n FROM sales_outreach_queue WHERE prospect_id=$1 AND status='scheduled'`, [optOut])).rows[0].n, 0);
  // signing up stops outreach and marks the prospect won (by ref link, by exact email, and by company domain; never by free-mail domain)
  const mkUser = async email => (await q(`INSERT INTO users(email,password_hash,biz) VALUES($1,'x','C') RETURNING *`, [email])).rows[0];
  const viaRef = await mkUser(`r${tag}@random.org`);
  assert.equal(await convertSignup({ user: viaRef, ref: signToken('p', contacted[1]) }), contacted[1]);
  const viaDomain = await mkUser(`boss${tag}@gamma.co.ke`);
  assert.equal(await convertSignup({ user: viaDomain, ref: null }), ids[2]);
  const gm = await mkUser(`x${tag}@gmail.com`);
  await q(`UPDATE sales_prospects SET email=$2 WHERE id=$1`, [ids[0], `x${tag}@gmail.com`]);
  assert.equal(await convertSignup({ user: gm, ref: null }), ids[0], 'exact email still matches');
  const won = (await q(`SELECT stage,converted_user_id FROM sales_prospects WHERE id=ANY($1) AND stage='won'`, [ids])).rows;
  assert.ok(won.length >= 2 && won.every(r => r.converted_user_id));
  assert.equal((await q(`SELECT count(*)::int n FROM sales_outreach_queue WHERE prospect_id=ANY($1) AND status='scheduled'`, [[contacted[1], ids[2]]])).rows[0].n, 0, 'no scheduled mail remains for people who signed up');
});

test('lifecycle: emails send once, honour opt-out, and the activation test lead is real', opts, async () => {
  const { q } = db; const { sendLifecycle } = await import('../src/lifecycle.js');
  const tag = Date.now() + 1;
  const u = (await q(`INSERT INTO users(email,password_hash,biz) VALUES($1,'x','Shop') RETURNING *`, [`cust${tag}@lr.test`])).rows[0];
  await q(`INSERT INTO workspaces(name,owner_user_id,plan) VALUES('Shop',$1,'free')`, [u.id]);
  const calls = []; const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => { calls.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ id: 'm' }) }; };
  try {
    assert.equal((await sendLifecycle(u.id, 'welcome')).sent, 'welcome');
    assert.equal((await sendLifecycle(u.id, 'welcome')).skipped, 'already_sent');
    await q('UPDATE users SET lifecycle_opt_out=true WHERE id=$1', [u.id]);
    assert.equal((await sendLifecycle(u.id, 'test_nudge')).skipped, 'opted_out');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.length, 1); assert.equal(calls[0].to[0], u.email); assert.ok(calls[0].headers['List-Unsubscribe']);
});

test('HTTP: customers cannot reach operator tools; first-win checklist and public links work', opts, async () => {
  const tag = Date.now() + 2;
  process.env.OPERATOR_EMAILS = `boss${tag}@lr.test`;
  const { app } = await import('../src/index.js');
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => (String(url).startsWith('https://api.resend.com') ? { ok: true, json: async () => ({ id: 'm' }) } : realFetch(url, o));
  const call = async (path, { token, method = 'GET', body } = {}) => { const r = await realFetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
  try {
    const reg = async email => (await call('/api/auth/register', { method: 'POST', body: { email, password: 'password123', biz: 'Test Biz' } })).data;
    const boss = await reg(`boss${tag}@lr.test`), cust = await reg(`cust${tag}@lr.test`);
    assert.equal(boss.user.is_operator, true); assert.equal(cust.user.is_operator, false);
    for (const p of ['/api/sales-prospects', '/api/sales-revenue-dashboard', '/api/acquisition']) {
      assert.equal((await call(p, { token: cust.token })).status, 403, `customer blocked from ${p}`);
      assert.equal((await call(p, { token: boss.token })).status, 200, `operator allowed on ${p}`);
    }
    assert.equal((await call('/api/sales-prospects/discover', { token: cust.token, method: 'POST', body: { query: 'dentist' } })).status, 403, 'customers cannot spend the Maps key');
    const on = await call('/api/acquisition/settings', { token: boss.token, method: 'PUT', body: { enabled: true } });
    assert.equal(on.status, 409); assert.match(on.data.error, /sender name/);
    const ok = await call('/api/acquisition/settings', { token: boss.token, method: 'PUT', body: { enabled: true, niches: ['dental clinic'], locations: ['Nairobi'], sender_name: 'Evans', postal_address: '1 Moi Ave, Nairobi', reply_to: 'evans@x.co' } });
    assert.equal(ok.status, 200); assert.equal(ok.data.enabled, true);

    let a = (await call('/api/activation', { token: cust.token })).data;
    assert.equal(a.done, 1); assert.equal(a.next.key, 'test');
    assert.equal((await call('/api/activation/test-lead', { token: cust.token, method: 'POST' })).status, 201);
    assert.equal((await call('/api/activation/test-lead', { token: cust.token, method: 'POST' })).data.already, true, 'test lead is created once');
    a = (await call('/api/activation', { token: cust.token })).data;
    assert.equal(a.steps.find(s => s.key === 'test').done, true); assert.equal(a.next.key, 'approve');
    const drafts = (await call('/api/outreach', { token: cust.token })).data;
    assert.ok(drafts.some(d => d.lead_name === 'Test lead (you)'), 'a real draft waits for approval');

    const f = await realFetch(`${base}/f/${signToken('f', cust.user.id)}/5`); assert.equal(f.status, 200);
    assert.equal((await realFetch(`${base}/f/bad/5`)).status, 400);
    const u = await realFetch(`${base}/u/${signToken('l', cust.user.id)}`, { method: 'POST' }); assert.equal(u.status, 200);
    assert.equal((await realFetch(`${base}/u/not-a-token`)).status, 400);
  } finally { globalThis.fetch = realFetch; server.close(); }
});

test('HTTP: the cold-email draft is plain text with real line breaks', opts, async () => {
  const tag = Date.now() + 3;
  process.env.OPERATOR_EMAILS = `drafter${tag}@lr.test`;
  const { app } = await import('../src/index.js');
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { token, method = 'GET', body } = {}) => { const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
  try {
    const { token } = (await call('/api/auth/register', { method: 'POST', body: { email: `drafter${tag}@lr.test`, password: 'password123', biz: 'nexus' } })).data;
    const p = (await call('/api/sales-prospects', { token, method: 'POST', body: { company: 'Realty Plus Ltd', niche: 'Real estate', email: `info${tag}@realty.test` } })).data;
    const d = (await call(`/api/sales-prospects/${p.id}/draft`, { token, method: 'POST', body: {} })).data;
    assert.ok(!d.body.includes('\\n'), 'no literal backslash-n in the draft');
    assert.ok(d.body.includes('\n\n'), 'paragraphs are separated by real blank lines');
    assert.match(d.body, /^Hello Realty Plus Ltd team,\n\nI’m reaching out from nexus\./);
  } finally { server.close(); }
});
