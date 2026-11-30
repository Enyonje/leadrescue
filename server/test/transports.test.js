import test from 'node:test';
import assert from 'node:assert/strict';
import { sendMail, sendWhatsApp } from '../src/mail.js';

test('Resend email transport posts and returns provider message ID', async () => {
  const oldFetch = globalThis.fetch;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.MAIL_FROM = 'LeadRescue <test@example.com>';
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    return { ok: true, json: async () => ({ id: 'email_test_123' }) };
  };
  try { assert.deepEqual(await sendMail('lead@example.com', 'Hello', '<p>Hello</p>', 'Hello'), { id: 'email_test_123', provider: 'resend' }); }
  finally { globalThis.fetch = oldFetch; }
});

test('WhatsApp transport sends approved template when configured', async () => {
  const oldFetch = globalThis.fetch;
  process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '123456';
  process.env.WHATSAPP_GRAPH_VERSION = 'v27.0';
  process.env.WHATSAPP_TEMPLATE_NAME = 'lead_followup';
  process.env.WHATSAPP_TEMPLATE_LANGUAGE = 'en';
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://graph.facebook.com/v27.0/123456/messages');
    const body = JSON.parse(options.body);
    assert.equal(body.type, 'template');
    assert.equal(body.to, '254700000000');
    assert.equal(body.template.name, 'lead_followup');
    return { ok: true, json: async () => ({ messages: [{ id: 'wamid_test_123' }] }) };
  };
  try { assert.deepEqual(await sendWhatsApp('+254 700 000 000', 'Checking in'), { id: 'wamid_test_123', provider: 'whatsapp-cloud-api' }); }
  finally { globalThis.fetch = oldFetch; }
});

test('WhatsApp rejects invalid phone numbers before network call', async () => {
  await assert.rejects(() => sendWhatsApp('123', 'Hello'), /valid international phone number/);
});
