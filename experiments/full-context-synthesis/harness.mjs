import { createHash, randomInt } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { request as httpsRequest } from 'node:https';
import { homedir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { fixture, payloads, plan, mashaPayload, mashaExperimentPlan, mashaCompatibilityPayloads, mashaCompatibilityPlan, mashaIndependentDiagnosticPayloads, mashaIndependentDiagnosticPlan, mashaFlashDiagnosticPayloads, mashaFlashDiagnosticPlan, MashaBaseline, pcm, wav, assemble, validateMarkers, waveformSummary, oneSubmission, INTERVAL_MS } from './experiment.mjs';
import { explore } from './explore-assembly.mjs';

const PLAN_HASH = 'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77';
const MASHA_PLAN_HASH = '747b471b45349675730d4f8971f5a59740b867074f1b0e40920d91c1a70a15cf';
const MASHA_COMPAT_MATRIX_HASH = '595bb1511a8562292e04d7eb00373e67db79ffc76c1e15feacf16a3663e1f396';
const MASHA_INDEPENDENT_PLAN_HASH = 'f3e77efa848db0ea9dbbd8815cfa630f8a97a1f231f17ed7884cf65bd0fa3855';
const MASHA_FLASH_DIAGNOSTIC_PLAN_HASH = '4845cbafb433aa9b2596cd21c6c08701757fe15e620c8559e16e0571ced93be3';
const ADAPTER_HASH = 'c18d276c8e99fff26f34154551a3d79774d549da6f3dc8bcee8acb798b7d305b';
const RESOURCE_ID = '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts';
const ATTESTATION = 'I-ATTEST-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN';
const MASHA_ATTESTATION = 'I-ATTEST-MASHA-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN';
const digest = value => createHash('sha256').update(value).digest('hex');
const require = createRequire(import.meta.url);
const writeNew = (path, data) => writeFile(path, data, {flag:'wx', mode:0o600});

export async function sdkRequest(sdk, body, key, region, timeoutMs = 180000, instrumentation = {}) {
  const sentenceBoundaryProperty = sdk.PropertyId?.SpeechServiceResponse_RequestSentenceBoundary;
  if (instrumentation.captureSentenceBoundaries && sentenceBoundaryProperty === undefined)
    throw Error('SDK sentence-boundary capture is unavailable');
  const config = sdk.SpeechConfig.fromSubscription(key, region);
  config.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Riff24Khz16BitMonoPcm;
  const synthesizer = new sdk.SpeechSynthesizer(config, null);
  const count = oneSubmission(synthesizer.internalData, body);
  const markers = [];
  const events = [];
  let audioChunkIndex = 0, streamWriteError = null;
  let streamWriteQueue = Promise.resolve();
  const capture = event => {
    events.push(event);
    instrumentation.onEvent?.(event);
  };
  synthesizer.synthesisStarted = (_, event) => capture({
    type:'synthesisStarted', reason:event.result?.reason ?? null
  });
  synthesizer.synthesisCompleted = (_, event) => capture({
    type:'synthesisCompleted', reason:event.result?.reason ?? null
  });
  synthesizer.SynthesisCanceled = (_, event) => capture({
    type:'synthesisCanceled', reason:event.result?.reason ?? null
  });
  synthesizer.synthesizing = (_, event) => {
    const result = event.result;
    const bytes = Buffer.from(result?.audioData ?? []);
    const index = ++audioChunkIndex;
    capture({
      type:'synthesizing', index, reason:result?.reason ?? null,
      audioBytes:bytes.length, audioSha256:digest(bytes)
    });
    if (instrumentation.onAudioChunk) {
      streamWriteQueue = streamWriteQueue.then(() =>
        instrumentation.onAudioChunk(bytes, index)
      ).catch(error => { streamWriteError = error; });
    }
  };
  if (instrumentation.captureBookmarks !== false) {
    synthesizer.bookmarkReached = (_, event) => {
      const marker = {id:event.text, ticks:event.audioOffset};
      markers.push(marker);
      capture({type:'bookmarkReached', ...marker});
    };
  }
  if (instrumentation.captureWordBoundaries || instrumentation.captureSentenceBoundaries) {
    synthesizer.wordBoundary = (_, event) => capture({
      type:'wordBoundary', text:event.text, audioOffsetTicks:event.audioOffset,
      durationTicks:event.duration, textOffset:event.textOffset,
      wordLength:event.wordLength, boundaryType:event.boundaryType
    });
  }
  let timer;
  let audioBytes;
  let requestError = null;
  try {
    if (instrumentation.captureSentenceBoundaries) {
      if (!synthesizer.properties?.setProperty)
        throw Error('SDK sentence-boundary capture is unavailable');
      synthesizer.properties.setProperty(sentenceBoundaryProperty, 'true');
    }
    const result = await Promise.race([
      new Promise((resolve, reject) => synthesizer.speakSsmlAsync(body, result => {
        Promise.resolve().then(async () => {
          await streamWriteQueue;
          if (streamWriteError) throw Error(`SDK audio chunk persistence failed: ${String(streamWriteError.message ?? streamWriteError)}`);
          audioBytes = Buffer.from(result.audioData ?? []);
          if (audioBytes.length) await instrumentation.onAudio?.(audioBytes);
          resolve(result);
        }).catch(reject);
      }, () => {
        capture({type:'synthesisError'});
        reject(Error('SDK synthesis failed'));
      })),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('SDK timeout; outcome unknown')), timeoutMs); })
    ]);
    const counts = count();
    if (counts.attempts !== 1 || counts.submissions !== 1 || result.reason !== sdk.ResultReason.SynthesizingAudioCompleted) throw Error('SDK synthesis incomplete or extra submission attempted');
    return {bytes:audioBytes, markers, events};
  } catch (error) {
    requestError = error;
    throw error;
  } finally {
    clearTimeout(timer);
    await streamWriteQueue;
    synthesizer.close();
    if (streamWriteError) {
      const captureError = `SDK audio chunk persistence failed: ${String(streamWriteError.message ?? streamWriteError)}`;
      if (requestError) throw Error(`${captureError}; synthesis outcome: ${String(requestError.message ?? requestError)}`);
      throw Error(captureError);
    }
  }
}

