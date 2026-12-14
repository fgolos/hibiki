import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benchmarkRequest, authorizationPrompt, runConfirmationPrompt, authorizeOneShot, getDevSpeechKey, defaultAuthorizationPath, executeAuthorizedBenchmark, runCli } from '../experiments/pronunciation-benchmark/run-live.mjs';
import { readWav } from '../src/wav.mjs';

const DEV_RESOURCE_ID = '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts';
const env = () => ({
  AZURE_SPEECH_KEY: 'untrusted-environment-key',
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
          state.config = { region, key };
          return state.config;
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

function terminalInput(text) {
  const input = Readable.from([`${text}\n`]);
  input.isTTY = true;
  let transcript = '';
  const output = new Writable({
    write(chunk, _encoding, callback) {
      transcript += chunk.toString();
      callback();
    }
  });
  output.isTTY = true;
  return { input, output, transcript: () => transcript };
}

function runOptions(paths, overrides = {}) {
  return {
    env: env(),
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    confirmation: runConfirmationPrompt(benchmarkRequest()),
    now: () => fixedNow + 1000,
    getKey: async () => 'mock-only-key',
    ...overrides
  };
}

test('local authorization requires the exact DEV benchmark phrase and creates a short-lived grant', async t => {
  const paths = await setup(t);
  const request = benchmarkRequest();
  await assert.rejects(authorizeOneShot({
    env: env(),
    authorizationPath: paths.authorizationPath,
    confirmation: 'yes',
    now: () => fixedNow
  }), /Exact local confirmation phrase/);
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

test('CLI authorization state cannot be redirected away from the current Windows profile', () => {
  assert.throws(() => defaultAuthorizationPath({
    LOCALAPPDATA: 'C:\\other-profile\\AppData\\Local'
  }), /current Windows profile default path/);
});

test('management key lookup pins the DEV context and resource and never includes a key in arguments', async () => {
  const key = await getDevSpeechKey({
    systemRoot: 'C:\\Windows',
    execute: (executable, args, options, callback) => {
      assert.match(executable, /WindowsPowerShell.*powershell\.exe$/i);
      assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
      const command = Buffer.from(args[3], 'base64').toString('utf16le');
      assert.match(command, /cc75dc89-775a-4bc0-a439-a9412fd9ac9c/);
      assert.match(command, /067e9632-ea4c-4ed9-9e6d-e294956e284b/);
      assert.match(command, /Environment\.Name -eq 'AzureCloud'/);
      assert.match(command, /-ResourceGroupName 'WEU-VIL-Dev-4' -Name 'fg-speech-service-hypertts'/);
      assert.match(command, /-DefaultProfile \$contexts\[0\]/);
      assert.doesNotMatch(args.join(' '), /mock-only-key/);
      assert.equal(options.timeout, 120000);
      callback(null, 'mock-only-key', '');
    }
  });
  assert.equal(key, 'mock-only-key');
  await assert.rejects(getDevSpeechKey({
    systemRoot: 'C:\\Windows',
    execute: (_executable, _args, _options, callback) =>
      callback(Error('mock-only-key must not leak'), 'mock-only-key', 'mock-only-key')
  }), error => /Unable to obtain/.test(error.message) && !error.message.includes('mock-only-key'));
  await assert.rejects(getDevSpeechKey({
    systemRoot: 'C:\\Windows',
    execute: () => { throw Error('mock-only-key'); }
  }), error => /Unable to obtain/.test(error.message) && !error.message.includes('mock-only-key'));
  await assert.rejects(getDevSpeechKey({
    systemRoot: 'C:\\Windows',
    execute: (_executable, _args, _options, callback) => callback(null, 'invalid key\n', '')
  }), /invalid DEV Speech key/);
});

test('Windows PowerShell executes the DEV lookup with mocked Az commands', { skip: process.platform !== 'win32' }, async () => {
  const mocks = `
function Get-AzContext {
  param([switch]$ListAvailable)
  [pscustomobject]@{
    Subscription = [pscustomobject]@{ Id = 'cc75dc89-775a-4bc0-a439-a9412fd9ac9c' }
    Tenant = [pscustomobject]@{ Id = '067e9632-ea4c-4ed9-9e6d-e294956e284b' }
    Environment = [pscustomobject]@{ Name = 'AzureCloud' }
  }
}
function Get-AzCognitiveServicesAccountKey {
  param($ResourceGroupName, $Name, $DefaultProfile)
  if ($ResourceGroupName -ne 'WEU-VIL-Dev-4' -or $Name -ne 'fg-speech-service-hypertts' -or
      $DefaultProfile.Environment.Name -ne 'AzureCloud') { throw 'Incorrect mock target' }
  [pscustomobject]@{ Key1 = 'mock-only-key' }
}
`;
  const executeWith = prefix => (executable, args, options, callback) => {
    const command = prefix + Buffer.from(args[3], 'base64').toString('utf16le');
    execFile(executable, [...args.slice(0, 3), Buffer.from(command, 'utf16le').toString('base64')], options, callback);
  };
  const key = await getDevSpeechKey({ execute: executeWith(mocks) });
  assert.equal(key, 'mock-only-key');
  await assert.rejects(getDevSpeechKey({
    execute: executeWith(mocks.replace("Name = 'AzureCloud'", "Name = 'OtherCloud'"))
  }), /Unable to obtain/);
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
    ...runOptions(paths, { sdk })
  }), /does not exactly match/);
  assert.equal(state.submissions.length, 0);
});

test('one authorized request produces a full WAV, 16 bookmark-bounded WAV samples, and a local grouped listening page', async t => {
  const paths = await setup(t);
  await authorize(paths);
  const request = benchmarkRequest();
  const { state, sdk } = fakeSdk(request);
  const result = await executeAuthorizedBenchmark({
    ...runOptions(paths, { sdk })
  });

  assert.equal(state.submissions.length, 1);
  assert.equal(state.submissions[0], request.ssml);
  assert.deepEqual(state.config, {
    region: 'westeurope',
    key: 'mock-only-key',
    speechSynthesisOutputFormat: 'riff'
  });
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
  for (const file of ['manifest.json', 'attempt.json', 'index.html']) {
    const contents = await readFile(join(paths.outputDirectory, file), 'utf8');
    assert.doesNotMatch(contents, /mock-only-key|untrusted-environment-key/);
  }
  assert.equal(manifest.bookmarkCount, 32);
  assert.equal(manifest.samples.length, 16);
  assert.deepEqual(manifest.samples.map(sample => sample.id), request.utterances.map(utterance => utterance.id));
  const fullPcm = fullWav.data;
  const bytesPerFrame = fullWav.channels * 2;
  for (const [index, sample] of manifest.samples.entries()) {
    assert.ok(sample.speechEndFrame > sample.startFrame);
    assert.equal(sample.startFrame, 100 + index * 12000);
    assert.equal(sample.speechEndFrame, sample.startFrame + 10000);
    const sampleWav = readWav(await readFile(join(paths.outputDirectory, sample.wav)));
    assert.equal(sampleWav.rate, 24000);
    assert.deepEqual(
      sampleWav.data,
      fullPcm.subarray(sample.startFrame * bytesPerFrame, sample.speechEndFrame * bytesPerFrame)
    );
  }

  const page = await readFile(result.listeningPage, 'utf8');
  assert.match(page, /A · original \/ separate control/);
  assert.match(page, /B · whole-utterance reading/);
  assert.match(page, /C · span alias/);
  assert.match(page, /間に合います。駅と学校の間です。/);
  assert.match(page, /まにあいます/);
  assert.match(page, /Listening notes/);
  assert.doesNotMatch(page, /https?:\/\//);
  assert.match(page, /src="samples\/[^"]+\.wav"/);
  assert.doesNotMatch(page, /src="https?:\/\//);
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  const button = { addEventListener(_name, listener) { this.listener = listener; } };
  const blobs = [];
  const link = { click() {}, set href(value) { this.url = value; } };
  runInNewContext(script, {
    document: {
      getElementById: () => button,
      querySelectorAll: () => [
        { dataset: { sample: 'case-1' }, value: 'first note' },
        { dataset: { sample: 'case-2' }, value: 'second\nline\twith columns' }
      ],
      createElement: () => link
    },
    Blob: class {
      constructor(parts, options) { blobs.push({ text: parts.join(''), type: options.type }); }
    },
    URL: { createObjectURL: () => 'blob:notes', revokeObjectURL() {} },
    setTimeout() {}
  });
  button.listener();
  assert.deepEqual(blobs[0], {
    text: 'case-1\tfirst note\ncase-2\tsecond line with columns\n',
    type: 'text/plain;charset=utf-8'
  });
  assert.equal(link.download, 'pronunciation-benchmark-notes.txt');
  await assert.rejects(access(paths.authorizationPath), { code: 'ENOENT' });
  await access(`${paths.authorizationPath}.${request.benchmarkFingerprint}.attempted`);
});

test('invalid bookmark outcome consumes the plan authorization and prevents another request', async t => {
  const paths = await setup(t);
  await authorize(paths);
  const request = benchmarkRequest();
  const { state, sdk } = fakeSdk(request, { omitLastBookmark: true });
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, { sdk })
  }), /failed or returned invalid audio; attempt consumed/);
  assert.equal(state.submissions.length, 1);
  assert.equal(state.closes, 1);
  await assert.rejects(authorize(paths), /already had an attempt/);
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, {
      outputDirectory: join(paths.root, 'second-listening'),
      sdk,
      now: () => fixedNow + 2000
    })
  }), { code: 'ENOENT' });
  assert.equal(state.submissions.length, 1);
});

