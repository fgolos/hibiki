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
test('response cue supports explicit, including zero, and adaptive pauses',()=>{
  const s=fixture();
  s.utterances[1].pauseAfterMs=4000;
  s.utterances[1].responseCueBeforePause=true;
  assert.deepEqual(validateScript(s),[]);
  s.utterances[1].pauseAfterMs=0;
  assert.deepEqual(validateScript(s),[]);
  delete s.utterances[1].pauseAfterMs;
  assert.ok(validateScript(s).some(e=>e.includes('requires an authored or adaptive pause')));
  s.utterances[1].responseCueBeforePause='yes';
  assert.ok(validateScript(s).some(e=>e.includes('must be boolean')));
  const adaptive=fixture();
  adaptive.learnerProficiency='intermediate';
  adaptive.utterances[0].adaptiveDifficulty='easy';
  adaptive.utterances[0].expectedAnswerId=adaptive.utterances[1].id;
  adaptive.utterances[0].responseCueBeforePause=true;
  assert.deepEqual(validateScript(adaptive),[]);
});
test('unbounded input rejected', () => {
  const s = fixture();
  s.utterances[0].text = 'a'.repeat(30001);
  s.utterances[0].rate = Infinity;
  assert.ok(validateScript(s).length >= 3);
});
test('answer links require a different utterance in the same revision',()=>{
  const s=fixture();
  s.utterances[0].expectedAnswerId=s.utterances[1].id;
  assert.deepEqual(validateScript(s),[]);
  s.utterances[0].expectedAnswerId='missing';
  assert.ok(validateScript(s).some(e=>e.includes('expectedAnswerId must reference')));
  s.utterances[0].expectedAnswerId=s.utterances[0].id;
  assert.ok(validateScript(s).some(e=>e.includes('expectedAnswerId must reference')));
});