async function restRequest(body, key, region, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({
      hostname:`${region}.tts.speech.microsoft.com`, path:'/cognitiveservices/v1', method:'POST',
      agent:false, signal:AbortSignal.timeout(timeoutMs),
      headers:{'Ocp-Apim-Subscription-Key':key, 'Content-Type':'application/ssml+xml',
        'X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm', 'User-Agent':'Hibiki-local-research'}
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(Error(`REST request failed with HTTP ${response.statusCode}`));
        return;
      }
      const chunks = []; let length = 0;
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 29000000) response.destroy(Error('REST audio exceeds safe size'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      response.on('error', () => reject(Error('REST response interrupted; outcome unknown')));
    });
    request.on('error', () => reject(Error('REST request failed or timed out; outcome unknown')));
    request.end(body);
  });
}

async function sdkIntegrity() {
  const file = require.resolve('microsoft-cognitiveservices-speech-sdk/distrib/lib/src/common.speech/SynthesisAdapterBase.js');
  if (digest(await readFile(file)) !== ADAPTER_HASH) throw Error('SDK adapter differs from reviewed 1.53.0 build');
}

async function consumeGrant(store, grant) {
  await mkdir(store, {recursive:true, mode:0o700});
  const file = await open(join(store, `${grant.fingerprint}.consumed`), 'wx', 0o600);
  try {
    const record = {resourceId:RESOURCE_ID, planHash:grant.fingerprint, fingerprint:grant.fingerprint,
      profile:grant.profile, requests:grant.requests, retries:grant.retries, consumedAt:new Date().toISOString()};
    if (grant.matrixFingerprint) record.matrixFingerprint = grant.matrixFingerprint;
    if (grant.stageId) record.stageId = grant.stageId;
    await file.writeFile(JSON.stringify(record, null, 2));
    await file.sync();
  } finally { await file.close(); }
}

async function requireLocalDirectory(path) {
  if (process.platform !== 'win32') throw Error('Live execution requires Windows local-drive verification');
  const resolved = await realpath(path);
  const drive = /^([a-zA-Z]:)\\/.exec(resolved)?.[1];
  if (!drive) throw Error('A local fixed drive is required; network paths are not allowed');
  const script = `$ErrorActionPreference='Stop'; (Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='${drive}'").DriveType`;
  const env = {...process.env};
  delete env.AZURE_SPEECH_KEY;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding:'utf8', timeout:15000, env
  });
  if (result.status !== 0 || result.stdout.trim() !== '3')
    throw Error('Could not verify a local fixed drive for experiment files');
}

export async function run(directory, approval, attestation) {
  if (typeof directory !== 'string' || !directory || approval !== PLAN_HASH ||
      attestation !== ATTESTATION || digest(JSON.stringify(plan())) !== PLAN_HASH)
    throw Error('Exact plan approval and owner key-origin attestation are required');
  const key = process.env.AZURE_SPEECH_KEY;
  if (!key || !key.trim()) throw Error('Speech key must be supplied privately');
  await sdkIntegrity();
  const store = join(homedir(), '.hibiki', 'full-context-synthesis');
  await requireLocalDirectory(dirname(resolve(directory)));
  await mkdir(store, {recursive:true, mode:0o700});
  await requireLocalDirectory(store);
  await consumeGrant(store, {fingerprint:PLAN_HASH, profile:'azure-svetlana-listen-v3', requests:9, retries:0});
  try {
    await runPlan(directory, approval, {
      key, region:'westeurope', now:() => performance.now(), wait:sleep,
      requestRest:restRequest, requestSdk:sdkRequest
    });
  } catch (error) {
    const message = String(error?.message ?? 'Unknown error').split(key).join('[redacted]')
      .replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted-url]');
    throw Error(`Experiment stopped; authorization consumed. Do not retry. ${message}`);
  }
}

async function runPlan(directory, approval, options) {
  const p = plan();
  if (digest(JSON.stringify(p)) !== PLAN_HASH || approval !== PLAN_HASH) throw Error('Exact plan approval fingerprint required');
  await sdkIntegrity();
  const sdk = require('microsoft-cognitiveservices-speech-sdk');
  const {key, region, now, wait, requestRest, requestSdk} = options;
  const base = resolve(directory), privateDir = join(base, 'private'), listeningDir = join(base, 'listening');
  await mkdir(base, {mode:0o700});
  await mkdir(privateDir, {mode:0o700});
  await mkdir(listeningDir, {mode:0o700});
  const labels = ['sample-1', 'sample-2', 'sample-3'];
  for (let i = labels.length - 1; i > 0; i--) {
    const j = randomInt(i + 1); [labels[i], labels[j]] = [labels[j], labels[i]];
  }
  const names = Object.fromEntries(['A','B','C'].map((arm, i) => [arm, labels[i]]));
  await writeNew(join(privateDir, 'mapping.json'), JSON.stringify({names, planHash:PLAN_HASH}, null, 2));
  const bodies = payloads(), data = {}, report = {planHash:PLAN_HASH, arms:{}}, waveform = {};
  let lastStart = -Infinity, requests = 0;
  for (const arm of ['A','B','C']) {
    const parts = [], times = [], started = now(); let markers;
    for (const body of bodies[arm]) {
      if (++requests > 9 || digest(body) !== p.arms[arm].sha256[parts.length])
        throw Error('Request budget or approved payload changed');
      const delay = INTERVAL_MS - (now() - lastStart);
      if (delay > 0) await wait(delay);
      await writeNew(join(privateDir, `${arm}-${parts.length + 1}.attempt`), 'started; do not retry\n');
      lastStart = now();
      let bytes;
      if (arm === 'C') {
        const result = await requestSdk(sdk, body, key, region);
        bytes = result.bytes; markers = result.markers;
      } else bytes = await requestRest(body, key, region, arm === 'A' ? 20000 : 180000);
      times.push(Math.round(now() - lastStart));
      const raw = pcm(bytes);
      if (raw.length / 48000 >= 590) throw Error('Audio near provider limit; possible truncation');
      parts.push(raw);
    }
    const raw = Buffer.concat(parts);
    const ends = []; let offset = 0;
    for (const part of parts) { offset += part.length / 2; ends.push(offset); }
    await writeNew(join(listeningDir, `${names[arm]}-raw.wav`), wav(raw));
    if (arm === 'C') await writeNew(join(privateDir, 'C-markers-unverified.json'), JSON.stringify(markers, null, 2));
    let checkedMarkers = null, markerError = null;
    if (arm === 'C') {
      try { checkedMarkers = validateMarkers(markers, raw.length / 2); }
      catch (error) { markerError = error.message; }
    }
    data[arm] = {ends, markers:checkedMarkers, markerError,
      bookmarkDurationFrames:checkedMarkers ? fixture.utterances.map((u, i) => ({
        id:u.id, frames:checkedMarkers[i * 2 + 1].frame - checkedMarkers[i * 2].frame
      })) : null};
    waveform[names[arm]] = waveformSummary(raw);
    report.arms[arm] = {requestMs:times, totalMs:Math.round(now() - started), ...waveform[names[arm]], markerError};
  }
  await writeNew(join(privateDir, 'measurements.json'), JSON.stringify({data, report}, null, 2));
  await writeNew(join(listeningDir, 'waveform.json'), JSON.stringify(waveform, null, 2));
  const template = Object.fromEntries(labels.map(label => [label, fixture.utterances.map(u => ({id:u.id, start:null, end:null}))]));
  await writeNew(join(listeningDir, 'annotations.template.json'), JSON.stringify(template, null, 2));
  const ratings = Object.fromEntries(labels.map(label => [label, {naturalness:null, intelligibility:null, pronunciation:null, speakerRate:null, transitions:null, complete:null, notes:''}]));
  await writeNew(join(listeningDir, 'ratings.template.json'), JSON.stringify(ratings, null, 2));
  console.log('Raw samples are ready for blind listening and rating. Annotations are only needed for later timing and pause assembly.');
}

