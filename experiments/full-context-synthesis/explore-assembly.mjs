import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { assemble, CUE, fixture, pcm, plan, validateMarkers } from './experiment.mjs';

const PLAN_HASH = 'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77';
const hash = data => createHash('sha256').update(data).digest('hex');
const seconds = frame => (frame / 24000).toFixed(3);

function activity(data, start, end) {
  let peak = 0, squares = 0;
  for (let i = start; i < end; i++) {
    const sample = data.readInt16LE(i * 2);
    peak = Math.max(peak, Math.abs(sample));
    squares += sample * sample;
  }
  return {peak, rms:Math.sqrt(squares / (end - start))};
}

export function explore(raw, marks) {
  const markers = validateMarkers(marks, raw.length / 2);
  const ends = markers.filter((_, i) => i % 2).map(m => m.frame);
  const result = assemble(raw, ends);
  const assembled = pcm(result.audio);
  let originalCursor = 0, outputCursor = 0;
  for (const insertion of result.insertions) {
    const length = insertion.at - outputCursor;
    if (!assembled.subarray(outputCursor * 2, insertion.at * 2).equals(raw.subarray(originalCursor * 2, (originalCursor + length) * 2)))
      throw Error('Original PCM was not preserved');
    originalCursor += length;
    outputCursor = insertion.at + insertion.cueFrames + insertion.pauseFrames;
    if (!assembled.subarray((insertion.at + insertion.cueFrames) * 2, outputCursor * 2).every(byte => byte === 0))
      throw Error('Inserted pause is not silence');
  }
  if (!assembled.subarray(outputCursor * 2).equals(raw.subarray(originalCursor * 2)))
    throw Error('Original PCM tail was not preserved');

  const lines = [
    '# Exploratory SDK bookmark assembly',
    '',
    '**Acoustically unvalidated.** Bookmark offsets are provider estimates, not verified speech boundaries. Listen for interruptions, extra padding and cue placement.',
    '',
    `Input PCM SHA-256: \`${hash(raw)}\`  `,
    `Output PCM SHA-256: \`${hash(assembled)}\`  `,
    `Sample rate: 24,000 Hz; raw duration: ${seconds(raw.length / 2)} s; assembled duration: ${seconds(assembled.length / 2)} s.`,
    'Original PCM was verified byte-for-byte after removing inserted sections. Times below are seconds in the assembled audio.',
    '',
    '| Utterance | Bookmark start | Bookmark end / insertion | Cue | Inserted pause |',
    '|---|---:|---:|---|---|'
  ];
  let shift = 0;
  for (let i = 0; i < fixture.utterances.length; i++) {
    const u = fixture.utterances[i], start = markers[i * 2].frame + shift;
    const end = markers[i * 2 + 1].frame + shift;
    const cueFrames = u.responseCueBeforePause ? CUE.frames : 0;
    const pauseFrames = (u.pauseAfterMs ?? 0) * 24;
    const cue = cueFrames ? `${seconds(end)}–${seconds(end + cueFrames)}` : '—';
    const pause = pauseFrames ? `${seconds(end + cueFrames)}–${seconds(end + cueFrames + pauseFrames)}` : '—';
    lines.push(`| ${u.id} | ${seconds(start)} | ${seconds(end)} | ${cue} | ${pause} |`);
    shift += cueFrames + pauseFrames;
  }
  lines.push('', '## Waveform activity around insertion bookmarks', '',
    'Peak and RMS are measured in the original audio in the 20 ms immediately before and after each insertion, as a percentage of 16-bit full scale. Flagged when either peak is at least 1%; this conservative heuristic is uncalibrated and cannot identify speech or prove safety.', '',
    '| Utterance | Raw bookmark (s) | Before peak / RMS | After peak / RMS | Potential interruption |',
    '|---|---:|---:|---:|---|');
  for (const insertion of result.insertions) {
    const i = fixture.utterances.findIndex(u => u.id === insertion.id), end = ends[i];
    if (end < 480 || end + 480 > raw.length / 2) throw Error('Insufficient audio around insertion for analysis');
    const before = activity(raw, end - 480, end), after = activity(raw, end, end + 480);
    const percent = n => `${(n * 100 / 32768).toFixed(2)}%`;
    const flag = Math.max(before.peak, after.peak) >= 328 ? 'FLAG: activity near splice' : 'No activity flag; not proof of safety';
    lines.push(`| ${insertion.id} | ${seconds(end)} | ${percent(before.peak)} / ${percent(before.rms)} | ${percent(after.peak)} / ${percent(after.rms)} | ${flag} |`);
  }
  lines.push('', 'The cue is 56 ms. Pauses total 8.4 s, inserted without removing provider padding. Follow up by listening; no acoustic boundary accuracy is claimed.', '');
  return {audio:result.audio, timeline:lines.join('\n')};
}

async function main(directory) {
  const base = resolve(directory), privateDir = join(base, 'private');
  const mapping = JSON.parse(await readFile(join(privateDir, 'mapping.json'), 'utf8'));
  const measurements = JSON.parse(await readFile(join(privateDir, 'measurements.json'), 'utf8'));
  const marks = JSON.parse(await readFile(join(privateDir, 'C-markers-unverified.json'), 'utf8'));
  if (mapping.planHash !== PLAN_HASH || measurements.report.planHash !== PLAN_HASH ||
      hash(JSON.stringify(plan())) !== PLAN_HASH || !/^sample-[123]$/.test(mapping.names.C))
    throw Error('Experiment identity or plan does not match');
  const raw = pcm(await readFile(join(base, 'listening', `${mapping.names.C}-raw.wav`)));
  if (raw.length / 2 !== measurements.report.arms.C.frames ||
      JSON.stringify(validateMarkers(marks, raw.length / 2)) !== JSON.stringify(measurements.data.C.markers))
    throw Error('SDK sample and saved bookmark measurements do not match');
  const result = explore(raw, marks), output = join(base, 'sdk-exploratory');
  await mkdir(output, {mode:0o700});
  await writeFile(join(output, 'sdk-exploratory.wav'), result.audio, {flag:'wx', mode:0o600});
  await writeFile(join(output, 'timeline.md'), result.timeline, {flag:'wx', mode:0o600});
  console.log('Exploratory audio and timeline saved; acoustic validation is pending.');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 3) {
    console.error('Usage: node explore-assembly.mjs <existing-experiment-directory>');
    process.exitCode = 1;
  } else main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
