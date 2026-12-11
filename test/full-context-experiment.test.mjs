import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, payloads, assemble, wav } from '../experiments/full-context-synthesis/experiment.mjs';
import { fragmentSSML, planFragments } from '../src/azure-tts.mjs';
import { combineWav } from '../src/wav.mjs';

test('experiment baseline matches the current fixture and fragmented renderer', () => {
  const original = JSON.parse(readFileSync(new URL('../examples/ndesu-preview-excerpt.json', import.meta.url), 'utf8'));
  original.utterances.find(u => u.id === 'task').responseCueBeforePause = true;
  assert.deepEqual(fixture.utterances, original.utterances);
  assert.deepEqual(payloads().A, planFragments(original).map(fragmentSSML));
});

test('experiment baseline cue and pauses match the current PCM assembler', () => {
  const clips = fixture.utterances.map((u, i) => ({
    bytes:wav(Buffer.alloc((i + 1) * 200, i + 1)),
    pauseAfterMs:u.pauseAfterMs ?? 0,
    responseCueBeforePause:u.responseCueBeforePause ?? false
  }));
  const combined = combineWav(clips);
  const raw = Buffer.concat(clips.map(c => c.bytes.subarray(44)));
  let end = 0;
  const ends = clips.map(c => {end += (c.bytes.length - 44) / 2; return end;});
  assert.deepEqual(assemble(raw, ends).audio, combined.bytes);
});