async function verifiedMashaBaseline(override) {
  if (override) {
    const raw = pcm(override.wavBytes);
    return {...override, raw, markers:validateMarkers(override.markerRows, raw.length / 2)};
  }
  const base = join(homedir(), 'hibiki-full-context-experiment');
  const mapping = JSON.parse(await readFile(join(base, 'private', 'mapping.json'), 'utf8'));
  const saved = JSON.parse(await readFile(join(base, 'private', 'measurements.json'), 'utf8'));
  const wavBytes = await readFile(join(base, 'listening', 'sample-3-raw.wav'));
  const markersBytes = await readFile(join(base, 'private', 'C-markers-unverified.json'));
  const assembledBytes = await readFile(join(base, 'sdk-exploratory', 'sdk-exploratory.wav'));
  const markerRows = JSON.parse(markersBytes);
  if (mapping.planHash !== MashaBaseline.planHash || mapping.names.C !== 'sample-3' ||
      saved.report.planHash !== MashaBaseline.planHash ||
      digest(wavBytes) !== MashaBaseline.wavSha256 ||
      digest(pcm(wavBytes)) !== MashaBaseline.pcmSha256 ||
      digest(markersBytes) !== MashaBaseline.bookmarksSha256 ||
      digest(assembledBytes) !== MashaBaseline.assembledWavSha256)
    throw Error('Existing Svetlana baseline differs from the approved local artifacts');
  const raw = pcm(wavBytes);
  const markers = validateMarkers(markerRows, raw.length / 2);
  return {base, wavBytes, assembledBytes, raw, markerRows, markers};
}

async function runMashaWithOptions(directory, approval, attestation, options) {
  const p = mashaExperimentPlan(), body = mashaPayload();
  const {fingerprint, ...planCore} = p;
  if (approval !== fingerprint || attestation !== MASHA_ATTESTATION ||
      fingerprint !== MASHA_PLAN_HASH || digest(JSON.stringify(planCore)) !== fingerprint)
    throw Error('Exact Masha experiment approval and key-origin attestation are required');
  if (digest(body) !== p.ssmlSha256) throw Error('Masha SSML differs from its approved plan');
  const baseline = await verifiedMashaBaseline(options.baselineOverride);
  const sdkIntegrityCheck = options.sdkIntegrityCheck ?? sdkIntegrity;
  await sdkIntegrityCheck();
  const base = resolve(directory), parent = await realpath(dirname(base));
  if (base === parent || await exists(base))
    throw Error('Choose a new, non-existing Masha experiment output directory');
  const checkLocal = options.requireLocalDirectory ?? requireLocalDirectory;
  await checkLocal(parent);
  const store = options.store ?? join(homedir(), '.hibiki', 'full-context-synthesis', 'masha-voice');
  await mkdir(store, {recursive:true, mode:0o700});
  await checkLocal(store);
  await consumeGrant(store, {fingerprint:p.fingerprint, profile:p.profile, requests:1, retries:0});
  const listeningDir = join(base, 'listening');
  const privateDir = join(base, 'private');
  const requestPath = join(privateDir, 'masha-request.ssml');
  const evidencePath = join(privateDir, 'masha-provider-evidence.json');
  const validationPath = join(privateDir, 'masha-validation.json');
  const now = options.now ?? (() => performance.now());
  let requestStartedAt = null, started = null, requestMs = null;
  let result = null, rawBytes = null, rawSaved = false, responseReceived = false;
  let phase = 'create-output', evidenceWritten = false;
  const events = [];
  const streamChunks = [];
  const safeError = error => {
    let message = String(error?.message ?? 'Unknown error');
    if (options.key) message = message.split(options.key).join('[redacted]');
    return message.replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted-url]');
  };
  const writeRaw = async bytes => {
    if (rawSaved) return;
    rawBytes = Buffer.from(bytes);
    await writeNew(join(listeningDir, 'masha-raw.wav'), rawBytes);
    rawSaved = true;
  };
  const persistProviderEvidence = async (status, error = null) => {
    if (evidenceWritten) return;
    evidenceWritten = true;
    await writeNew(evidencePath, JSON.stringify({
      fingerprint:p.fingerprint, ssmlSha256:p.ssmlSha256,
      requestStartedAt, requestMs, requests:1, retries:0,
      status, responseReceived, rawAudioSaved:rawSaved,
      rawAudioBytes:rawSaved ? rawBytes.length : 0,
      rawAudioSha256:rawSaved ? digest(rawBytes) : null,
      streamAudioSaved:streamChunks.length > 0,
      streamChunks, events, error
    }, null, 2));
  };
  const saveStreamChunk = async (bytes, index) => {
    const file = `masha-stream-${String(index).padStart(4, '0')}.wav`;
    const data = Buffer.from(bytes);
    await writeNew(join(privateDir, file), data);
    streamChunks.push({index, file, bytes:data.length, sha256:digest(data)});
  };
  try {
    await mkdir(base, {mode:0o700});
    await mkdir(listeningDir, {mode:0o700});
    await mkdir(privateDir, {mode:0o700});
    await writeNew(join(listeningDir, 'baseline-svetlana-raw.wav'), baseline.wavBytes);
    await writeNew(join(listeningDir, 'baseline-svetlana-assembled.wav'), baseline.assembledBytes);
    await writeNew(requestPath, body);
    requestStartedAt = new Date().toISOString();
    started = now();
    phase = 'provider-request';
    try {
      result = await (options.requestSdk ?? sdkRequest)(
        options.sdk ?? require('microsoft-cognitiveservices-speech-sdk'),
        body, options.key, 'westeurope', 180000, {
          onEvent:event => events.push(event),
          onAudio:writeRaw,
          onAudioChunk:saveStreamChunk
        }
      );
      responseReceived = true;
    } finally {
      requestMs = Math.round(now() - started);
    }
    if (!rawSaved) await writeRaw(result.bytes);
    if (events.length === 0) {
      if (Array.isArray(result.events)) events.push(...result.events);
      else if (Array.isArray(result.markers)) events.push(...result.markers.map(marker => ({type:'bookmarkReached', ...marker})));
    }
    await persistProviderEvidence('response-received-before-validation');
    phase = 'parse-audio';
    const raw = pcm(rawBytes);
    phase = 'validate-bookmarks';
    const markers = validateMarkers(result.markers, raw.length / 2);
    const assembled = explore(raw, result.markers);
    await writeNew(join(listeningDir, 'masha-assembled.wav'), assembled.audio);
    await writeNew(join(listeningDir, 'timeline.md'), assembled.timeline);
    await writeNew(validationPath, JSON.stringify({
      fingerprint:p.fingerprint, status:'passed', markerCount:markers.length,
      audioFrames:raw.length / 2, acousticallyValidated:false,
      streamChunkCount:streamChunks.length
    }, null, 2));
    const report = {
      fingerprint:p.fingerprint, requestMs, requests:1, retries:0,
      raw:waveformSummary(raw), bookmarkCount:markers.length,
      baselinePcmSha256:digest(baseline.raw), mashaPcmSha256:digest(raw),
      baselinePlanHash:MashaBaseline.planHash, speechContentUnchanged:true
    };
    await writeNew(join(base, 'measurements.json'), JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    const message = safeError(error);
    if (await exists(requestPath)) {
      if (!evidenceWritten) {
        requestMs ??= started === null ? null : Math.round(now() - started);
        const status = responseReceived
          ? 'response-received-before-validation'
          : 'request-failed-or-outcome-unknown';
        try { await persistProviderEvidence(status, message); }
        catch (captureError) {
          throw Error(`Masha evidence capture failed: ${String(captureError?.message ?? 'Unknown error')}; synthesis outcome: ${message}`);
        }
      }
      if (!await exists(join(privateDir, 'masha-validation.json'))) {
        await writeNew(join(privateDir, 'masha-validation.json'), JSON.stringify({
          fingerprint:MASHA_PLAN_HASH, status:'failed', phase,
          responseReceived, rawAudioSaved:rawSaved,
          streamAudioSaved:streamChunks.length > 0,
          streamChunkCount:streamChunks.length,
          error:message
        }, null, 2));
      }
    }
    throw Error(`Masha experiment stopped; its separate authorization is consumed. Do not retry. ${message}`);
  }
}