test('expired grants and existing output paths fail before consuming authorization', async t => {
  const paths = await setup(t);
  await authorize(paths);
  await mkdir(paths.outputDirectory);
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, {
      sdk: fakeSdk(benchmarkRequest()).sdk,
      now: () => fixedNow + 16 * 60 * 1000
    })
  }), /expired/);
  await access(paths.authorizationPath);
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, { sdk: fakeSdk(benchmarkRequest()).sdk })
  }), /EEXIST/);
  await access(paths.authorizationPath);
});

test('real CLI authorize/run command flow makes one mocked submission and requires run-time confirmation', async t => {
  const paths = await setup(t);
  const request = benchmarkRequest();
  const authorizeTerminal = terminalInput(authorizationPrompt(request));
  await runCli(['authorize'], {
    env: env(),
    input: authorizeTerminal.input,
    output: authorizeTerminal.output,
    authorizationPath: paths.authorizationPath,
    now: () => fixedNow
  });
  assert.match(authorizeTerminal.transcript(), /No Azure request was made/);
  assert.doesNotMatch(authorizeTerminal.transcript(), /mock-only-key/);

  const { state, sdk } = fakeSdk(request);
  const runTerminal = terminalInput(runConfirmationPrompt(request));
  await runCli(['run'], {
    env: env(),
    input: runTerminal.input,
    output: runTerminal.output,
    authorizationPath: paths.authorizationPath,
    outputDirectory: paths.outputDirectory,
    sdk,
    getKey: async () => 'mock-only-key',
    now: () => fixedNow + 1000
  });
  assert.equal(state.submissions.length, 1);
  assert.match(runTerminal.transcript(), /A separate, current owner approval in chat is required/);
  assert.match(runTerminal.transcript(), /One request completed; 16 validated samples/);
  assert.doesNotMatch(runTerminal.transcript(), /mock-only-key/);
});

