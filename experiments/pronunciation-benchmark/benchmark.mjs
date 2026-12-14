// This benchmark contract is offline-only; it does not extend the persisted script schema.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { escapeXml, SPEECH_PROFILE, speechUtterance } from '../../src/azure-tts.mjs';
import { SDK_LIMITS } from '../../src/azure-sdk-tts.mjs';

const ROOT = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">';
const JAPANESE_KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー・ゝゞ]+$/u;
const JAPANESE_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const bookmark = (index, edge) => `b_${index}_${edge}`;

function isSplitSurrogate(text, offset) {
  if (offset <= 0 || offset >= text.length) return false;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF;
}

function validateAnnotations(text, annotations, path, errors) {
  if (annotations === undefined) return;
  if (!Array.isArray(annotations)) {
    errors.push(`${path}.ttsAnnotations must be an array`);
    return;
  }
  let previousEnd = 0;
  for (const [index, annotation] of annotations.entries()) {
    const itemPath = `${path}.ttsAnnotations[${index}]`;
    if (!object(annotation)) {
      errors.push(`${itemPath} must be an object`);
      continue;
    }
    const { start, end, surface, ttsAlias } = annotation;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) {
      errors.push(`${itemPath} range must be a nonempty in-bounds UTF-16 interval`);
      continue;
    }
    if (isSplitSurrogate(text, start) || isSplitSurrogate(text, end)) errors.push(`${itemPath} range splits a Unicode surrogate pair`);
    if (start < previousEnd) errors.push(`${itemPath} overlaps or precedes the previous annotation`);
    previousEnd = end;
    if (typeof surface !== 'string' || !surface || !JAPANESE_TEXT.test(surface) || text.slice(start, end) !== surface)
      errors.push(`${itemPath}.surface does not match the anchored text span`);
    if (typeof ttsAlias !== 'string' || ttsAlias !== ttsAlias.trim() || !JAPANESE_KANA.test(ttsAlias))
      errors.push(`${itemPath}.ttsAlias must contain Japanese kana only`);
  }
}

function validateSegment(segment, path, errors) {
  if (!object(segment)) {
    errors.push(`${path} must be an object`);
    return;
  }
  if (!['ru-RU', 'ja-JP'].includes(segment.locale)) errors.push(`${path}.locale is unsupported`);
  if (typeof segment.text !== 'string' || !segment.text.trim()) {
    errors.push(`${path}.text is required`);
    return;
  }
  if (segment.locale === 'ru-RU' && (JAPANESE_TEXT.test(segment.text) || segment.reading !== undefined || segment.ttsAnnotations !== undefined))
    errors.push(`${path} Russian speech must not contain Japanese text or reading overrides`);
  if (segment.locale === 'ja-JP' && CYRILLIC.test(segment.text))
    errors.push(`${path} Japanese speech must not contain Cyrillic text`);
  if (segment.reading !== undefined && (segment.locale !== 'ja-JP' || typeof segment.reading !== 'string' || !segment.reading.trim() || CYRILLIC.test(segment.reading)))
    errors.push(`${path}.reading must be a nonempty Japanese reading`);
  if (segment.reading !== undefined && segment.ttsAnnotations !== undefined)
    errors.push(`${path} cannot combine a whole-utterance reading override with TTS annotations`);
  if (segment.rate !== undefined && (!Number.isFinite(segment.rate) || segment.rate < 0.5 || segment.rate > 1.5))
    errors.push(`${path}.rate is outside 0.5–1.5`);
  validateAnnotations(segment.text, segment.ttsAnnotations, path, errors);
}