async function exists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function runMasha(directory, approval, attestation) {
  const key = process.env.AZURE_SPEECH_KEY;
  if (!key || !key.trim()) throw Error('Speech key must be supplied privately');
  return runMashaWithOptions(directory, approval, attestation, {key});
}

export function simulateMasha(directory, approval, attestation, options) {
  return runMashaWithOptions(directory, approval, attestation, options);
}

function compatibilityAttestation(stageId) {
  return `I-ATTEST-MASHA-COMPAT-${stageId}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`;
}

function validateCompatibilityBookmarks(stageId, markers, frameCount) {
  const expected = ['M3','M6','M9'].includes(stageId) ? ['m3_start', 'm3_end'] : [];
  if (!Array.isArray(markers) || markers.length !== expected.length)
    throw Error('Unexpected compatibility bookmark count');
  let lastFrame = -1;
  return markers.map((marker, index) => {
    if (marker.id !== expected[index] || !Number.isSafeInteger(marker.ticks) || marker.ticks < 0)
      throw Error('Invalid compatibility bookmark sequence');
    const frame = Math.round(marker.ticks * 24000 / 10000000);
    if (frame < lastFrame || frame > frameCount) throw Error('Compatibility bookmark out of order or range');
    lastFrame = frame;
    return {id:marker.id, frame};
  });
}

