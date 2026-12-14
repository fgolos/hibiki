import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benchmarkRequest, authorizationPrompt, authorizeOneShot, executeAuthorizedBenchmark } from '../experiments/pronunciation-benchmark/run-live.mjs';
import { readWav } from '../src/wav.mjs';

const DEV_RESOURCE_ID = '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts';
const env = () => ({
  AZURE_SPEECH_KEY: 'mock-only-key',
  AZURE_SPEECH_REGION: 'westeurope',
  AZURE_SPEECH_RESOURCE_ID: DEV_RESOURCE_ID
});
const fixedNow = Date.parse('2026-12-14T12:00:00.000Z');

function providerWav(frames = 240000) {
  const data = Buffer.alloc(frames * 2);
  for (let frame = 0; frame < frames; frame++)
    data.writeInt16LE(frame % 2 ? 1200 : -1200, frame * 2);
  const wav = Buffer.alloc(44 + data.length);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24);
  wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(data.length, 40);
  data.copy(wav, 44);
  return wav;
}

function fakeSdk(request, { omitLastBookmark = false } = {}) {
  const state = { submissions: [], config: null, closes: 0 };
  const audio = providerWav();
  class Synthesizer {
    constructor() {
      this.internalData = {
        sendSsmlMessage: async (_connection, ssml) => state.submissions.push(ssml)
      };
    }

    speakSsmlAsync(ssml, success, failure) {
      void this.internalData.sendSsmlMessage(null, ssml).then(() => {
        this.synthesizing?.(this, { result: { audioData: audio } });
        const bookmarks = omitLastBookmark
          ? request.expectedBookmarks.slice(0, -1)
          : request.expectedBookmarks;
        bookmarks.forEach((id, index) => {
          const sampleIndex = Math.floor(index / 2);
          const frame = 100 + sampleIndex * 12000 + (index % 2 ? 10000 : 0);
          this.bookmarkReached?.(this, {
            text: id,
            audioOffset: Math.round(frame * 10000000 / 24000)
          });
        });
        this.synthesisCompleted?.(this, { result: { reason: 'complete' } });
        success({ reason: 'complete', audioData: audio });
      }).catch(failure);
    }

    close(callback) {
      state.closes++;
      setImmediate(callback);
    }
  }
  return {
    state,
    sdk: {
      SpeechConfig: {
        fromSubscription: (key, region) => {
          state.config = { key, region };
          return {};
        }
      },
      SpeechSynthesisOutputFormat: { Riff24Khz16BitMonoPcm: 'riff' },
      ResultReason: { SynthesizingAudioCompleted: 'complete' },
      SpeechSynthesizer: Synthesizer
    }
  };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'hibiki-pronunciation-runner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    authorizationPath: join(root, 'authorization.json'),
    outputDirectory: join(root, 'listening')
  };
}

async function authorize(paths, overrides = {}) {
  const request = benchmarkRequest();
  return authorizeOneShot({
    env: env(),
    authorizationPath: paths.authorizationPath,
    confirmation: authorizationPrompt(request),
    now: () => fixedNow,
    ...overrides
  });
}

test('owner authorization requires the exact DEV benchmark confirmation and creates a short-lived single-use grant', async t => {
  const paths = await setup(t);
  const request = benchmarkRequest();
  await assert.rejects(authorizeOneShot({
    env: env(),
    authorizationPath: paths.authorizationPath,
    confirmation: 'yes',
    now: () => fixedNow
  }), /Exact owner confirmation/);
  await assert.rejects(access(paths.authorizationPath), { code: 'ENOENT' });

  const grant = await authorize(paths);
  assert.equal(grant.fingerprint, request.benchmarkFingerprint);
  assert.equal(grant.ssmlSha256, request.ssmlSha256);
  assert.equal(grant.profile, 'azure-svetlana-listen-v3');
  assert.equal(grant.resourceId, DEV_RESOURCE_ID);
  assert.equal(grant.region, 'westeurope');
  assert.equal(grant.requestCount, 1);
  assert.equal(grant.retries, 0);
  assert.equal(grant.bookmarkCount, 32);
  assert.equal(Date.parse(grant.expiresAt) - Date.parse(grant.authorizedAt), 15 * 60 * 1000);
  assert.doesNotMatch(await readFile(paths.authorizationPath, 'utf8'), /mock-only-key/);
});

