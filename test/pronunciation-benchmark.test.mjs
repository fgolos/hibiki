import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { benchmarkSpeechText, compileBenchmark, validateBenchmark } from '../experiments/pronunciation-benchmark/benchmark.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../experiments/pronunciation-benchmark/fixture.json', import.meta.url), 'utf8'));

test('pronunciation benchmark covers the approved reading and bilingual comparisons offline', () => {
  const value = fixture();
  assert.deepEqual(validateBenchmark(value), []);
  const byId = Object.fromEntries(benchmarkSpeechText(value).map(sample => [sample.id, sample.speechText]));
  assert.equal(byId['ja-context-a'], '間に合います。駅と学校の間です。');
  assert.equal(byId['ja-context-b'], 'まにあいます。えきとがっこうのあいだです。');
  assert.equal(byId['ja-context-c'], 'まに合います。駅と学校のあいだです。');
  assert.equal(byId['ja-particles-b'], 'わたしわえきえいき、みずおかいます。');
  assert.equal(byId['ja-popularity-c'], 'にんきがあります。ひとけがない場所です。');
  assert.equal(byId['ja-particles-c'], '私わ駅え行き、水お買います。');
  assert.equal(byId['ja-counter-date-c'], 'さんがつみっかに水おいっぽん届けます。');
  assert.equal(byId['bilingual-a-separate'], 'Магазин популярен.人気です。');
});

test('benchmark compiles deterministically into one bookmarked SDK request', () => {
  const first = compileBenchmark(fixture());
  const second = compileBenchmark(fixture());
  assert.equal(first.requestCount, 1);
  assert.equal(first.batchCount, 1);
  assert.equal(first.samples.length, 15);
  assert.equal(first.voiceElements, 20);
  assert.equal(first.spokenUtf16Units, 286);
  assert.equal(first.estimatedProviderAudioMs, 68640);
  assert.equal(first.ssmlBytes, 3183);
  assert.equal(first.ssml.match(/<bookmark\b/g)?.length, 30);
  assert.equal(first.ssml, second.ssml);
  assert.equal(first.ssmlSha256, '557add4116d1596e3590293df4324d64c743b37d92ad6f37cf4f8216632ace37');
  assert.equal(first.benchmarkFingerprint, 'b8e56dd0b8b12b6a15e7e0d020d8ff4e382baa728ec2db33d8571200cb430c54');
  assert.equal(first.ssmlBytes, Buffer.byteLength(first.ssml));
  assert.match(first.ssml, /<sub alias="ま">間<\/sub>/);
  assert.match(first.ssml, /<sub alias="あいだ">間<\/sub>/);
  assert.match(first.ssml, /<sub alias="にんき">人気<\/sub>/);
  assert.match(first.ssml, /<sub alias="ひとけ">人気<\/sub>/);
  assert.match(first.ssml, /<sub alias="わ">は<\/sub>/);
  assert.match(first.ssml, /Магазин популярен\.<\/voice><voice name="ja-JP-NanamiNeural">/);
  assert.match(first.ssml, /<voice name="ja-JP-NanamiNeural"><prosody rate="\+0%"><sub alias="にんき">人気<\/sub><\/prosody><\/voice>/);
  for (const match of first.ssml.matchAll(/<voice name="ja-JP-NanamiNeural">([\s\S]*?)<\/voice>/g))
    assert.doesNotMatch(match[1], /[\p{Script=Cyrillic}]/u);
  assert.ok(first.estimatedProviderAudioMs > 0);
});

test('live slice keeps all core contrasts and bilingual variants in one request under 45 seconds', () => {
  const value = fixture();
  const live = compileBenchmark(value, { sampleIds: value.liveSampleIds });
  assert.equal(live.requestCount, 1);
  assert.deepEqual(live.samples.map(sample => sample.id), value.liveSampleIds);
  assert.equal(live.samples.length, 9);
  assert.equal(live.voiceElements, 14);
  assert.equal(live.spokenUtf16Units, 186);
  assert.equal(live.estimatedProviderAudioMs, 44640);
  assert.equal(live.ssmlBytes, 2009);
  assert.equal(live.ssml.match(/<bookmark\b/g)?.length, 18);
  assert.equal(live.ssmlSha256, 'c69210839671250d1bbd0212d770403b00f93a7a2bc17c2a0a3de853b7283b58');
  assert.equal(live.benchmarkFingerprint, '0b92db4d01c52f8314348278ba90b938b55c96d44bf2a260d180ba4414a124ed');
  assert.ok(live.estimatedProviderAudioMs <= 45000);
  assert.ok(live.ssml.includes('<sub alias="ま">間</sub>'));
  assert.ok(live.ssml.includes('<sub alias="ひとけ">人気</sub>'));
  assert.ok(live.ssml.includes('<sub alias="わ">は</sub>'));
  assert.match(live.ssml, /Магазин популярен\.<\/voice><voice name="ja-JP-NanamiNeural">/);
});

test('span annotations reject overlapping, stale, invalid-kana and out-of-range ranges', () => {
  const valid = fixture();
  const sample = valid.samples.find(item => item.id === 'ja-context-c');
  for (const annotations of [
    [{ start: 0, end: 2, surface: '間に', kana: 'ま' }, { start: 1, end: 3, surface: 'に合', kana: 'に' }],
    [{ start: 0, end: 1, surface: '違', kana: 'ま' }],
    [{ start: 0, end: 1, surface: '間', kana: 'ma' }],
    [{ start: 0, end: 99, surface: '間', kana: 'ま' }]
  ]) {
    const value = fixture();
    value.samples.find(item => item.id === 'ja-context-c').readingAnnotations = annotations;
    assert.ok(validateBenchmark(value).some(error => error.includes('readingAnnotations')));
  }
  assert.deepEqual(validateBenchmark(valid), []);
});

test('benchmark rejects Cyrillic Japanese text and conflicting reading sources', () => {
  const cyrillic = fixture();
  cyrillic.samples.find(item => item.id === 'ja-context-a').text = 'маに合います。';
  assert.ok(validateBenchmark(cyrillic).some(error => error.includes('must not contain Cyrillic')));

  const conflict = fixture();
  const sample = conflict.samples.find(item => item.id === 'ja-context-c');
  sample.reading = 'まにあいます。';
  assert.ok(validateBenchmark(conflict).some(error => error.includes('cannot combine')));
});

test('benchmark escapes speech text and rejects Japanese text inside Russian voice segments', () => {
  const value = fixture();
  delete value.liveSampleIds;
  value.samples = [
    { id: 'safe-xml', arm: 'A', locale: 'ru-RU', text: 'Еда & <вода>.' }
  ];
  assert.deepEqual(validateBenchmark(value), []);
  assert.match(compileBenchmark(value).ssml, /Еда &amp; &lt;вода&gt;\./);

  value.samples[0].text = 'Русский 人気.';
  assert.ok(validateBenchmark(value).some(error => error.includes('Russian speech must not contain Japanese text')));
});