async function runMashaCompatibilityStageWithOptions(directory, stageId, approval, attestation, options) {
  const matrix = mashaCompatibilityPlan();
  if (matrix.fingerprint !== MASHA_COMPAT_MATRIX_HASH)
    throw Error('Masha compatibility matrix changed; review is required');
  const stageIndex = matrix.stages.findIndex(stage => stage.stage === stageId);
  if (stageIndex < 0) throw Error('Unknown Masha compatibility stage');
  const stage = matrix.stages[stageIndex];
  if (approval !== stage.fingerprint || attestation !== compatibilityAttestation(stageId))
    throw Error('Exact stage fingerprint and owner authorization are required');
  const body = mashaCompatibilityPayloads()[stageId].ssml;
  if (digest(body) !== stage.ssmlSha256) throw Error('Compatibility SSML differs from its approved plan');
  const key = options.key ?? process.env.AZURE_SPEECH_KEY;
  if (!key || !key.trim()) throw Error('Speech key must be supplied privately');
  await (options.sdkIntegrityCheck ?? sdkIntegrity)();

  const base = resolve(directory), parent = await realpath(dirname(base));
  if (base === parent) throw Error('Choose a local experiment directory below its parent');
  const checkLocal = options.requireLocalDirectory ?? requireLocalDirectory;
  await checkLocal(parent);
  const store = options.store ?? join(homedir(), '.hibiki', 'full-context-synthesis',
    'masha-compatibility', matrix.fingerprint);
  await mkdir(store, {recursive:true, mode:0o700});
  await checkLocal(store);

  for (let i = 0; i < stageIndex; i++) {
    const prior = matrix.stages[i];
    if (!await exists(join(store, `${prior.fingerprint}.succeeded`)))
      throw Error(`Stage ${prior.stage} is not validated; sequence is stopped`);
  }
  for (let i = stageIndex + 1; i < matrix.stages.length; i++) {
    if (await exists(join(store, `${matrix.stages[i].fingerprint}.consumed`)))
      throw Error('A later stage was already consumed; sequence order is invalid');
  }
  if (await exists(join(store, `${stage.fingerprint}.consumed`)))
    throw Error(`Stage ${stageId} authorization is already consumed; do not retry`);

  const manifestPath = join(base, 'matrix.json');
  if (stageIndex === 0) {
    if (await exists(base)) throw Error('Choose a new, non-existing matrix output directory');
    await mkdir(base, {mode:0o700});
    await checkLocal(base);
    await writeNew(manifestPath, JSON.stringify({
      matrixFingerprint:matrix.fingerprint, resourceId:matrix.resourceId,
      stageFingerprints:matrix.stageFingerprints, createdAt:new Date().toISOString()
    }, null, 2));
  } else {
    if (!await exists(base)) throw Error('Continue the matrix in its original output directory');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.matrixFingerprint !== matrix.fingerprint ||
        manifest.resourceId !== RESOURCE_ID ||
        JSON.stringify(manifest.stageFingerprints) !== JSON.stringify(matrix.stageFingerprints))
      throw Error('Matrix output directory does not match the approved plan');
  }

  const stageDir = join(base, stageId), privateDir = join(stageDir, 'private');
  const listeningDir = join(stageDir, 'listening');
  if (await exists(stageDir)) throw Error(`Output for ${stageId} already exists; do not overwrite evidence`);
  await consumeGrant(store, {
    fingerprint:stage.fingerprint, profile:`azure-masha-compat-${stageId}`,
    requests:1, retries:0, matrixFingerprint:matrix.fingerprint, stageId
  });

  const requestPath = join(privateDir, `${stageId}-request.ssml`);
  const evidencePath = join(privateDir, `${stageId}-provider-evidence.json`);
  const validationPath = join(privateDir, `${stageId}-validation.json`);
  const rawPath = join(listeningDir, `${stageId}-raw.wav`);
  const now = options.now ?? (() => performance.now());
  const events = [], streamChunks = [];
  let started = null, requestMs = null, requestStartedAt = null;
  let responseReceived = false, rawBytes = null, rawSaved = false, evidenceWritten = false;
  const safeError = error => {
    let message = String(error?.message ?? 'Unknown error');
    message = message.split(key).join('[redacted]');
    return message.replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted-url]');
  };
  const writeRaw = async bytes => {
    if (rawSaved) return;
    rawBytes = Buffer.from(bytes);
    await writeNew(rawPath, rawBytes);
    rawSaved = true;
  };
  const saveStreamChunk = async (bytes, index) => {
    const file = `${stageId}-stream-${String(index).padStart(4, '0')}.wav`;
    const data = Buffer.from(bytes);
    await writeNew(join(privateDir, file), data);
    streamChunks.push({index, file, bytes:data.length, sha256:digest(data)});
  };
  const persistEvidence = async (status, error = null) => {
    if (evidenceWritten) return;
    await writeNew(evidencePath, JSON.stringify({
      matrixFingerprint:matrix.fingerprint, stageId, stageFingerprint:stage.fingerprint,
      resourceId:RESOURCE_ID, ssmlSha256:stage.ssmlSha256,
      requestStartedAt, requestMs, requests:1, retries:0, responseReceived,
      rawAudioSaved:rawSaved, rawAudioBytes:rawSaved ? rawBytes.length : 0,
      rawAudioSha256:rawSaved ? digest(rawBytes) : null,
      streamChunks, events, status, error
    }, null, 2));
    evidenceWritten = true;
  };

  try {
    await mkdir(stageDir, {mode:0o700});
    await mkdir(privateDir, {mode:0o700});
    await mkdir(listeningDir, {mode:0o700});
    await writeNew(requestPath, body);
    await writeNew(join(privateDir, `${stageId}.attempt`), 'started; do not retry\n');
    requestStartedAt = new Date().toISOString();
    started = now();
    try {
      const requestSdk = options.requestSdk ?? sdkRequest;
      const result = await requestSdk(
        options.sdk ?? require('microsoft-cognitiveservices-speech-sdk'),
        body, key, 'westeurope', 180000, {
          captureBookmarks:stage.bookmarkEvents,
          captureWordBoundaries:stage.wordBoundaryEvents,
          captureSentenceBoundaries:stage.sentenceBoundaryEvents,
          onEvent:event => events.push(event),
          onAudio:writeRaw,
          onAudioChunk:saveStreamChunk
        }
      );
      responseReceived = true;
      if (!rawSaved) await writeRaw(result.bytes);
      if (events.length === 0) {
        if (Array.isArray(result.events)) events.push(...result.events);
        else if (Array.isArray(result.markers))
          events.push(...result.markers.map(marker => ({type:'bookmarkReached', ...marker})));
      }
      requestMs = Math.round(now() - started);
      await persistEvidence('response-received-before-validation');
      const raw = pcm(rawBytes);
      const summary = waveformSummary(raw);
      if (raw.length / 48000 >= 590) throw Error('Audio near provider limit; possible truncation');
      const markers = validateCompatibilityBookmarks(stageId, result.markers, raw.length / 2);
      const report = {
        matrixFingerprint:matrix.fingerprint, stageId, stageFingerprint:stage.fingerprint,
        resourceId:RESOURCE_ID, ssmlSha256:stage.ssmlSha256,
        requests:1, retries:0, requestMs, ...summary,
        bookmarkCount:markers.length, bookmarks:markers,
        eventCounts:Object.fromEntries([...new Set(events.map(event => event.type))]
          .map(type => [type, events.filter(event => event.type === type).length]))
      };
      await writeNew(join(privateDir, `${stageId}-measurements.json`), JSON.stringify(report, null, 2));
      await writeNew(validationPath, JSON.stringify({
        matrixFingerprint:matrix.fingerprint, stageFingerprint:stage.fingerprint,
        stageId, status:'passed', rawAudioSaved:true, bookmarkCount:markers.length
      }, null, 2));
      await writeNew(join(store, `${stage.fingerprint}.succeeded`), JSON.stringify({
        matrixFingerprint:matrix.fingerprint, stageId, validatedAt:new Date().toISOString()
      }, null, 2));
      return report;
    } finally {
      if (started !== null) requestMs ??= Math.round(now() - started);
    }
  } catch (error) {
    const message = safeError(error);
    if (await exists(requestPath)) {
      if (!evidenceWritten) {
        const status = responseReceived
          ? 'response-received-before-validation'
          : 'request-failed-or-outcome-unknown';
        try { await persistEvidence(status, message); }
        catch (captureError) {
          throw Error(`Compatibility evidence capture failed: ${String(captureError?.message ?? 'Unknown error')}; stage outcome: ${message}`);
        }
      }
      if (!await exists(validationPath)) {
        await writeNew(validationPath, JSON.stringify({
          matrixFingerprint:matrix.fingerprint, stageFingerprint:stage.fingerprint,
          stageId, status:'failed', responseReceived, rawAudioSaved:rawSaved,
          streamChunkCount:streamChunks.length, error:message
        }, null, 2));
      }
    }
    throw Error(`Masha compatibility stage ${stageId} stopped; authorization consumed. Do not retry. ${message}`);
  }
}