test('authorization refuses production, wrong resource, changed plan and mismatched grant before any SDK submission', async t => {
  const paths = await setup(t);
  await assert.rejects(authorizeOneShot({
    env: { ...env(), AZURE_SPEECH_RESOURCE_ID: 'not-the-dev-resource' },
    authorizationPath: paths.authorizationPath,
    confirmation: authorizationPrompt(benchmarkRequest())
  }), /fixed DEV resource/);
  await assert.rejects(authorizeOneShot({
    env: { ...env(), VERCEL_ENV: 'production' },
    authorizationPath: paths.authorizationPath,
    confirmation: authorizationPrompt(benchmarkRequest())
  }), /disabled in Production/);

  const grant = await authorize(paths);
  grant.ssmlSha256 = '0'.repeat(64);
  const { state, sdk } = fakeSdk(benchmarkRequest());
  await (await import('node:fs/promises')).writeFile(paths.authorizationPath, JSON.stringify(grant));
  await assert.rejects(executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk,
    now: () => fixedNow + 1000
  }), /does not exactly match/);
  assert.equal(state.submissions.length, 0);
});

test('one authorized request produces a full WAV, 16 bookmark-bounded WAV samples, and a local grouped listening page', async t => {
  const paths = await setup(t);
  await authorize(paths);
  const request = benchmarkRequest();
  const { state, sdk } = fakeSdk(request);
  const result = await executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk,
    now: () => fixedNow + 1000
  });

  assert.equal(state.submissions.length, 1);
  assert.equal(state.submissions[0], request.ssml);
  assert.deepEqual(state.config, { key: 'mock-only-key', region: 'westeurope' });
  assert.equal(state.closes, 1);
  assert.equal(result.requestCount, 1);
  assert.equal(result.sampleCount, 16);
  assert.equal(result.durationMs, 10000);
  assert.equal(result.listeningPage, join(paths.outputDirectory, 'index.html'));

  const fullWav = readWav(await readFile(join(paths.outputDirectory, 'complete.wav')));
  assert.equal(fullWav.rate, 24000);
  const sampleFiles = await readdir(join(paths.outputDirectory, 'samples'));
  assert.equal(sampleFiles.length, 16);
  const manifest = JSON.parse(await readFile(join(paths.outputDirectory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.bookmarkCount, 32);
  assert.equal(manifest.samples.length, 16);
  assert.deepEqual(manifest.samples.map(sample => sample.id), request.utterances.map(utterance => utterance.id));
  for (const sample of manifest.samples) {
    assert.ok(sample.speechEndFrame > sample.startFrame);
    assert.equal(readWav(await readFile(join(paths.outputDirectory, sample.wav))).rate, 24000);
  }

  const page = await readFile(result.listeningPage, 'utf8');
  assert.match(page, /A · original \/ separate control/);
  assert.match(page, /B · whole-utterance reading/);
  assert.match(page, /C · span alias/);
  assert.match(page, /間に合います。駅と学校の間です。/);
  assert.match(page, /まにあいます/);
  assert.match(page, /Listening notes/);
  assert.doesNotMatch(page, /https?:\/\//);
  await assert.rejects(access(paths.authorizationPath), { code: 'ENOENT' });
  await access(`${paths.authorizationPath}.${request.benchmarkFingerprint}.attempted`);
});

test('invalid bookmark outcome consumes the plan authorization and prevents another request', async t => {
  const paths = await setup(t);
  await authorize(paths);
  const request = benchmarkRequest();
  const { state, sdk } = fakeSdk(request, { omitLastBookmark: true });
  await assert.rejects(executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk,
    now: () => fixedNow + 1000
  }), /bookmarks/);
  assert.equal(state.submissions.length, 1);
  assert.equal(state.closes, 1);
  await assert.rejects(authorize(paths), /already had an attempt/);
  await assert.rejects(executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: join(paths.root, 'second-listening'),
    sdk,
    now: () => fixedNow + 2000
  }), { code: 'ENOENT' });
  assert.equal(state.submissions.length, 1);
});

test('expired grants and existing output paths fail before consuming authorization', async t => {
  const paths = await setup(t);
  await authorize(paths);
  await mkdir(paths.outputDirectory);
  await assert.rejects(executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk: fakeSdk(benchmarkRequest()).sdk,
    now: () => fixedNow + 16 * 60 * 1000
  }), /expired/);
  await access(paths.authorizationPath);
  await assert.rejects(executeAuthorizedBenchmark({
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk: fakeSdk(benchmarkRequest()).sdk,
    now: () => fixedNow + 1000
  }), /EEXIST/);
  await access(paths.authorizationPath);
});