test('run confirmation must match the benchmark immediately before consuming authorization', async t => {
  const paths = await setup(t);
  await authorize(paths);
  const { state, sdk } = fakeSdk(benchmarkRequest());
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, { confirmation: 'yes', sdk })
  }), /Exact run confirmation/);
  assert.equal(state.submissions.length, 0);
  await access(paths.authorizationPath);
});

test('uncertain renderer failure keeps the local attempt marker and prevents local reuse', async t => {
  const paths = await setup(t);
  const request = benchmarkRequest();
  await authorize(paths);
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, {
      renderer: async () => { throw Error('mock-only-key'); }
    })
  }), error => /attempt consumed, do not retry/.test(error.message) && !error.message.includes('mock-only-key'));
  await access(`${paths.authorizationPath}.${request.benchmarkFingerprint}.attempted`);
  await assert.rejects(authorize(paths), /already had an attempt/);
});

test('key lookup failure and authorization expiry during lookup never submit or consume the grant', async t => {
  const paths = await setup(t);
  const request = benchmarkRequest();
  await authorize(paths);
  const { state, sdk } = fakeSdk(request);
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, { sdk, getKey: async () => { throw Error('management unavailable'); } })
  }), /management unavailable/);
  await access(paths.authorizationPath);
  await assert.rejects(access(`${paths.authorizationPath}.${request.benchmarkFingerprint}.attempted`), { code: 'ENOENT' });
  let time = fixedNow + 1000;
  await assert.rejects(executeAuthorizedBenchmark({
    ...runOptions(paths, {
      sdk,
      outputDirectory: join(paths.root, 'expired-listening'),
      now: () => time,
      getKey: async () => { time = fixedNow + 16 * 60 * 1000; return 'mock-only-key'; }
    })
  }), /expired/);
  assert.equal(state.submissions.length, 0);
  await access(paths.authorizationPath);
  await assert.rejects(access(`${paths.authorizationPath}.${request.benchmarkFingerprint}.attempted`), { code: 'ENOENT' });
});