export async function runMashaCompatibilityStage(directory, stageId, approval, attestation) {
  return runMashaCompatibilityStageWithOptions(directory, stageId, approval, attestation, {});
}

export function simulateMashaCompatibilityStage(directory, stageId, approval, attestation, options) {
  return runMashaCompatibilityStageWithOptions(directory, stageId, approval, attestation, options);
}

async function runIndependentStageWithOptions(directory, stageId, approval, attestation, options, config) {
  const plan = config.plan();
  if (plan.fingerprint !== config.planHash || plan.resourceId !== RESOURCE_ID)
    throw Error(`${config.label} plan changed; review is required`);
  const stage = plan.stages.find(item => item.stage === stageId);
  if (!stage || approval !== stage.fingerprint || attestation !== config.attestation(stageId))
    throw Error('Exact independent stage fingerprint and owner authorization are required');
  const body = config.payloads()[stageId].ssml;
  if (digest(body) !== stage.ssmlSha256) throw Error('Independent SSML differs from its approved plan');
  const key = options.key ?? process.env.AZURE_SPEECH_KEY;
  if (!key || !key.trim()) throw Error('Speech key must be supplied privately');
  await (options.sdkIntegrityCheck ?? sdkIntegrity)();
  const base = resolve(directory), parent = await realpath(dirname(base));
  if (base === parent || await exists(base)) throw Error('Choose a new, non-existing local output directory');
  const checkLocal = options.requireLocalDirectory ?? requireLocalDirectory;
  await checkLocal(parent);
  const root = options.storeRoot ?? join(homedir(), '.hibiki', 'full-context-synthesis');
  const store = join(root, config.storeName, plan.fingerprint);
  const original = mashaCompatibilityPlan();
  const originalStore = join(root, 'masha-compatibility', original.fingerprint);
  await mkdir(store, {recursive:true, mode:0o700});
  await checkLocal(store);
  if (config.reserveM5Stage === stageId) {
    await mkdir(originalStore, {recursive:true, mode:0o700});
    await checkLocal(originalStore);
  }
  const m6Plan = mashaIndependentDiagnosticPlan();
  const m6Store = join(root, 'masha-independent', m6Plan.fingerprint);
  await mkdir(m6Store, {recursive:true, mode:0o700});
  await checkLocal(m6Store);
  const lockPath = join(m6Store, 'active.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Independent stage is active or its outcome is unknown; stop and investigate');
    throw error;
  }
  let consumed = false;
  try {
    if (await exists(join(store, `${stage.fingerprint}.consumed`)))
      throw Error(`${stageId} authorization is already consumed; do not retry`);
    const m5 = original.stages.find(item => item.stage === 'M5');
    if (config.reserveM5Stage === stageId && (stage.ssmlSha256 !== m5.ssmlSha256 ||
        stage.bookmarkEvents !== m5.bookmarkEvents ||
        stage.wordBoundaryEvents !== m5.wordBoundaryEvents ||
        stage.sentenceBoundaryEvents !== m5.sentenceBoundaryEvents))
      throw Error('M5/M8 equivalence changed; review is required');
    if (config.reserveM5Stage === stageId && await exists(join(originalStore, `${m5.fingerprint}.consumed`)))
      throw Error('Equivalent M5/M8 authorization already consumed or reserved; do not retry');
    await consumeGrant(store, {fingerprint:stage.fingerprint, profile:`${config.profilePrefix}-${stageId}`,
      requests:1, retries:0, matrixFingerprint:plan.fingerprint, stageId});
    consumed = true;
    if (config.reserveM5Stage === stageId) {
      await consumeGrant(originalStore, {fingerprint:m5.fingerprint,
        profile:'reserved-by-equivalent-independent-M8', requests:1, retries:0,
        matrixFingerprint:original.fingerprint, stageId:'M5'});
    }

    const privateDir = join(base, 'private'), listeningDir = join(base, 'listening');
    const requestPath = join(privateDir, `${stageId}-request.ssml`);
    const evidencePath = join(privateDir, `${stageId}-provider-evidence.json`);
    const validationPath = join(privateDir, `${stageId}-validation.json`);
    const events = [], streamChunks = [];
    const now = options.now ?? (() => performance.now());
    let started = null, requestMs = null, requestStartedAt = null;
    let responseReceived = false, rawBytes = null, rawSaved = false, evidenceWritten = false;
    let waveform = null, waveformError = null;
    const safeError = error => String(error?.message ?? 'Unknown error')
      .split(key).join('[redacted]').replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted-url]');
    const measure = bytes => {
      try { return {waveform:waveformSummary(pcm(bytes)), waveformError:null}; }
      catch (error) { return {waveform:null, waveformError:safeError(error)}; }
    };
    const writeRaw = async bytes => {
      if (rawSaved) return;
      rawBytes = Buffer.from(bytes);
      await writeNew(join(listeningDir, `${stageId}-raw.wav`), rawBytes);
      rawSaved = true;
      ({waveform, waveformError} = measure(rawBytes));
    };
    const saveStreamChunk = async (bytes, index) => {
      const file = `${stageId}-stream-${String(index).padStart(4, '0')}.wav`;
      const data = Buffer.from(bytes);
      await writeNew(join(privateDir, file), data);
      streamChunks.push({index, file, bytes:data.length, sha256:digest(data), ...measure(data)});
    };
    const persistEvidence = async (status, error = null) => {
      if (evidenceWritten) return;
      await writeNew(evidencePath, JSON.stringify({
        planFingerprint:plan.fingerprint, stageId, stageFingerprint:stage.fingerprint,
        resourceId:RESOURCE_ID, ssmlSha256:stage.ssmlSha256, requestStartedAt, requestMs,
        requests:1, retries:0, responseReceived, rawAudioSaved:rawSaved,
        rawAudioBytes:rawSaved ? rawBytes.length : 0, rawAudioSha256:rawSaved ? digest(rawBytes) : null,
        waveform, waveformError, streamChunks, events, status, error
      }, null, 2));
      evidenceWritten = true;
    };
    try {
      await mkdir(base, {mode:0o700});
      await mkdir(privateDir, {mode:0o700});
      await mkdir(listeningDir, {mode:0o700});
      await writeNew(requestPath, body);
      requestStartedAt = new Date().toISOString();
      started = now();
      let result;
      try {
        result = await (options.requestSdk ?? sdkRequest)(
          options.sdk ?? require('microsoft-cognitiveservices-speech-sdk'), body, key, 'westeurope', 180000, {
            captureBookmarks:stage.bookmarkEvents, captureWordBoundaries:stage.wordBoundaryEvents,
            captureSentenceBoundaries:stage.sentenceBoundaryEvents,
            onEvent:event => events.push(event), onAudio:writeRaw, onAudioChunk:saveStreamChunk
          });
        responseReceived = true;
      } finally {
        requestMs = Math.round(now() - started);
      }
      if (!rawSaved) await writeRaw(result.bytes);
      if (events.length === 0 && Array.isArray(result.events)) events.push(...result.events);
      await persistEvidence('response-received-before-validation');
      if (waveformError) throw Error(`Raw audio waveform unavailable: ${waveformError}`);
      if (waveform.durationMs >= 590000) throw Error('Audio near provider limit; possible truncation');
      const bookmarks = validateCompatibilityBookmarks(stageId, result.markers, waveform.frames);
      await writeNew(validationPath, JSON.stringify({
        planFingerprint:plan.fingerprint, stageFingerprint:stage.fingerprint,
        stageId, status:'passed', bookmarks
      }, null, 2));
      return {stageId, requestMs, waveform, bookmarks, evidencePath};
    } catch (error) {
      const message = safeError(error);
      if (await exists(requestPath)) {
        if (!evidenceWritten) await persistEvidence('request-failed-or-outcome-unknown', message);
        await writeNew(validationPath, JSON.stringify({
          stageId, status:'failed', responseReceived, rawAudioSaved:rawSaved,
          streamChunkCount:streamChunks.length, error:message
        }, null, 2));
      }
      throw Error(`${config.label} stage ${stageId} stopped; authorization consumed. Do not retry. ${message}`);
    }
  } catch (error) {
    if (consumed && !String(error.message).includes('authorization consumed'))
      throw Error(`${config.label} stage ${stageId} stopped; authorization consumed. Do not retry. ${String(error.message)}`);
    throw error;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export async function runMashaIndependentStage(directory, stageId, approval, attestation) {
  return runIndependentStageWithOptions(directory, stageId, approval, attestation, {}, {
    plan:mashaIndependentDiagnosticPlan, planHash:MASHA_INDEPENDENT_PLAN_HASH,
    payloads:mashaIndependentDiagnosticPayloads, storeName:'masha-independent',
    profilePrefix:'azure-masha-independent', label:'Independent',
    attestation:id => `I-ATTEST-MASHA-INDEPENDENT-${id}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`,
    reserveM5Stage:'M8'
  });
}

export function simulateMashaIndependentStage(directory, stageId, approval, attestation, options) {
  return runIndependentStageWithOptions(directory, stageId, approval, attestation, options, {
    plan:mashaIndependentDiagnosticPlan, planHash:MASHA_INDEPENDENT_PLAN_HASH,
    payloads:mashaIndependentDiagnosticPayloads, storeName:'masha-independent',
    profilePrefix:'azure-masha-independent', label:'Independent',
    attestation:id => `I-ATTEST-MASHA-INDEPENDENT-${id}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`,
    reserveM5Stage:'M8'
  });
}

export async function runMashaFlashDiagnosticStage(directory, stageId, approval, attestation) {
  return runIndependentStageWithOptions(directory, stageId, approval, attestation, {}, {
    plan:mashaFlashDiagnosticPlan, planHash:MASHA_FLASH_DIAGNOSTIC_PLAN_HASH,
    payloads:mashaFlashDiagnosticPayloads, storeName:'masha-flash-diagnostics',
    profilePrefix:'azure-masha-flash-diagnostic', label:'Flash diagnostic',
    attestation:id => `I-ATTEST-MASHA-FLASH-${id}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`
  });
}

export function simulateMashaFlashDiagnosticStage(directory, stageId, approval, attestation, options) {
  return runIndependentStageWithOptions(directory, stageId, approval, attestation, options, {
    plan:mashaFlashDiagnosticPlan, planHash:MASHA_FLASH_DIAGNOSTIC_PLAN_HASH,
    payloads:mashaFlashDiagnosticPayloads, storeName:'masha-flash-diagnostics',
    profilePrefix:'azure-masha-flash-diagnostic', label:'Flash diagnostic',
    attestation:id => `I-ATTEST-MASHA-FLASH-${id}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`
  });
}

// This offline entry point has no caller-supplied transport and never calls Azure.
export async function simulate(directory, {failAt = 0, invalidMarkers = false, store} = {}) {
  let time = 0, calls = 0;
  const attempts = [];
  const clip = Buffer.alloc(2000, 1), full = Buffer.concat(Array(7).fill(clip));
  const markers = fixture.utterances.flatMap((u, i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 1000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 1000 * 10000000 / 24000)}
  ]);
  const next = (body, transport) => {
    calls++;
    attempts.push({transport, sha256:digest(body), startMs:time});
    if (calls === failAt) throw Error('simulated unknown outcome');
  };
  if (store) await consumeGrant(store, {fingerprint:PLAN_HASH, profile:'azure-svetlana-listen-v3', requests:9, retries:0});
  await runPlan(directory, PLAN_HASH, {
    key:'offline-only', region:'offline-only', now:() => time, wait:async ms => { time += ms; },
    requestRest:async body => { next(body, 'REST'); return wav(calls <= 7 ? clip : full); },
    requestSdk:async (_sdk, body) => { next(body, 'SDK'); return {bytes:wav(full), markers:invalidMarkers ? [] : markers}; }
  });
  return {calls, elapsedMs:time, attempts};
}