export function validateBenchmark(fixture) {
  const errors = [];
  if (!object(fixture)) return ['benchmark must be an object'];
  if (fixture.version !== 1) errors.push('version must be 1');
  if (typeof fixture.title !== 'string' || !fixture.title.trim()) errors.push('title is required');
  if (!Array.isArray(fixture.samples) || fixture.samples.length < 1 || fixture.samples.length > 50)
    return [...errors, 'samples must contain 1–50 entries'];
  const ids = new Set();
  for (const [index, sample] of fixture.samples.entries()) {
    const path = `samples[${index}]`;
    if (!object(sample)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    if (typeof sample.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(sample.id) || ids.has(sample.id))
      errors.push(`${path}.id is invalid or duplicate`);
    ids.add(sample.id);
    if (!['A', 'B', 'C'].includes(sample.arm)) errors.push(`${path}.arm must be A, B or C`);
    if (sample.expectedReadings !== undefined &&
      (!Array.isArray(sample.expectedReadings) || sample.expectedReadings.some(reading => typeof reading !== 'string' || !JAPANESE_KANA.test(reading))))
      errors.push(`${path}.expectedReadings must contain Japanese kana strings`);
    if (sample.segments !== undefined) {
      if (!Array.isArray(sample.segments) || sample.segments.length < 2 || sample.locale !== undefined || sample.text !== undefined)
        errors.push(`${path}.segments must contain at least two language segments and replace sample text/locale`);
      else sample.segments.forEach((segment, segmentIndex) => validateSegment(segment, `${path}.segments[${segmentIndex}]`, errors));
    } else validateSegment(sample, path, errors);
  }
  if (fixture.liveSampleIds !== undefined) {
    if (!Array.isArray(fixture.liveSampleIds) || fixture.liveSampleIds.length < 1 ||
      new Set(fixture.liveSampleIds).size !== fixture.liveSampleIds.length ||
      fixture.liveSampleIds.some(id => !ids.has(id)))
      errors.push('liveSampleIds must contain unique sample IDs from this benchmark');
  }
  return errors;
}

function expandAnnotations(text, annotations = []) {
  let cursor = 0;
  let output = '';
  for (const annotation of annotations) {
    output += text.slice(cursor, annotation.start) + annotation.ttsAlias;
    cursor = annotation.end;
  }
  return output + text.slice(cursor);
}

function annotationMarkup(text, annotations = []) {
  let cursor = 0;
  let output = '';
  for (const annotation of annotations) {
    output += escapeXml(text.slice(cursor, annotation.start));
    output += `<sub alias="${escapeXml(annotation.ttsAlias)}">${escapeXml(annotation.surface)}</sub>`;
    cursor = annotation.end;
  }
  return output + escapeXml(text.slice(cursor));
}

function speechMarkup(segment, segmentIndex, segmentCount, sampleIndex) {
  const utterance = speechUtterance(segment, SPEECH_PROFILE);
  const isFirst = segmentIndex === 0;
  const isLast = segmentIndex === segmentCount - 1;
  const prefix = isFirst ? `<bookmark mark="${bookmark(sampleIndex, 's')}"/>` : '';
  const suffix = isLast ? `<bookmark mark="${bookmark(sampleIndex, 'e')}"/>` : '';
  const content = segment.ttsAnnotations
    ? annotationMarkup(segment.text, segment.ttsAnnotations)
    : escapeXml(utterance.text);
  const body = segment.locale === 'ja-JP'
    ? `<prosody rate="${Math.round((utterance.rate - 1) * 100) >= 0 ? '+' : ''}${Math.round((utterance.rate - 1) * 100)}%">${content}</prosody>`
    : content;
  const voice = utterance.voice;
  return `<voice name="${voice}">${prefix}${body}${suffix}</voice>`;
}

function normalizedSegments(sample) {
  return sample.segments ?? [sample];
}

function sampleSpeechText(sample) {
  return normalizedSegments(sample).map(segment => {
    if (segment.ttsAnnotations) return expandAnnotations(segment.text, segment.ttsAnnotations);
    return speechUtterance(segment, SPEECH_PROFILE).text;
  }).join('');
}

export function compileBenchmark(fixture, { sampleIds } = {}) {
  const errors = validateBenchmark(fixture);
  if (errors.length) throw Error(`Invalid benchmark: ${errors.join('; ')}`);
  const selectedIds = sampleIds ?? fixture.samples.map(sample => sample.id);
  if (!Array.isArray(selectedIds) || !selectedIds.length ||
    new Set(selectedIds).size !== selectedIds.length ||
    selectedIds.some(id => !fixture.samples.some(sample => sample.id === id)))
    throw Error('Invalid benchmark sample selection');
  const sampleById = new Map(fixture.samples.map(sample => [sample.id, sample]));
  const samples = selectedIds.map(id => sampleById.get(id));

  const chunks = [];
  let voiceElements = 0;
  let spokenUtf16Units = 0;
  let estimatedProviderAudioMs = 0;
  for (const [sampleIndex, sample] of samples.entries()) {
    const segments = normalizedSegments(sample);
    voiceElements += segments.length;
    for (const segment of segments) {
      const utterance = speechUtterance(segment, SPEECH_PROFILE);
      const spokenText = segment.ttsAnnotations
        ? expandAnnotations(segment.text, segment.ttsAnnotations)
        : utterance.text;
      spokenUtf16Units += spokenText.length;
      estimatedProviderAudioMs += Math.ceil([...spokenText].length * SDK_LIMITS.estimatedMsPerCodePoint / utterance.rate);
    }
    chunks.push(...segments.map((segment, segmentIndex) =>
      speechMarkup(segment, segmentIndex, segments.length, sampleIndex)));
  }
  const ssml = ROOT + chunks.join('') + '</speak>';
  const ssmlBytes = Buffer.byteLength(ssml);
  if (voiceElements > SDK_LIMITS.maxVoiceElements || ssmlBytes > SDK_LIMITS.maxSsmlBytes ||
    estimatedProviderAudioMs > SDK_LIMITS.maxEstimatedAudioMs)
    throw Error('Benchmark exceeds the conservative single-request Speech SDK limits');
  const plan = {
    profile: SPEECH_PROFILE,
    requestCount: 1,
    batchCount: 1,
    samples: samples.map((sample, index) => ({
      id: sample.id,
      arm: sample.arm,
      expectedBookmarks: [bookmark(index, 's'), bookmark(index, 'e')]
    })),
    voiceElements,
    spokenUtf16Units,
    estimatedProviderAudioMs,
    estimatedDurationSeconds: estimatedProviderAudioMs / 1000,
    ssmlBytes,
    ssmlSha256: digest(ssml)
  };
  return { ...plan, benchmarkFingerprint: digest(JSON.stringify(plan)), ssml };
}

export function benchmarkSpeechText(fixture) {
  const errors = validateBenchmark(fixture);
  if (errors.length) throw Error(`Invalid benchmark: ${errors.join('; ')}`);
  return fixture.samples.map(sample => ({
    id: sample.id,
    speechText: sampleSpeechText(sample)
  }));
}

export function createSdkRequest(fixture, { sampleIds } = {}) {
  const plan = compileBenchmark(fixture, { sampleIds });
  const spokenTexts = new Map(benchmarkSpeechText(fixture).map(sample => [sample.id, sample.speechText]));
  const bookmarkMap = plan.samples.flatMap((sample, planIndex) => [
    { id: bookmark(planIndex, 's'), sampleId: sample.id, edge: 'start' },
    { id: bookmark(planIndex, 'e'), sampleId: sample.id, edge: 'end' }
  ]);
  return {
    ...plan,
    index: 0,
    expectedBookmarks: bookmarkMap.map(marker => marker.id),
    bookmarkMap,
    utterances: plan.samples.map((sample, planIndex) => ({
      id: sample.id,
      planIndex,
      text: spokenTexts.get(sample.id),
      pauseAfterMs: 0,
      responseCueBeforePause: false
    }))
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('./fixture.json', import.meta.url)), 'utf8'));
  const live = process.argv.includes('--live');
  if (live && !fixture.liveSampleIds) throw Error('The benchmark fixture has no live sample selection');
  console.log(JSON.stringify(compileBenchmark(fixture, live ? { sampleIds: fixture.liveSampleIds } : undefined), null, 2));
}
