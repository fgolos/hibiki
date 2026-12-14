import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { execFile } from 'node:child_process';
import { createSdkRequest } from './benchmark.mjs';
import { SDK_LIMITS, renderSdkRequests } from '../../src/azure-sdk-tts.mjs';
import { SAMPLE_RATE } from '../../src/audio-timeline.mjs';
import { readWav, pcmWav } from '../../src/wav.mjs';

const DEV_RESOURCE_ID = '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts';
const DEV_REGION = 'westeurope';
const DEV_KEY_COMMAND = `
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$contexts = @(Get-AzContext -ListAvailable | Where-Object {
  $_.Subscription.Id -eq 'cc75dc89-775a-4bc0-a439-a9412fd9ac9c' -and
  $_.Tenant.Id -eq '067e9632-ea4c-4ed9-9e6d-e294956e284b' -and
  $_.Environment.Name -eq 'AzureCloud'
})
if ($contexts.Count -ne 1) { throw 'Expected one authenticated DEV Azure context' }
$keys = Get-AzCognitiveServicesAccountKey -ResourceGroupName 'WEU-VIL-Dev-4' -Name 'fg-speech-service-hypertts' -DefaultProfile $contexts[0]
if ([string]::IsNullOrWhiteSpace($keys.Key1)) { throw 'DEV Speech key unavailable' }
[Console]::Out.Write($keys.Key1)
`;
const EXPECTED = Object.freeze({
  fingerprint: '55ac59544d68c4f15d79de8ca397641b69328e4f084f9325dc004e0c12634b26',
  ssmlSha256: '1c2143fcdc73b562998e088a9ee1b4162d2c5d681f1a0c2626fe7fbb5719817a',
  profile: 'azure-svetlana-listen-v3',
  samples: 16,
  bookmarks: 32,
  requests: 1
});
const AUTHORIZATION_TTL_MS = 15 * 60 * 1000;
const FIXTURE_PATH = new URL('./fixture.json', import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const html = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

export function readBenchmarkFixture() {
  return JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
}

export function benchmarkRequest(fixture = readBenchmarkFixture()) {
  const request = createSdkRequest(fixture, { sampleIds: fixture.liveSampleIds });
  if (request.benchmarkFingerprint !== EXPECTED.fingerprint ||
      digest(request.ssml) !== EXPECTED.ssmlSha256 ||
      request.ssmlSha256 !== EXPECTED.ssmlSha256 ||
      request.profile !== EXPECTED.profile ||
      request.requestCount !== EXPECTED.requests ||
      request.samples.length !== EXPECTED.samples ||
      request.utterances.length !== EXPECTED.samples ||
      request.index !== 0 ||
      request.expectedBookmarks.length !== EXPECTED.bookmarks ||
      request.bookmarkMap.length !== EXPECTED.bookmarks)
    throw Error('Offline benchmark differs from the owner-approved live identity; review is required');

  for (const [index, utterance] of request.utterances.entries()) {
    const start = request.bookmarkMap[index * 2];
    const end = request.bookmarkMap[index * 2 + 1];
    if (start.id !== `b_${index}_s` || start.sampleId !== utterance.id || start.edge !== 'start' ||
        end.id !== `b_${index}_e` || end.sampleId !== utterance.id || end.edge !== 'end')
      throw Error('Benchmark sample bookmark mapping is invalid');
  }
  return request;
}

function assertDevTarget(env) {
  if (env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production')
    throw Error('Live pronunciation benchmark is disabled in Production');
  if (env.AZURE_SPEECH_RESOURCE_ID !== DEV_RESOURCE_ID || env.AZURE_SPEECH_REGION !== DEV_REGION)
    throw Error('Azure Speech target is not the fixed DEV resource and region');
}

export async function getDevSpeechKey({ execute = execFile, systemRoot = process.env.SystemRoot } = {}) {
  if (!systemRoot) throw Error('Windows system directory is unavailable');
  const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = Buffer.from(DEV_KEY_COMMAND, 'utf16le').toString('base64');
  const key = await new Promise((resolveKey, reject) => {
    const fail = () => reject(Error('Unable to obtain the fixed DEV Speech resource key; check Azure PowerShell authentication and permissions'));
    try {
      execute(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
        { timeout: 120000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => {
          if (error) fail();
          else resolveKey(stdout);
        });
    } catch {
      fail();
    }
  });
  if (typeof key !== 'string' || !key || key.length > 1024 || /\s/.test(key))
    throw Error('Azure management returned an invalid DEV Speech key');
  return key;
}

async function assertNoReparsePoints(path) {
  const absolute = resolve(path);
  const { root } = parse(absolute);
  let current = root;
  for (const segment of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
    current = join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw Error('Benchmark state paths must not contain symbolic links or junctions');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
  }
}

function expectedGrant(request, authorizationId, authorizedAt, expiresAt) {
  return {
    version: 1,
    authorizationId,
    fingerprint: request.benchmarkFingerprint,
    ssmlSha256: request.ssmlSha256,
    profile: request.profile,
    resourceId: DEV_RESOURCE_ID,
    region: DEV_REGION,
    requestCount: EXPECTED.requests,
    retries: 0,
    bookmarkCount: EXPECTED.bookmarks,
    authorizedAt,
    expiresAt
  };
}

function attemptMarkerPath(authorizationPath, fingerprint) {
  return `${authorizationPath}.${fingerprint}.attempted`;
}

async function assertPlanNotAttempted(authorizationPath, fingerprint) {
  try {
    await lstat(attemptMarkerPath(authorizationPath, fingerprint));
    throw Error('This approved benchmark already had an attempt; do not retry');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function authorizationPrompt(request) {
  return `AUTHORIZE ONE DEV SPEECH REQUEST ${request.benchmarkFingerprint}`;
}

export function runConfirmationPrompt(request) {
  return `RUN ONE DEV SPEECH REQUEST ${request.benchmarkFingerprint} ${request.ssmlSha256} ${request.profile} ${DEV_RESOURCE_ID} ${DEV_REGION}`;
}

export async function authorizeOneShot({
  env = process.env,
  authorizationPath,
  fixture = readBenchmarkFixture(),
  confirmation,
  now = () => Date.now()
}) {
  assertDevTarget(env);
  const request = benchmarkRequest(fixture);
  if (confirmation !== authorizationPrompt(request))
    throw Error('Exact local confirmation phrase is required to create the grant');
  if (typeof authorizationPath !== 'string' || !authorizationPath)
    throw Error('A local authorization file path is required');
  await assertNoReparsePoints(authorizationPath);
  await assertPlanNotAttempted(authorizationPath, request.benchmarkFingerprint);

  const authorizedAt = new Date(now()).toISOString();
  const expiresAt = new Date(Date.parse(authorizedAt) + AUTHORIZATION_TTL_MS).toISOString();
  const grant = expectedGrant(request, randomBytes(32).toString('hex'), authorizedAt, expiresAt);
  await mkdir(dirname(authorizationPath), { recursive: true, mode: 0o700 });
  await assertNoReparsePoints(authorizationPath);
  await writeFile(authorizationPath, JSON.stringify(grant, null, 2), { flag: 'wx', mode: 0o600 });
  return grant;
}

async function readExactGrant(authorizationPath, request, now) {
  await assertNoReparsePoints(authorizationPath);
  const file = await lstat(authorizationPath);
  if (!file.isFile() || file.isSymbolicLink())
    throw Error('One-shot authorization must be a regular local file');
  const grant = JSON.parse(await readFile(authorizationPath, 'utf8'));
  if (!isObject(grant) ||
      Object.keys(grant).sort().join(',') !== Object.keys(expectedGrant(
        request, grant.authorizationId, grant.authorizedAt, grant.expiresAt
      )).sort().join(',') ||
      !/^[a-f0-9]{64}$/.test(grant.authorizationId) ||
      grant.fingerprint !== request.benchmarkFingerprint ||
      grant.ssmlSha256 !== request.ssmlSha256 ||
      grant.profile !== request.profile ||
      grant.resourceId !== DEV_RESOURCE_ID ||
      grant.region !== DEV_REGION ||
      grant.requestCount !== EXPECTED.requests ||
      grant.retries !== 0 ||
      grant.bookmarkCount !== EXPECTED.bookmarks ||
      !Number.isFinite(Date.parse(grant.authorizedAt)) ||
      !Number.isFinite(Date.parse(grant.expiresAt)) ||
      Date.parse(grant.expiresAt) - Date.parse(grant.authorizedAt) !== AUTHORIZATION_TTL_MS ||
      Date.parse(grant.authorizedAt) > now() ||
      Date.parse(grant.expiresAt) <= now())
    throw Error('One-shot authorization does not exactly match the reviewed benchmark or has expired');
  return grant;
}

async function consumeGrant(authorizationPath, grant, now) {
  const attemptPath = attemptMarkerPath(authorizationPath, grant.fingerprint);
  await assertNoReparsePoints(attemptPath);
  let attempt;
  try {
    attempt = await open(attemptPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST')
      throw Error('This approved benchmark already had an attempt; do not retry');
    throw error;
  }
  try {
    await attempt.writeFile(JSON.stringify({
      version: 1,
      fingerprint: grant.fingerprint,
      ssmlSha256: grant.ssmlSha256,
      profile: grant.profile,
      resourceId: grant.resourceId,
      attemptedAt: new Date(now()).toISOString()
    }));
    await attempt.sync();
  } finally {
    await attempt.close();
  }

  const consumedPath = `${authorizationPath}.${grant.authorizationId}.consumed`;
  await assertNoReparsePoints(consumedPath);
  let marker;
  try {
    marker = await open(consumedPath, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST')
      throw Error('This owner authorization was already consumed; do not retry');
    throw error;
  }
  try {
    await marker.writeFile(JSON.stringify({
      version: 1,
      authorizationId: grant.authorizationId,
      fingerprint: grant.fingerprint,
      ssmlSha256: grant.ssmlSha256,
      profile: grant.profile,
      resourceId: grant.resourceId,
      consumedAt: new Date(now()).toISOString()
    }));
    await marker.sync();
  } finally {
    await marker.close();
  }
  await unlink(authorizationPath);
}

function assertValidatedTimeline(request, rendered) {
  if (!Buffer.isBuffer(rendered?.bytes) || !Array.isArray(rendered.timelines) || rendered.timelines.length !== 1)
    throw Error('SDK renderer did not return one validated WAV timeline');
  const wav = readWav(rendered.bytes);
  const timeline = rendered.timelines[0];
  const frames = wav.data.length / (wav.channels * 2);
  if (wav.rate !== SAMPLE_RATE || wav.channels !== 1 ||
      timeline.sampleRate !== SAMPLE_RATE || timeline.totalFrames !== frames ||
      rendered.durationMs !== Math.round(frames * 1000 / wav.rate) ||
      !Array.isArray(timeline.segments) || timeline.segments.length !== request.utterances.length)
    throw Error('Rendered WAV does not match the validated bookmark timeline');

  let previousEnd = 0;
  for (const [index, utterance] of request.utterances.entries()) {
    const segment = timeline.segments[index];
    if (segment.utteranceId !== utterance.id ||
        segment.requestIndex !== 0 ||
        !Number.isSafeInteger(segment.startFrame) ||
        !Number.isSafeInteger(segment.speechEndFrame) ||
        segment.startFrame < previousEnd ||
        segment.speechEndFrame <= segment.startFrame ||
        segment.speechEndFrame > frames)
      throw Error('Rendered bookmark boundaries do not match benchmark sample order');
    previousEnd = segment.speechEndFrame;
  }
  return { wav, timeline };
}

function originalText(sample) {
  return sample.segments ? sample.segments.map(segment =>
    `<span lang="${html(segment.locale)}">${html(segment.text)}</span>`
  ).join('') : `<span lang="${html(sample.locale)}">${html(sample.text)}</span>`;
}

function listeningPage(fixture, request) {
  const samples = new Map(fixture.samples.map(sample => [sample.id, sample]));
  const groups = new Map();
  for (const id of fixture.liveSampleIds) {
    const sample = samples.get(id);
    if (!groups.has(sample.group)) groups.set(sample.group, []);
    groups.get(sample.group).push(sample);
  }
  const armNames = { A: 'A · original / separate control', B: 'B · whole-utterance reading / vocabulary insertion', C: 'C · span alias / particle insertion' };
  const sections = [...groups].map(([group, entries]) => `
    <section>
      <h2>${html(group.replaceAll('-', ' '))}</h2>
      <div class="samples">${entries.map(sample => `
        <article>
          <h3>${html(armNames[sample.arm])}</h3>
          <p class="id">${html(sample.id)}</p>
          <div class="original">${originalText(sample)}</div>
          <p><strong>Expected readings:</strong> ${html((sample.expectedReadings ?? []).join(' · ') || '—')}</p>
          <p><strong>Written particles:</strong> ${html((sample.writtenParticles ?? []).join(' · ') || '—')}</p>
          <audio controls preload="none" src="samples/${encodeURIComponent(sample.id)}.wav"></audio>
          <label>Listening notes<textarea data-sample="${html(sample.id)}" rows="3"></textarea></label>
        </article>`).join('')}</div>
    </section>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Japanese pronunciation benchmark</title>
<style>
body{font:16px system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#20242a}
h1{margin-bottom:.3rem}.notice{color:#555}.samples{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem}
article{border:1px solid #ccd2da;border-radius:.5rem;padding:1rem}.id{font:12px monospace;color:#596273}
.original{font-size:1.35rem;line-height:1.7;overflow-wrap:anywhere}audio{display:block;width:100%;margin:1rem 0}
textarea{display:block;width:100%;box-sizing:border-box;margin-top:.3rem}button{padding:.6rem 1rem}
</style></head><body>
<h1>Japanese pronunciation benchmark</h1>
<p class="notice">Offline local listening page. Expected readings are editorial targets, not verified transcripts. Compare the labeled samples and record what you hear.</p>
${sections}
<button id="export-notes" type="button">Download listening notes</button>
<script>
document.getElementById('export-notes').addEventListener('click',()=>{
  const lines=[...document.querySelectorAll('textarea[data-sample]')]
    .map(field=>[field.dataset.sample,field.value.trim()])
    .filter(([,note])=>note)
    .map(([id,note])=>id+'\\t'+note.replace(/[\\t\\r\\n]+/g,' '));
  const blob=new Blob([lines.join('\\n')+'\\n'],{type:'text/plain;charset=utf-8'});
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='pronunciation-benchmark-notes.txt';link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),0);
});
</script></body></html>`;
}

async function writeArtifacts(outputDirectory, fixture, request, rendered) {
  const { wav, timeline } = assertValidatedTimeline(request, rendered);
  const sampleDirectory = join(outputDirectory, 'samples');
  await mkdir(sampleDirectory, { mode: 0o700 });
  await writeFile(join(outputDirectory, 'complete.wav'), rendered.bytes, { flag: 'wx', mode: 0o600 });
  const sampleById = new Map(fixture.samples.map(sample => [sample.id, sample]));
  const manifestSamples = [];
  for (const segment of timeline.segments) {
    const sample = sampleById.get(segment.utteranceId);
    if (!sample) throw Error('Validated timeline contains an unknown sample ID');
    const start = segment.startFrame * wav.channels * 2;
    const end = segment.speechEndFrame * wav.channels * 2;
    const sampleWav = pcmWav(wav.data.subarray(start, end), wav.rate, wav.channels);
    await writeFile(join(sampleDirectory, `${sample.id}.wav`), sampleWav, { flag: 'wx', mode: 0o600 });
    manifestSamples.push({
      id: sample.id,
      group: sample.group,
      arm: sample.arm,
      comparisonId: sample.comparisonId ?? null,
      originalText: sample.segments ? sample.segments.map(segment => segment.text) : [sample.text],
      expectedReadings: sample.expectedReadings ?? [],
      writtenParticles: sample.writtenParticles ?? [],
      providerStartTicks: segment.providerStartTicks,
      providerEndTicks: segment.providerEndTicks,
      startFrame: segment.startFrame,
      speechEndFrame: segment.speechEndFrame,
      wav: `samples/${sample.id}.wav`
    });
  }
  const manifest = {
    version: 1,
    benchmarkFingerprint: request.benchmarkFingerprint,
    ssmlSha256: request.ssmlSha256,
    profile: request.profile,
    resourceId: DEV_RESOURCE_ID,
    requestCount: 1,
    bookmarkCount: request.expectedBookmarks.length,
    durationMs: rendered.durationMs,
    warnings: (rendered.warnings ?? []).map(warning => ({
      requestIndex: warning.requestIndex,
      durationMs: warning.durationMs,
      longestQuietMs: warning.longestQuietMs,
      longestQuietStartMs: warning.longestQuietStartMs,
      quietPercent: warning.quietPercent
    })),
    sampleRate: wav.rate,
    channels: wav.channels,
    samples: manifestSamples
  };
  await writeFile(join(outputDirectory, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
  await writeFile(join(outputDirectory, 'index.html'), listeningPage(fixture, request), { flag: 'wx', mode: 0o600 });
  return { manifest, listeningPage: join(outputDirectory, 'index.html') };
}

function defaultLocalRoot(env) {
  if (process.platform !== 'win32')
    throw Error('The live pronunciation benchmark runner is supported only on Windows');
  const root = join(homedir(), 'AppData', 'Local');
  if (env.LOCALAPPDATA && resolve(env.LOCALAPPDATA).toLowerCase() !== resolve(root).toLowerCase())
    throw Error('LOCALAPPDATA must use the current Windows profile default path');
  return join(root, 'Hibiki', 'pronunciation-benchmark');
}

export function defaultAuthorizationPath(env = process.env) {
  return join(defaultLocalRoot(env), 'one-shot-authorization.json');
}

export function defaultOutputDirectory(env = process.env, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return join(defaultLocalRoot(env), 'listening', `${stamp}-${EXPECTED.fingerprint.slice(0, 12)}`);
}

export async function executeAuthorizedBenchmark({
  env = process.env,
  fixture = readBenchmarkFixture(),
  authorizationPath = defaultAuthorizationPath(env),
  outputDirectory = defaultOutputDirectory(env),
  confirmation,
  sdk,
  getKey = getDevSpeechKey,
  renderer = renderSdkRequests,
  now = () => Date.now()
}) {
  assertDevTarget(env);
  const request = benchmarkRequest(fixture);
  const grant = await readExactGrant(authorizationPath, request, now);
  if (confirmation !== runConfirmationPrompt(request))
    throw Error('Exact run confirmation is required immediately before the DEV request');
  await assertPlanNotAttempted(authorizationPath, request.benchmarkFingerprint);
  const speechSdk = sdk ?? await import('microsoft-cognitiveservices-speech-sdk');
  await assertNoReparsePoints(outputDirectory);
  await mkdir(dirname(outputDirectory), { recursive: true, mode: 0o700 });
  await mkdir(outputDirectory, { mode: 0o700 });
  await assertNoReparsePoints(outputDirectory);
  const key = await getKey();
  if (typeof key !== 'string' || !key || key.length > 1024 || /\s/.test(key))
    throw Error('Azure management returned an invalid DEV Speech key');
  const currentGrant = await readExactGrant(authorizationPath, request, now);
  if (JSON.stringify(currentGrant) !== JSON.stringify(grant))
    throw Error('One-shot authorization changed while obtaining the DEV Speech key');
  await consumeGrant(authorizationPath, grant, now);
  await writeFile(join(outputDirectory, 'attempt.json'), JSON.stringify({
    version: 1,
    status: 'authorization-consumed-before-render',
    fingerprint: request.benchmarkFingerprint,
    ssmlSha256: request.ssmlSha256,
    profile: request.profile,
    resourceId: DEV_RESOURCE_ID,
    requestCount: 1,
    bookmarkCount: request.expectedBookmarks.length
  }, null, 2), { flag: 'wx', mode: 0o600 });

  let rendered;
  try {
    rendered = await renderer(
      [request],
      { AZURE_SPEECH_KEY: key, AZURE_SPEECH_REGION: DEV_REGION },
      { maxDurationMs: SDK_LIMITS.maxProviderAudioMs },
      { sdk: speechSdk, waitAfterLast: false }
    );
  } catch {
    throw Error('Speech SDK benchmark failed or returned invalid audio; attempt consumed, do not retry');
  }
  const artifacts = await writeArtifacts(outputDirectory, fixture, request, rendered);
  return {
    outputDirectory,
    listeningPage: artifacts.listeningPage,
    durationMs: artifacts.manifest.durationMs,
    sampleCount: artifacts.manifest.samples.length,
    requestCount: artifacts.manifest.requestCount
  };
}

async function runCli(args, {
  env = process.env,
  input = stdin,
  output = stdout,
  fixture = readBenchmarkFixture(),
  authorizationPath = defaultAuthorizationPath(env),
  outputDirectory,
  sdk,
  getKey,
  now
} = {}) {
  const command = args[0];
  const request = benchmarkRequest(fixture);
  const ask = async () => {
    if (!input.isTTY || !output.isTTY)
      throw Error('Interactive owner confirmation requires a terminal');
    const terminal = createInterface({ input, output });
    try {
      return await terminal.question('Type the full displayed phrase: ');
    } finally {
      terminal.close();
    }
  };
  if (command === 'authorize' && args.length === 1) {
    assertDevTarget(env);
    output.write(`Samples: ${EXPECTED.samples}; requests: 1; bookmarks: ${EXPECTED.bookmarks}\n`);
    output.write(`Profile: ${request.profile}; estimate: ${request.estimatedDurationSeconds.toFixed(3)} seconds.\n`);
    output.write(`Benchmark fingerprint: ${request.benchmarkFingerprint}\n`);
    output.write(`SSML SHA-256: ${request.ssmlSha256}\n`);
    output.write(`Pinned DEV resource: ${DEV_RESOURCE_ID}; SDK region: ${DEV_REGION}\n`);
    output.write('This local phrase is an accidental-execution guard, not authenticated owner consent. It sends no Azure request.\n');
    output.write(`${authorizationPrompt(request)}\n`);
    const confirmation = await ask();
    const grant = await authorizeOneShot({
      env,
      authorizationPath,
      fixture,
      confirmation,
      now
    });
    output.write(`Local authorization created; expires at ${grant.expiresAt}. No Azure request was made.\n`);
    return;
  }
  if (command === 'run' && args.length === 1) {
    assertDevTarget(env);
    output.write('A separate, current owner approval in chat is required before proceeding. The local phrase cannot establish consent.\n');
    output.write(`${runConfirmationPrompt(request)}\n`);
    const confirmation = await ask();
    const result = await executeAuthorizedBenchmark({
      env, fixture, authorizationPath, outputDirectory, confirmation, sdk, getKey, now
    });
    output.write(`One request completed; ${result.sampleCount} validated samples, ${result.durationMs} ms.\n`);
    output.write(`Listening page: ${result.listeningPage}\n`);
    return;
  }
  throw Error('Usage: node experiments/pronunciation-benchmark/run-live.mjs <authorize|run>');
}

export { runCli };

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runCli(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