function checkAnnotations(rows, frames) {
  if (!Array.isArray(rows) || rows.length !== fixture.utterances.length) throw Error('Seven annotations are required per sample');
  let previous = 0;
  return rows.map((row, i) => {
    if (row.id !== fixture.utterances[i].id || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) ||
        row.start < previous || row.end <= row.start || row.end > frames) throw Error('Invalid ordered annotation frames');
    previous = row.end;
    return row;
  });
}

export async function finalize(directory, annotationFile) {
  const base = resolve(directory), privateDir = join(base, 'private'), listeningDir = join(base, 'listening');
  const {names} = JSON.parse(await readFile(join(privateDir, 'mapping.json'), 'utf8'));
  const saved = JSON.parse(await readFile(join(privateDir, 'measurements.json'), 'utf8'));
  const annotations = JSON.parse(await readFile(annotationFile, 'utf8'));
  const output = {}, ready = [];
  for (const arm of ['A','B','C']) {
    const label = names[arm], raw = pcm(await readFile(join(listeningDir, `${label}-raw.wav`)));
    const rows = checkAnnotations(annotations[label], raw.length / 2);
    const markers = saved.data[arm].markers;
    if (arm === 'C' && !markers) throw Error(`SDK bookmarks unavailable or invalid: ${saved.data.C.markerError}`);
    if (markers && markers.some((m, i) => Math.abs(m.frame - (i % 2 ? rows[Math.floor(i / 2)].end : rows[Math.floor(i / 2)].start)) > 2400))
      throw Error('SDK bookmark differs from independent annotation by more than 100 ms');
    const ends = arm === 'A' ? saved.data.A.ends : arm === 'B' ? rows.map(r => r.end) : markers.filter((_, i) => i % 2).map(m => m.frame);
    const assembled = assemble(raw, ends);
    ready.push({label, audio:assembled.audio});
    const expected = arm === 'A' ? saved.data.A.ends : markers?.filter((_, i) => i % 2).map(m => m.frame);
    const starts = arm === 'A' ? [0, ...saved.data.A.ends.slice(0, -1)] : markers?.filter((_, i) => !(i % 2)).map(m => m.frame);
    output[label] = {insertions:assembled.insertions,
      startErrorFrames:starts ? starts.map((n, i) => n - rows[i].start) : null,
      endErrorFrames:expected ? expected.map((n, i) => n - rows[i].end) : null};
  }
  for (const sample of ready) await writeNew(join(listeningDir, `${sample.label}-ready.wav`), sample.audio);
  await writeNew(join(privateDir, 'timing.json'), JSON.stringify(output, null, 2));
  console.log('Blinded pause-assembled files are ready for separate listening. Timing results are in private.');
}

