import test from 'node:test';
import assert from 'node:assert/strict';
import { assessConfidence, autoSendDecision, templateMessage, splitDraft } from '../src/logic.js';
import { verifyMetaSignature, verifyShopifyHmac, encryptJson, decryptJson } from '../src/secrets.js';
import { normalizeEmailPayload, pickContact } from '../src/intake.js';
import crypto from 'node:crypto';

const ws = { autosend_enabled: true, autosend_min_confidence: 85, autosend_max_value: 500, autosend_daily_cap: 2, plan: 'growth', credits: 0 };
const caps = { email: true, whatsapp: true, whatsapp_template: false };
const lead = { name: 'A B', contact: 'a@b.com', value: 50, status: 'new', notes: '' };
const base = { lead, draft: { body: 'Hi A, thanks for reaching out.', source: 'ai' }, channel: 'email', trigger: 'web_form', workspace: ws, caps };

test('routine low-value reply scores high and auto-sends', () => {
  const a = assessConfidence(base);
  assert.ok(a.score >= 85, String(a.score)); assert.deepEqual(a.blockers, []);
  assert.equal(autoSendDecision(a, ws, 0).send, true);
});
test('hard blockers always win over score', () => {
  for (const [over, re] of [[{ lead: { ...lead, value: 9999 } }, /High-ticket/], [{ lead: { ...lead, notes: 'threatening a lawyer' } }, /complaint/], [{ lead: { ...lead, replied_at: new Date() } }, /replied/], [{ lastOutboundHoursAgo: 2 }, /last 12 hours/], [{ lead: { ...lead, contact: 'nope' } }, /valid email/], [{ caps: { ...caps, email: false } }, /not configured/], [{ workspace: { ...ws, plan: 'payg', credits: 0 } }, /credits/]]) {
    const a = assessConfidence({ ...base, ...over });
    assert.ok(a.blockers.some(b => re.test(b)), JSON.stringify(over) + ' -> ' + a.blockers);
    assert.equal(autoSendDecision(a, ws, 0).send, false);
  }
});
test('commercial wording blocks auto-send; WhatsApp outside 24h without template is penalised', () => {
  assert.ok(assessConfidence({ ...base, draft: { body: 'Get 20% off and a money-back guarantee', source: 'ai' } }).blockers.length);
  const wa = assessConfidence({ ...base, lead: { ...lead, contact: '+254711000111' }, channel: 'whatsapp', trigger: 'missed_call' });
  assert.ok(wa.score < 85); assert.equal(autoSendDecision(wa, ws, 0).send, false);
  const inWin = assessConfidence({ ...base, lead: { ...lead, contact: '+254711000111' }, channel: 'whatsapp', trigger: 'whatsapp_inbound' });
  assert.ok(inWin.score >= 85);
});
test('daily cap and master switch', () => {
  const a = assessConfidence(base);
  assert.equal(autoSendDecision(a, ws, 2).send, false);
  assert.equal(autoSendDecision(a, { ...ws, autosend_enabled: false }, 0).send, false);
});
test('drafts reference real context instead of a generic bump', () => {
  const cart = templateMessage({ ...lead, name: 'Sarah K', context: { cart: { items: ['Blue Kanga'], total: 80, url: 'https://s.co/c' } } }, 'Shop', 'whatsapp', { trigger: 'abandoned_checkout' });
  assert.match(cart, /Blue Kanga/); assert.match(cart, /https:\/\/s\.co\/c/);
  const call = templateMessage(lead, 'Acme', 'whatsapp', { trigger: 'missed_call', booking_url: 'https://cal.com/x' });
  assert.match(call, /missed your call/); assert.match(call, /cal\.com/);
  const deal = templateMessage(lead, 'Acme', 'email', { deal: { title: 'Fit-out', stage: 'Proposal sent' } });
  assert.match(deal, /Proposal sent/);
});
test('splitDraft handles real newlines (the old demo path split on a literal backslash-n)', () => {
  assert.deepEqual(splitDraft('Subject: Hello\n\nBody here', 'email'), { subject: 'Hello', body: 'Body here' });
  assert.deepEqual(splitDraft('Hi there', 'whatsapp'), { subject: null, body: 'Hi there' });
});
test('signature verification + secret encryption', () => {
  const raw = Buffer.from('{"a":1}');
  assert.equal(verifyMetaSignature(raw, 'sha256=' + crypto.createHmac('sha256', 's').update(raw).digest('hex'), 's'), true);
  assert.equal(verifyMetaSignature(raw, 'sha256=00', 's'), false); assert.equal(verifyMetaSignature(raw, '', 's'), false);
  assert.equal(verifyShopifyHmac(raw, crypto.createHmac('sha256', 's').update(raw).digest('base64'), 's'), true);
  assert.deepEqual(decryptJson(encryptJson({ t: 'secret' })), { t: 'secret' });
  assert.notEqual(encryptJson({ t: 1 }), encryptJson({ t: 1 }));
});
test('inbound email shapes normalise (generic, Postmark, Mailgun, Resend-wrapped)', () => {
  assert.equal(normalizeEmailPayload({ from: 'Pat <p@q.com>', text: 'x' }).from.email, 'p@q.com');
  assert.equal(normalizeEmailPayload({ FromFull: { Email: 'p@q.com', Name: 'Pat' }, TextBody: 'x' }).body, 'x');
  assert.equal(normalizeEmailPayload({ sender: 'p@q.com', 'body-plain': 'x' }).body, 'x');
  assert.equal(normalizeEmailPayload({ data: { from: 'p@q.com', text: 'x' } }).from.email, 'p@q.com');
  assert.equal(pickContact({ email: 'bad', phone: '+254711000111' }), '+254711000111');
});
