import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  benchmarkSpeechText,
  compileBenchmark,
  createSdkRequest,
  validateBenchmark
} from '../experiments/pronunciation-benchmark/benchmark.mjs';
import { SDK_LIMITS } from '../src/azure-sdk-tts.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../experiments/pronunciation-benchmark/fixture.json', import.meta.url), 'utf8'));

function segmentText(sample, locale) {
  return sample.segments
    .filter(segment => segment.locale === locale)
    .map(segment => segment.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

test('pronunciation benchmark covers the contextual readings offline', () => {
  const value = fixture();
  assert.deepEqual(validateBenchmark(value), []);
  const fixtureById = Object.fromEntries(value.samples.map(sample => [sample.id, sample]));
  const byId = Object.fromEntries(benchmarkSpeechText(value).map(sample => [sample.id, sample.speechText]));
  assert.equal(byId['ja-context-a'], '間に合います。駅と学校の間です。');
  assert.equal(byId['ja-context-b'], 'まにあいます。えきとがっこうのあいだです。');
  assert.equal(byId['ja-context-c'], 'まに合います。駅と学校のあいだです。');
  assert.equal(byId['ja-particles-b'], 'わたしわえきえいき、みずおかいます。');
  assert.equal(byId['ja-popularity-c'], 'にんきがあります。ひとけがない場所です。');
  assert.equal(byId['ja-particles-c'], '私わ駅え行き、水お買います。');
  assert.equal(byId['ja-counter-date-c'], 'さんがつみっかに水おいっぽん届けます。');
  assert.deepEqual(fixtureById['ja-context-a'].expectedReadings, ['まにあいます', 'あいだ']);
  assert.deepEqual(fixtureById['ja-popularity-a'].expectedReadings, ['にんき', 'ひとけ']);
  assert.deepEqual(fixtureById['ja-particles-a'].expectedReadings, ['わ', 'え', 'お', 'いき', 'かいます']);
  assert.deepEqual(fixtureById['ja-counter-date-a'].expectedReadings, ['さんがつみっか', 'お', 'いっぽん', 'とどけます']);
});

test('bilingual vocabulary and particle variants preserve matched narration and term text', () => {
  const value = fixture();
  const byId = Object.fromEntries(value.samples.map(sample => [sample.id, sample]));
  const vocabularySeparate = byId['bilingual-a-separate'];
  const vocabularyInline = byId['bilingual-b-vocabulary'];
  const particleSeparate = byId['bilingual-a-particle-separate'];
  const particleInline = byId['bilingual-c-particle'];

  assert.equal(segmentText(vocabularySeparate, 'ru-RU'), segmentText(vocabularyInline, 'ru-RU'));
  assert.equal(segmentText(vocabularySeparate, 'ja-JP'), segmentText(vocabularyInline, 'ja-JP'));
  assert.equal(vocabularySeparate.comparisonId, vocabularyInline.comparisonId);
  assert.equal(vocabularySeparate.arm, 'A');
  assert.equal(vocabularyInline.arm, 'B');
  assert.equal(vocabularyInline.segments[1].ttsAnnotations[0].ttsAlias, 'にんき');

  assert.equal(segmentText(particleSeparate, 'ru-RU'), segmentText(particleInline, 'ru-RU'));
  assert.equal(segmentText(particleSeparate, 'ja-JP'), segmentText(particleInline, 'ja-JP'));
  assert.equal(particleSeparate.comparisonId, particleInline.comparisonId);
  assert.equal(particleSeparate.arm, 'A');
  assert.equal(particleInline.arm, 'C');
  assert.deepEqual(particleInline.writtenParticles, ['は']);
  assert.deepEqual(particleInline.expectedReadings, ['わ']);
  assert.equal(particleInline.segments[1].ttsAnnotations[0].ttsAlias, 'わ');

  const speechById = Object.fromEntries(benchmarkSpeechText(value).map(sample => [sample.id, sample.speechText]));
  assert.equal(speechById[vocabularySeparate.id], 'Слово означает «популярность».人気');
  assert.equal(speechById[vocabularyInline.id], 'Слово にんき означает «популярность».');
  assert.equal(speechById[particleSeparate.id], 'Частица обозначает тему.は');
  assert.equal(speechById[particleInline.id], 'Частица わ обозначает тему.');
});

test('expectedReadings are metadata and do not alter generated speech or its plan fingerprint', () => {
  const value = fixture();
  const original = compileBenchmark(value);
  value.samples.find(sample => sample.id === 'ja-context-c').expectedReadings = ['まったくちがう'];
  assert.deepEqual(validateBenchmark(value), []);
  const changedMetadata = compileBenchmark(value);
  assert.equal(changedMetadata.ssml, original.ssml);
  assert.equal(changedMetadata.benchmarkFingerprint, original.benchmarkFingerprint);
});

test('full live fixture compiles deterministically into one SDK-budgeted request with sample bookmarks', () => {
  const value = fixture();
  assert.deepEqual(value.liveSampleIds, value.samples.map(sample => sample.id));
  const full = compileBenchmark(value);
  const live = compileBenchmark(value, { sampleIds: value.liveSampleIds });
  const request = createSdkRequest(value, { sampleIds: value.liveSampleIds });
  const speechById = Object.fromEntries(benchmarkSpeechText(value).map(sample => [sample.id, sample.speechText]));

  assert.equal(live.requestCount, 1);
  assert.equal(live.batchCount, 1);
  assert.equal(live.samples.length, 16);
  assert.equal(live.voiceElements, 22);
  assert.equal(live.ssml, full.ssml);
  assert.ok(live.ssmlBytes <= SDK_LIMITS.maxSsmlBytes);
  assert.ok(live.voiceElements <= SDK_LIMITS.maxVoiceElements);
  assert.ok(live.estimatedProviderAudioMs <= SDK_LIMITS.maxEstimatedAudioMs);
  assert.equal(createHash('sha256').update(live.ssml).digest('hex'), live.ssmlSha256);
  assert.equal(live.ssmlSha256, '1c2143fcdc73b562998e088a9ee1b4162d2c5d681f1a0c2626fe7fbb5719817a');
  assert.equal(live.benchmarkFingerprint, '55ac59544d68c4f15d79de8ca397641b69328e4f084f9325dc004e0c12634b26');
  assert.equal(live.ssml.match(/<bookmark\b/g)?.length, 32);
  assert.equal(request.index, 0);
  assert.deepEqual(request.utterances.map(utterance => utterance.id), value.liveSampleIds);
  assert.deepEqual(request.utterances.map(utterance => utterance.text), value.liveSampleIds.map(id => speechById[id]));
  assert.deepEqual(request.expectedBookmarks, live.samples.flatMap(sample => sample.expectedBookmarks));
  assert.deepEqual(request.bookmarkMap.map(marker => [marker.sampleId, marker.edge]), live.samples.flatMap(sample => [
    [sample.id, 'start'],
    [sample.id, 'end']
  ]));
  assert.equal(request.expectedBookmarks.length, 32);
  assert.equal(request.utterances.every(utterance => utterance.pauseAfterMs === 0 && !utterance.responseCueBeforePause), true);
  assert.equal(live.ssml, compileBenchmark(value).ssml);
});

test('benchmark keeps exact UTF-16 spans and rejects overlapping, stale, invalid and surrogate-splitting ranges', () => {
  const initial = fixture();
  assert.deepEqual(validateBenchmark(initial), []);
  const invalidAnnotations = [
    [{ start: 0, end: 2, surface: '間に', ttsAlias: 'ま' }, { start: 1, end: 3, surface: 'に合', ttsAlias: 'に' }],
    [{ start: 0, end: 1, surface: '違', ttsAlias: 'ま' }],
    [{ start: 0, end: 1, surface: '間', ttsAlias: 'ま&' }],
    [{ start: 0, end: 99, surface: '間', ttsAlias: 'ま' }]
  ];
  for (const ttsAnnotations of invalidAnnotations) {
    const value = fixture();
    value.samples.find(sample => sample.id === 'ja-context-c').ttsAnnotations = ttsAnnotations;
    assert.ok(validateBenchmark(value).some(error => error.includes('ttsAnnotations')));
  }

  const splitSurrogate = {
    version: 1,
    title: 'UTF-16 offset validation',
    samples: [{
      id: 'surrogate-boundary',
      arm: 'C',
      locale: 'ja-JP',
      text: '😀間',
      ttsAnnotations: [{ start: 1, end: 2, surface: '間', ttsAlias: 'ま' }]
    }]
  };
  assert.ok(validateBenchmark(splitSurrogate).some(error => error.includes('splits a Unicode surrogate pair')));
  splitSurrogate.samples[0].ttsAnnotations[0] = { start: 2, end: 3, surface: '間', ttsAlias: 'ま' };
  assert.deepEqual(validateBenchmark(splitSurrogate), []);
});

test('benchmark escapes speech text, TTS markup surfaces, and rejects unsafe aliases', () => {
  const value = fixture();
  delete value.liveSampleIds;
  value.samples = [
    { id: 'safe-xml', arm: 'C', locale: 'ja-JP', text: '間&', ttsAnnotations: [
      { start: 0, end: 2, surface: '間&', ttsAlias: 'ま' }
    ] }
  ];
  assert.deepEqual(validateBenchmark(value), []);
  assert.match(compileBenchmark(value).ssml, /<sub alias="ま">間&amp;<\/sub>/);

  value.samples[0].ttsAnnotations[0].ttsAlias = 'ま" onload="bad';
  assert.ok(validateBenchmark(value).some(error => error.includes('ttsAlias')));

  value.samples = [{ id: 'safe-text', arm: 'A', locale: 'ru-RU', text: 'Еда & <вода>.' }];
  assert.deepEqual(validateBenchmark(value), []);
  assert.match(compileBenchmark(value).ssml, /Еда &amp; &lt;вода&gt;\./);
  value.samples[0].text = 'Русский 人気.';
  assert.ok(validateBenchmark(value).some(error => error.includes('Russian speech must not contain Japanese text')));
});

test('benchmark rejects Cyrillic Japanese text and conflicting reading sources', () => {
  const cyrillic = fixture();
  cyrillic.samples.find(sample => sample.id === 'ja-context-a').text = 'маに合います。';
  assert.ok(validateBenchmark(cyrillic).some(error => error.includes('must not contain Cyrillic')));

  const conflict = fixture();
  const sample = conflict.samples.find(item => item.id === 'ja-context-c');
  sample.reading = 'まにあいます。';
  assert.ok(validateBenchmark(conflict).some(error => error.includes('cannot combine')));
});