export async function recordRatings(directory, ratingsFile) {
  const base = resolve(directory), privateDir = join(base, 'private');
  const {names} = JSON.parse(await readFile(join(privateDir, 'mapping.json'), 'utf8'));
  const ratings = JSON.parse(await readFile(ratingsFile, 'utf8'));
  for (const label of Object.values(names)) {
    const row = ratings[label];
    if (!row || !['naturalness','intelligibility','pronunciation','speakerRate','transitions'].every(k => Number.isInteger(row[k]) && row[k] >= 1 && row[k] <= 5) ||
        typeof row.complete !== 'boolean' || typeof row.notes !== 'string') throw Error('Each blinded sample needs ratings 1-5, completeness and notes');
  }
  await writeNew(join(privateDir, 'ratings.json'), JSON.stringify(ratings, null, 2));
  console.log('Blinded raw-sample ratings saved. Keep the mapping private until all blind evaluations are complete.');
}

async function main(args) {
  if (args[0] === 'plan' && args.length === 1) {
    const result = plan(), actualHash = digest(JSON.stringify(result));
    if (actualHash !== PLAN_HASH) throw Error('Experiment plan changed; review is required');
    console.log(JSON.stringify({planHash:actualHash, ...result}, null, 2));
  } else if (args[0] === 'run' && args.length === 4) {
    await run(args[1], args[2], args[3]);
  } else if (args[0] === 'plan-masha' && args.length === 1) {
    const result = mashaExperimentPlan();
    if (result.fingerprint !== MASHA_PLAN_HASH) throw Error('Masha experiment plan changed; review is required');
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'plan-masha-compat' && args.length === 1) {
    const result = mashaCompatibilityPlan();
    if (result.fingerprint !== MASHA_COMPAT_MATRIX_HASH)
      throw Error('Masha compatibility matrix changed; review is required');
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'plan-masha-independent' && args.length === 1) {
    const result = mashaIndependentDiagnosticPlan();
    if (result.fingerprint !== MASHA_INDEPENDENT_PLAN_HASH)
      throw Error('Independent diagnostic plan changed; review is required');
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'plan-masha-flash-diagnostics' && args.length === 1) {
    const result = mashaFlashDiagnosticPlan();
    if (result.fingerprint !== MASHA_FLASH_DIAGNOSTIC_PLAN_HASH)
      throw Error('Flash diagnostic plan changed; review is required');
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'run-masha-independent-stage' && args.length === 5) {
    const result = await runMashaIndependentStage(args[1], args[2], args[3], args[4]);
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'run-masha-flash-diagnostic-stage' && args.length === 5) {
    const result = await runMashaFlashDiagnosticStage(args[1], args[2], args[3], args[4]);
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'run-masha-compat-stage' && args.length === 5) {
    const result = await runMashaCompatibilityStage(args[1], args[2], args[3], args[4]);
    console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'run-masha' && args.length === 4) {
    await runMasha(args[1], args[2], args[3]);
  } else if (args[0] === 'finalize' && args.length === 3) {
    await finalize(args[1], args[2]);
  } else if (args[0] === 'rate' && args.length === 3) {
    await recordRatings(args[1], args[2]);
  } else throw Error('Usage: node harness.mjs plan | plan-masha | plan-masha-compat | plan-masha-independent | plan-masha-flash-diagnostics | run <new-local-directory> <approval-hash> <key-origin-attestation> | run-masha <new-local-directory> <fingerprint> <key-origin-attestation> | run-masha-compat-stage <matrix-directory> <M1|M2|M3|M4|M5> <stage-fingerprint> <stage-specific-authorization> | run-masha-independent-stage <new-directory> <M6|M7|M8> <stage-fingerprint> <stage-specific-authorization> | run-masha-flash-diagnostic-stage <new-directory> <M9|M10|M11> <stage-fingerprint> <stage-specific-authorization> | finalize <directory> <annotations.json> | rate <directory> <ratings.json>');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => {
    let message = String(error?.message ?? 'Unknown error');
    const key = process.env.AZURE_SPEECH_KEY;
    if (key) message = message.split(key).join('[redacted]');
    message = message.replace(/\b(?:https?|wss?):\/\/\S+/gi, '[redacted-url]');
    console.error(message);
    process.exitCode = 1;
  });
}
