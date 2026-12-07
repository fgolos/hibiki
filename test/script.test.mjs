import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateScript } from '../src/script.mjs';
const fixture = () => JSON.parse(readFileSync(new URL('../examples/lesson-26.json', import.meta.url), 'utf8'));
test('valid multilingual lesson', () => assert.deepEqual(validateScript(fixture()), []));
test('invalid shape and empty script', () => {
  assert.ok(validateScript(null).length);
  assert.ok(validateScript({...fixture(), utterances: []}).length);
});
test('duplicate IDs, unsupported locale and malformed timing rejected', () => {
  const s = fixture();
  s.utterances[1].id = s.utterances[0].id;
  s.utterances[1].locale = 'invalid';
  s.utterances[1].pauseAfterMs = -100;
  assert.equal(validateScript(s).length, 4);
});
test('unbounded input rejected', () => {
  const s = fixture();
  s.utterances[0].text = 'a'.repeat(30001);
  s.utterances[0].rate = Infinity;
  assert.ok(validateScript(s).length >= 3);
});
