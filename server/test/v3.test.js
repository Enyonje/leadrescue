import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, PRESET_COLUMNS } from '../src/presets.js';
import { PLAN_PRICES } from '../src/logic.js';
import { composeDigest } from '../src/digest.js';

test('plan prices match the published pricing', () => {
  assert.deepEqual([PLAN_PRICES.starter, PLAN_PRICES.growth, PLAN_PRICES.business, PLAN_PRICES.agency], [9, 19, 49, 99]);
});
test('presets never enable auto-send and cover every applied column', () => {
  for (const p of Object.values(PRESETS)) {
    assert.equal('autosend_enabled' in p.settings, false);
    for (const c of PRESET_COLUMNS) assert.notEqual(p.settings[c], undefined, c);
  }
});
test('digest text reports counts and escapes html', () => {
  const m = composeDigest({ name: 'A<b>', currency: 'USD' }, { sent: 6, replies: 1, booked: 2, won: 1, won_value: 1250, pending: 3 });
  assert.match(m.text, /sent 6 messages/); assert.match(m.subject, /\$1,250/); assert.ok(!m.html.includes('<b>'));
});
