import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, payloads, plan, mashaPayload, mashaExperimentPlan, mashaCompatibilityPayloads, mashaCompatibilityPlan, mashaIndependentDiagnosticPayloads, mashaIndependentDiagnosticPlan, mashaFlashDiagnosticPayloads, mashaFlashDiagnosticPlan, MashaBaseline, pcm, wav, assemble, validateMarkers, quietSpans, waveformSummary, oneSubmission } from './experiment.mjs';
import { sdkRequest, run, simulate, simulateMasha, simulateMashaCompatibilityStage, simulateMashaIndependentStage, simulateMashaFlashDiagnosticStage, finalize, recordRatings } from './harness.mjs';
import { explore } from './explore-assembly.mjs';

const require = createRequire(import.meta.url);
const expectedA = [
  'a1cbaffb651aa7f425d39999e12886b3c084ac94e2ec3b771d48c8d291f808bf',
  '4aab47c8d5b21fc9c1fd473823be75bfdbf139c5bc19c2bb0aea0ebb454a9e39',
  '1852828e3f247c1eeea94a28dae4f3a24e07a3876bf43fa508a5268148d419f3',
  '8b1c6808f2061575c4b5eac048b590a6a594fa5e4f9bdbdba31e31e97fc906dc',
  '1bf8ab5d4c5545b5bdb6a3e701b53759aa4ec98aea603675d6b15b63ac661145',
  'bc3111c972b02430eeb090f26e8604357211b1de870e6de8a278e5aa9a446e7c',
  '8b35539494dc5f6cdca1137498a91c1ee4eb0c38effea30a5e12800458ad3ce2'
];

test('exact A/B/C payloads, budgets and selected voices are stable', () => {
  const p = plan(), bodies = payloads();
  assert.equal(p.speechCodePoints, 644);
  assert.equal(p.han, 14);
  assert.deepEqual(p.arms.A.sha256, expectedA);
  assert.deepEqual([p.arms.A.requests, p.arms.A.ssmlCodePoints, p.arms.A.ssmlUtf8Bytes, p.arms.A.conservativeCharacterBudget], [7,1660,2229,1674]);
  assert.equal(bodies.B[0], bodies.C[0]);
  for (const arm of ['B','C']) {
    assert.deepEqual([p.arms[arm].requests, p.arms[arm].ssmlCodePoints, p.arms[arm].ssmlUtf8Bytes, p.arms[arm].conservativeCharacterBudget], [1,1540,2109,1554]);
    assert.equal(p.arms[arm].sha256[0], '9fe94401ae3423b45f989ce0e5bacd79b5850c7e365af417c49663a12ea057fe');
    assert.equal((bodies[arm][0].match(/<bookmark /g) ?? []).length, 14);
    assert.equal((bodies[arm][0].match(/<voice /g) ?? []).length, 7);
    assert.doesNotMatch(bodies[arm][0], /<break/);
  }
});

test('Masha plan changes only Russian voice/style and binds the existing SDK baseline', () => {
  const masha = mashaPayload(), plan = mashaExperimentPlan();
  const restored = masha
    .replace(' xmlns:mstts="http://www.w3.org/2001/mstts"', '')
    .replace(/<voice name="ru-RU-Masha:MAI-Voice-2\.1"><bookmark mark="([^"]+)"\/><mstts:express-as style="encouraging">([\s\S]*?)<\/mstts:express-as><bookmark mark="([^"]+)"\/><\/voice>/g,
      (_match, start, speech, end) => `<voice name="ru-RU-SvetlanaNeural"><bookmark mark="${start}"/>${speech}<bookmark mark="${end}"/></voice>`);
  assert.equal(restored, payloads().C[0]);
  assert.equal((masha.match(/ru-RU-Masha:MAI-Voice-2\.1/g) ?? []).length, 4);
  assert.equal((masha.match(/<bookmark /g) ?? []).length, 14);
  assert.equal((masha.match(/<voice name="ja-JP-NanamiNeural">/g) ?? []).length, 1);
  assert.equal((masha.match(/<voice name="ja-JP-KeitaNeural">/g) ?? []).length, 2);
  assert.deepEqual([plan.requests, plan.retries, plan.ssmlSha256, plan.ssmlUtf16,
    plan.ssmlCodePoints, plan.ssmlUtf8Bytes, plan.conservativeCharacterBudget],
  [1,0,'3e7cef84fccc5ff15c1ee7096d38bf8c001472a8dd556b6922f932d2ef2743ef',1831,1831,2400,1845]);
  assert.deepEqual(plan.baseline, MashaBaseline);
  assert.equal(plan.fingerprint, '747b471b45349675730d4f8971f5a59740b867074f1b0e40920d91c1a70a15cf');
});

test('Masha compatibility matrix holds Russian text constant and fingerprints five bounded requests', () => {
  const bodies = mashaCompatibilityPayloads(), plan = mashaCompatibilityPlan();
  assert.deepEqual(Object.keys(bodies), ['M1','M2','M3','M4','M5']);
  assert.deepEqual([plan.totalMaximumRequests, plan.requestPolicy], [
    5, 'one request per stage; sequential; zero retries; stop on failure'
  ]);
  assert.equal(new Set(['M1','M2','M3','M5'].map(id => bodies[id].spokenText)).size, 1);
  assert.equal(bodies.M4.spokenText, bodies.M2.spokenText + '明日、日本へ行くんです。');
  assert.doesNotMatch(bodies.M1.ssml, /<mstts:express-as|<bookmark/);
  assert.match(bodies.M2.ssml, /<mstts:express-as style="encouraging">/);
  assert.equal((bodies.M3.ssml.match(/<bookmark /g) ?? []).length, 2);
  assert.match(bodies.M3.ssml, /<bookmark mark="m3_start"\/><mstts:express-as/);
  assert.match(bodies.M3.ssml, /<\/mstts:express-as><bookmark mark="m3_end"\/>/);
  assert.equal((bodies.M4.ssml.match(/<voice /g) ?? []).length, 2);
  assert.match(bodies.M5.ssml, /ru-RU-Masha:MAI-Voice-2\.1-Flash/);
  assert.deepEqual(plan.stages.map(stage => [stage.requests, stage.retries, stage.maxConcurrent]), Array(5).fill([1,0,1]));
  assert.equal(new Set(plan.stages.map(stage => stage.fingerprint)).size, 5);
  assert.equal(new Set(plan.stages.map(stage => stage.ssmlSha256)).size, 5);
  assert.deepEqual(plan.stages.map(stage => [
    stage.ssmlSha256, stage.ssmlCodePoints, stage.ssmlUtf8Bytes,
    stage.conservativeCharacterBudget, stage.fingerprint
  ]), [
    ['4ecc4c9f981e652482fb3e742590b548a14613f5d979d2d95a9728cbc6352158',343,480,343,'42969ca6d9fe7790d8089be4147e9102bdebc6a09a17626a2137d47d2c0aaf12'],
    ['7a11ddf4060e05366bb9276a8d8a58054fa73c9df3956486f00159139f3488bb',400,537,400,'d56e192f1f39af4861294caca8a2c260f3ad4bda812dbf23055a93747ee0a387'],
    ['f46ee8cdb283b2396b86bc30032005c96a96e24e8bc9b57372f46000eebf5cf3',452,589,452,'13c104c86488cab593188f8f67a3f064a45f10e28052ad2e2bbdf52d6db168c8'],
    ['f1adc3e076f84247192db8ff67afda17708be4c0a8a10cc0b9674ce78290ee3d',453,614,458,'2962b1a44dacb6ad42a85114cbebecb053c39f69c6096e898bf9cf661fad68b6'],
    ['c958f76047a17a01011e27c4e7b3b48fe325b0ee8a3c3b79f7715fa56f7acf37',406,543,406,'65546f572417a6f2ac2533367e277a416c0f7fdcbef6a7db23dc6f3a126b6a25']
  ]);
  assert.equal(plan.fingerprint, '595bb1511a8562292e04d7eb00373e67db79ffc76c1e15feacf16a3663e1f396');
  assert.deepEqual(plan.stages.map(stage => [stage.bookmarkEvents, stage.wordBoundaryEvents, stage.sentenceBoundaryEvents]), [
    [false,true,true], [false,true,true], [true,true,true], [false,true,true], [false,true,true]
  ]);
});

test('independent Masha diagnostics isolate bookmarks, mixed voices and Flash without changing the original matrix', () => {
  const original = mashaCompatibilityPayloads(), bodies = mashaIndependentDiagnosticPayloads();
  const removeStyle = body => body.replace('<mstts:express-as style="encouraging">', '').replace('</mstts:express-as>', '');
  assert.equal(bodies.M6.ssml, removeStyle(original.M3.ssml));
  assert.equal(bodies.M7.ssml, removeStyle(original.M4.ssml));
  assert.equal(bodies.M8.ssml, original.M5.ssml);
  assert.equal(bodies.M8.ssml.replace('MAI-Voice-2.1-Flash', 'MAI-Voice-2.1'), original.M2.ssml);
  const plan = mashaIndependentDiagnosticPlan();
  assert.equal(plan.originalMatrixFingerprint, '595bb1511a8562292e04d7eb00373e67db79ffc76c1e15feacf16a3663e1f396');
  assert.equal(plan.fingerprint, 'f3e77efa848db0ea9dbbd8815cfa630f8a97a1f231f17ed7884cf65bd0fa3855');
  assert.equal(plan.totalMaximumRequests, 3);
  assert.deepEqual(plan.stages.map(stage => [
    stage.stage, stage.requests, stage.retries, stage.maxConcurrent, stage.bookmarkEvents,
    stage.ssmlSha256, stage.ssmlCodePoints, stage.ssmlUtf8Bytes,
    stage.conservativeCharacterBudget, stage.fingerprint
  ]), [
    ['M6',1,0,1,true,'2a12e0d501da159447eecd243267bcce695bc0906a4d92d7120b8006a70ca2cb',395,532,395,'772319f34d1585bd54ca1245d249da6039dcf6ca8a6c968d3f93174ea4f9576d'],
    ['M7',1,0,1,false,'6c953ce4ec494c1066dcd6f8d5bf31a34d7622a71c4a142e2e731fe87566c0bc',396,557,401,'53768c2fca52fbdda038eb73d2989a65c2d16c51076ef317fb4dc4878d62dd80'],
    ['M8',1,0,1,false,'c958f76047a17a01011e27c4e7b3b48fe325b0ee8a3c3b79f7715fa56f7acf37',406,543,406,'36b46b429f4b6d990ebe272f30a135127242300d50fd15fbcdf5babe6545f81c']
  ]);
  assert.deepEqual(plan.stages.map(stage => [stage.wordBoundaryEvents, stage.sentenceBoundaryEvents]),
    Array(3).fill([true,true]));
});

test('M9–M11 payloads and fingerprints exactly match the approved plan', () => {
  const bodies = mashaFlashDiagnosticPayloads(), plan = mashaFlashDiagnosticPlan();
  assert.deepEqual(Object.keys(bodies), ['M9','M10','M11']);
  assert.equal(plan.fingerprint, '4845cbafb433aa9b2596cd21c6c08701757fe15e620c8559e16e0571ced93be3');
  assert.equal(plan.totalMaximumRequests, 3);
  assert.deepEqual(plan.stages.map(stage => [
    stage.stage, stage.requests, stage.retries, stage.maxConcurrent, stage.bookmarkEvents,
    stage.ssmlSha256, stage.ssmlCodePoints, stage.ssmlUtf16, stage.ssmlUtf8Bytes,
    stage.conservativeCharacterBudget, stage.fingerprint
  ]), [
    ['M9',1,0,1,true,'2c16d661fa1fff46c7486ae5f0a4aee25d515e5189d450dcdf1114a1fdfb434e',458,458,595,458,
      '0b09032e5c3a76c803e9b943bf133989b13d7b0e833084bb6cc0067046c61690'],
    ['M10',1,0,1,false,'ae9ea653977166f5a26bdbe14a101be0da2bf29dec1863e0752c5c8542a732af',459,459,620,464,
      '950c359c2dda94a9d7132029fdc24e781f5f0517c660e9a3f678528b7b613c39'],
    ['M11',1,0,1,false,'a574991c11ab84a2b4fa3a22e17c92d2e3d6c47f0e6911a291ed1f494654cbfd',405,405,542,405,
      'cd18db2b8b4233e74f75e8f3913b20beaff45424053a465847045400eb67c211']
  ]);
  const m8 = mashaIndependentDiagnosticPayloads().M8.ssml;
  assert.equal(bodies.M9.ssml,
    m8.replace('<mstts:express-as style="encouraging">',
      '<bookmark mark="m3_start"/><mstts:express-as style="encouraging">')
      .replace('</mstts:express-as>', '</mstts:express-as><bookmark mark="m3_end"/>'));
  assert.equal(bodies.M10.ssml, m8.replace('</speak>',
    '<voice name="ja-JP-NanamiNeural">明日、日本へ行くんです。</voice></speak>'));
  assert.equal(bodies.M11.ssml, m8.replace('вежливая форма, затем', 'вежливая форма затем'));
  assert.deepEqual(plan.stages.map(stage => [stage.wordBoundaryEvents, stage.sentenceBoundaryEvents]),
    Array(3).fill([true,true]));
});

test('M9 bookmark failure retains evidence and does not block separately authorized M10 or M11', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-flash-independent-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const plan = mashaFlashDiagnosticPlan(), bodies = mashaFlashDiagnosticPayloads();
  const audio = wav(Buffer.alloc(48000, 1)), requests = [];
  const options = {
    key:'offline-secret', storeRoot:join(tmp, 'grants'), sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {}, now:(() => {let n=0; return () => ++n;})(),
    requestSdk:async (_sdk, ssml, _key, region, _timeout, capture) => {
      requests.push(ssml);
      assert.equal(region, 'westeurope');
      assert.equal(capture.captureWordBoundaries, true);
      assert.equal(capture.captureSentenceBoundaries, true);
      capture.onEvent({type:'synthesisStarted', reason:'started'});
      capture.onEvent({type:'wordBoundary', text:'sample', audioOffsetTicks:100});
      await capture.onAudioChunk(audio, 1);
      await capture.onAudio(audio);
      return {bytes:audio, markers:[]};
    }
  };
  const invoke = stage => simulateMashaFlashDiagnosticStage(join(tmp, stage.stage), stage.stage,
    stage.fingerprint, `I-ATTEST-MASHA-FLASH-${stage.stage}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`, options);
  await assert.rejects(simulateMashaFlashDiagnosticStage(join(tmp, 'unauthorized'), 'M9', 'wrong', 'wrong', options),
    /owner authorization/);
  assert.equal(requests.length, 0);
  await assert.rejects(invoke(plan.stages[0]), /Unexpected compatibility bookmark count/);
  const evidence = JSON.parse(await readFile(join(tmp, 'M9', 'private', 'M9-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.waveform.durationMs, 1000);
  assert.equal(evidence.streamChunks[0].waveform.durationMs, 1000);
  assert.deepEqual(evidence.events.map(event => event.type), ['synthesisStarted','wordBoundary']);
  assert.equal(await readFile(join(tmp, 'M9', 'private', 'M9-request.ssml'), 'utf8'), bodies.M9.ssml);
  assert.deepEqual(await readFile(join(tmp, 'M9', 'listening', 'M9-raw.wav')), audio);
  assert.equal((await invoke(plan.stages[1])).stageId, 'M10');
  assert.equal((await invoke(plan.stages[2])).stageId, 'M11');
  await assert.rejects(simulateMashaFlashDiagnosticStage(join(tmp, 'retry'), 'M9',
    plan.stages[0].fingerprint,
    'I-ATTEST-MASHA-FLASH-M9-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options), /already consumed/);
  assert.deepEqual(requests, [bodies.M9.ssml,bodies.M10.ssml,bodies.M11.ssml]);
});

test('Flash plan CLI is offline and rejects a different approved fingerprint', () => {
  const script = fileURLToPath(new URL('./harness.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, 'plan-masha-flash-diagnostics'], {
    cwd:fileURLToPath(new URL('.', import.meta.url)), encoding:'utf8',
    env:{...process.env, AZURE_SPEECH_KEY:''}
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).fingerprint,
    '4845cbafb433aa9b2596cd21c6c08701757fe15e620c8559e16e0571ced93be3');
  assert.doesNotMatch(result.stdout, /Speech key|AZURE_SPEECH_KEY/);
});

test('independent stage failure retains evidence and does not block another authorized stage', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-independent-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const plan = mashaIndependentDiagnosticPlan(), bodies = mashaIndependentDiagnosticPayloads();
  const audio = wav(Buffer.alloc(48000, 1)), requests = [];
  const options = {
    key:'offline-secret', storeRoot:join(tmp, 'grants'), sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {}, now:(() => {let n=0; return () => ++n;})(),
    requestSdk:async (_sdk, ssml, _key, region, _timeout, capture) => {
      requests.push(ssml);
      assert.equal(region, 'westeurope');
      assert.equal(capture.captureWordBoundaries, true);
      assert.equal(capture.captureSentenceBoundaries, true);
      capture.onEvent({type:'wordBoundary', text:'sample', audioOffsetTicks:100});
      await capture.onAudioChunk(audio, 1);
      await capture.onAudio(audio);
      return {bytes:audio, markers:[]};
    }
  };
  const invoke = stage => simulateMashaIndependentStage(join(tmp, stage.stage), stage.stage,
    stage.fingerprint, `I-ATTEST-MASHA-INDEPENDENT-${stage.stage}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`, options);
  await assert.rejects(simulateMashaIndependentStage(join(tmp, 'unauthorized'), 'M6', 'wrong', 'wrong', options),
    /owner authorization/);
  assert.equal(requests.length, 0);
  await assert.rejects(invoke(plan.stages[0]), /Unexpected compatibility bookmark count/);
  const evidence = JSON.parse(await readFile(join(tmp, 'M6', 'private', 'M6-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.waveform.durationMs, 1000);
  assert.equal(evidence.streamChunks[0].waveform.durationMs, 1000);
  assert.deepEqual(evidence.events, [{type:'wordBoundary', text:'sample', audioOffsetTicks:100}]);
  assert.equal(await readFile(join(tmp, 'M6', 'private', 'M6-request.ssml'), 'utf8'), bodies.M6.ssml);
  assert.deepEqual(await readFile(join(tmp, 'M6', 'listening', 'M6-raw.wav')), audio);
  assert.equal((await invoke(plan.stages[1])).stageId, 'M7');
  await assert.rejects(simulateMashaIndependentStage(join(tmp, 'retry'), 'M6', plan.stages[0].fingerprint,
    'I-ATTEST-MASHA-INDEPENDENT-M6-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options), /already consumed/);
  assert.deepEqual(requests, [bodies.M6.ssml, bodies.M7.ssml]);
});

test('M5 and M8 atomically share the original one-shot reservation in both directions', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-equivalent-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const old = mashaCompatibilityPlan(), stage = mashaIndependentDiagnosticPlan().stages[2];
  const audio = wav(Buffer.alloc(48000, 1));
  const options = {key:'offline-secret', storeRoot:join(tmp, 'grants'), sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {}, requestSdk:async () => ({bytes:audio, markers:[]})};
  const oldStore = join(options.storeRoot, 'masha-compatibility', old.fingerprint);
  await mkdir(oldStore, {recursive:true});
  const oldMarker = join(oldStore, `${old.stages[4].fingerprint}.consumed`);
  const attestation = 'I-ATTEST-MASHA-INDEPENDENT-M8-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST';
  await writeFile(oldMarker, 'original M5 consumed');
  await assert.rejects(simulateMashaIndependentStage(join(tmp, 'blocked'), 'M8', stage.fingerprint,
    attestation, options), /already consumed or reserved/);
  assert.equal(await readFile(oldMarker, 'utf8'), 'original M5 consumed');
  await rm(oldMarker);
  await simulateMashaIndependentStage(join(tmp, 'M8'), 'M8', stage.fingerprint, attestation, options);
  const reservation = JSON.parse(await readFile(oldMarker, 'utf8'));
  assert.equal(reservation.profile, 'reserved-by-equivalent-independent-M8');
  const prior = old.stages.slice(0, 4);
  for (const item of prior) await writeFile(join(oldStore, `${item.fingerprint}.succeeded`), '{}');
  const oldOutput = join(tmp, 'original');
  await mkdir(oldOutput);
  await writeFile(join(oldOutput, 'matrix.json'), JSON.stringify({
    matrixFingerprint:old.fingerprint, resourceId:old.resourceId, stageFingerprints:old.stageFingerprints
  }));
  await assert.rejects(simulateMashaCompatibilityStage(oldOutput, 'M5', old.stages[4].fingerprint,
    'I-ATTEST-MASHA-COMPAT-M5-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST',
    {...options, store:oldStore}), /already consumed/);
});

test('independent transport failure retains partial waveform, events and timing', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-independent-failure-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const stage = mashaIndependentDiagnosticPlan().stages[1], audio = wav(Buffer.alloc(4800, 2));
  const options = {key:'offline-secret', storeRoot:join(tmp, 'grants'), sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {}, now:(() => {let n=0; return () => ++n;})(),
    requestSdk:async (_sdk, _body, _key, _region, _timeout, capture) => {
      capture.onEvent({type:'synthesisError'}); await capture.onAudioChunk(audio, 1);
      throw Error('offline-secret simulated transport failure');
    }};
  await assert.rejects(simulateMashaIndependentStage(join(tmp, 'out'), stage.stage, stage.fingerprint,
    'I-ATTEST-MASHA-INDEPENDENT-M7-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options), /Do not retry/);
  const evidence = JSON.parse(await readFile(join(tmp, 'out', 'private', 'M7-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.streamChunks[0].waveform.durationMs, 100);
  assert.deepEqual(evidence.events, [{type:'synthesisError'}]);
  assert.doesNotMatch(JSON.stringify(evidence), /offline-secret/);
});

test('independent stages cannot synthesize concurrently', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-independent-lock-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const stages = mashaIndependentDiagnosticPlan().stages, audio = wav(Buffer.alloc(4800, 1));
  let release, started;
  const running = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let requests = 0;
  const options = {key:'offline-secret', storeRoot:join(tmp, 'grants'), sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {}, requestSdk:async () => {
      requests++; started(); await gate; return {bytes:audio, markers:[]};
    }};
  const invoke = stage => simulateMashaIndependentStage(join(tmp, stage.stage), stage.stage, stage.fingerprint,
    `I-ATTEST-MASHA-INDEPENDENT-${stage.stage}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`, options);
  const first = invoke(stages[1]);
  await running;
  try { await assert.rejects(invoke(stages[2]), /active or its outcome is unknown/); }
  finally { release(); }
  await first;
  assert.equal(requests, 1);
});

test('compatibility stage authorization is enforced inside the runner before side effects', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-compat-auth-'));
  const dir = join(tmp, 'matrix'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  let requests = 0;
  const options = {
    key:'offline-test-key', store, sdkIntegrityCheck:async () => {},
    requireLocalDirectory:async () => {},
    requestSdk:async () => { requests++; throw Error('provider must not be called'); }
  };
  await assert.rejects(simulateMashaCompatibilityStage(dir, 'M1', 'wrong', 'wrong', options),
    /Exact stage fingerprint and owner authorization/);
  await assert.rejects(readdir(dir), {code:'ENOENT'});
  await assert.rejects(readdir(store), {code:'ENOENT'});
  assert.equal(requests, 0);
});

test('compatibility stages run once in order and persist independent consumed grants', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-compat-sequence-'));
  const dir = join(tmp, 'matrix'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  const bodies = mashaCompatibilityPayloads(), matrix = mashaCompatibilityPlan();
  const requests = [];
  let time = 0;
  const audio = wav(Buffer.alloc(24000 * 2, 1));
  const options = {
    key:'offline-test-key', store, now:() => ++time,
    sdkIntegrityCheck:async () => {}, requireLocalDirectory:async () => {},
    requestSdk:async (_sdk, body, key, region, _timeout, capture) => {
      const stageId = matrix.stages[requests.length].stage;
      requests.push({stageId, body, key, region});
      capture.onEvent({type:'synthesisStarted', reason:'started'});
      if (stageId === 'M3') {
        capture.onEvent({type:'bookmarkReached', id:'m3_start', ticks:0});
        capture.onEvent({type:'bookmarkReached', id:'m3_end', ticks:5000000});
      }
      await capture.onAudio(audio);
      return {
        bytes:audio,
        markers:stageId === 'M3'
          ? [{id:'m3_start',ticks:0},{id:'m3_end',ticks:5000000}]
          : []
      };
    }
  };
  for (const stage of matrix.stages) {
    const report = await simulateMashaCompatibilityStage(
      dir, stage.stage, stage.fingerprint,
      `I-ATTEST-MASHA-COMPAT-${stage.stage}-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST`,
      options
    );
    assert.equal(report.stageId, stage.stage);
    assert.equal(report.requests, 1);
    assert.equal(report.retries, 0);
    assert.equal(report.bookmarkCount, stage.stage === 'M3' ? 2 : 0);
    assert.deepEqual(pcm(await readFile(join(dir, stage.stage, 'listening', `${stage.stage}-raw.wav`))), pcm(audio));
    assert.equal(await readFile(join(dir, stage.stage, 'private', `${stage.stage}-request.ssml`), 'utf8'),
      bodies[stage.stage].ssml);
  }
  assert.deepEqual(requests.map(request => request.stageId), ['M1','M2','M3','M4','M5']);
  assert.deepEqual(requests.map(request => request.body), matrix.stages.map(stage => bodies[stage.stage].ssml));
  assert.ok(requests.every(request => request.key === options.key && request.region === 'westeurope'));
  const grantFiles = await readdir(store);
  assert.equal(grantFiles.filter(file => file.endsWith('.consumed')).length, 5);
  assert.equal(grantFiles.filter(file => file.endsWith('.succeeded')).length, 5);
  const m3Evidence = JSON.parse(await readFile(join(dir, 'M3', 'private', 'M3-provider-evidence.json'), 'utf8'));
  assert.equal(m3Evidence.responseReceived, true);
  assert.deepEqual(m3Evidence.events.map(event => event.type),
    ['synthesisStarted','bookmarkReached','bookmarkReached']);
  await assert.rejects(simulateMashaCompatibilityStage(
    dir, 'M1', matrix.stages[0].fingerprint,
    'I-ATTEST-MASHA-COMPAT-M1-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options
  ), /already consumed/);
  assert.equal(requests.length, 5);
});

test('failed compatibility stage retains partial evidence and blocks later stages', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-compat-failure-'));
  const dir = join(tmp, 'matrix'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  const matrix = mashaCompatibilityPlan(), partial = wav(Buffer.alloc(4800 * 2, 2));
  let requests = 0, time = 0;
  const options = {
    key:'offline-test-key', store, now:() => ++time,
    sdkIntegrityCheck:async () => {}, requireLocalDirectory:async () => {},
    requestSdk:async (_sdk, _body, _key, _region, _timeout, capture) => {
      requests++;
      capture.onEvent({type:'bookmarkReached', id:'m3_start', ticks:123});
      await capture.onAudioChunk(partial, 1);
      throw Error('simulated unknown provider outcome');
    }
  };
  await assert.rejects(simulateMashaCompatibilityStage(
    dir, 'M1', matrix.stages[0].fingerprint,
    'I-ATTEST-MASHA-COMPAT-M1-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options
  ), /authorization consumed.*Do not retry/);
  assert.deepEqual(await readFile(join(dir, 'M1', 'private', 'M1-stream-0001.wav')), partial);
  const evidence = JSON.parse(await readFile(join(dir, 'M1', 'private', 'M1-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.status, 'request-failed-or-outcome-unknown');
  assert.equal(evidence.requestMs, 1);
  assert.deepEqual(evidence.events, [{type:'bookmarkReached',id:'m3_start',ticks:123}]);
  await assert.rejects(simulateMashaCompatibilityStage(
    dir, 'M2', matrix.stages[1].fingerprint,
    'I-ATTEST-MASHA-COMPAT-M2-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST', options
  ), /Stage M1 is not validated; sequence is stopped/);
  assert.equal(requests, 1);
});

test('separate Masha grant permits one SDK request and rejects a second run', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-plan-'));
  const dir = join(tmp, 'output'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  const raw = Buffer.alloc(14000 * 2, 1);
  const marks = fixture.utterances.flatMap((u,i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 2000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 2000 * 10000000 / 24000)}
  ]);
  const baselineAssembly = explore(raw, marks);
  const mashaBytes = wav(Buffer.alloc(14000 * 2, 2));
  let requests = 0, body;
  const plan = mashaExperimentPlan();
  const attestation = 'I-ATTEST-MASHA-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN';
  const options = {
    key:'offline-test-key', store, now:(() => {let n=0; return () => ++n;})(),
    sdkIntegrityCheck:async () => {}, requireLocalDirectory:async () => {},
    baselineOverride:{wavBytes:wav(raw), assembledBytes:baselineAssembly.audio, markerRows:marks},
    requestSdk:async (_sdk, ssml, _key, _region, _timeout, capture) => {
      requests++; body=ssml;
      capture.onEvent({type:'bookmarkReached', id:'intro_start', ticks:0});
      await capture.onAudio(mashaBytes);
      return {bytes:mashaBytes, markers:marks};
    }
  };
  const result = await simulateMasha(dir, plan.fingerprint, attestation, options);
  assert.equal(requests, 1);
  assert.equal(body, mashaPayload());
  assert.equal(result.requests, 1);
  assert.equal(result.retries, 0);
  assert.equal(result.bookmarkCount, 14);
  assert.deepEqual(await readFile(join(dir, 'listening', 'baseline-svetlana-raw.wav')), wav(raw));
  assert.deepEqual(await readFile(join(dir, 'listening', 'baseline-svetlana-assembled.wav')), baselineAssembly.audio);
  assert.deepEqual(pcm(await readFile(join(dir, 'listening', 'masha-raw.wav'))), Buffer.alloc(14000 * 2, 2));
  assert.equal(await readFile(join(dir, 'private', 'masha-request.ssml'), 'utf8'), mashaPayload());
  const evidence = JSON.parse(await readFile(join(dir, 'private', 'masha-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.status, 'response-received-before-validation');
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.rawAudioSaved, true);
  assert.deepEqual(evidence.events, [{type:'bookmarkReached', id:'intro_start', ticks:0}]);
  assert.equal(JSON.parse(await readFile(join(dir, 'private', 'masha-validation.json'), 'utf8')).status, 'passed');
  assert.match(await readFile(join(dir, 'listening', 'timeline.md'), 'utf8'), /Acoustically unvalidated/);
  const grantFiles = await readdir(store);
  assert.deepEqual(grantFiles, [`${plan.fingerprint}.consumed`]);
  const grant = JSON.parse(await readFile(join(store, grantFiles[0]), 'utf8'));
  assert.equal(grant.requests, 1);
  assert.equal(grant.retries, 0);
  assert.equal(grant.profile, 'azure-masha-mai-encouraging-v1');
  await assert.rejects(simulateMasha(join(tmp, 'retry'), plan.fingerprint, attestation, options), {code:'EEXIST'});
  assert.equal(requests, 1);
});

test('Masha validation failure preserves raw WAV, exact SSML, events and request timing', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-evidence-'));
  const dir = join(tmp, 'output'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  const raw = Buffer.alloc(14000 * 2, 1);
  const baselineMarks = fixture.utterances.flatMap((u,i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 2000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 2000 * 10000000 / 24000)}
  ]);
  const baselineAssembly = explore(raw, baselineMarks);
  const marks = fixture.utterances.flatMap((u,i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 2000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 2000 * 10000000 / 24000)}
  ]).slice(1);
  const bytes = wav(Buffer.alloc(14000 * 2, 2));
  let time = 10;
  const options = {
    key:'offline-test-key', store, now:() => ++time,
    sdkIntegrityCheck:async () => {}, requireLocalDirectory:async () => {},
    baselineOverride:{wavBytes:wav(raw), assembledBytes:baselineAssembly.audio, markerRows:baselineMarks},
    requestSdk:async (_sdk, _ssml, _key, _region, _timeout, capture) => {
      capture.onEvent({type:'bookmarkReached', id:'intro_start', ticks:123});
      capture.onEvent({type:'wordBoundary', text:'sample', audioOffsetTicks:456,
        durationTicks:789, textOffset:0, wordLength:6, boundaryType:'SentenceBoundary'});
      await capture.onAudio(bytes);
      return {bytes, markers:marks};
    }
  };
  await assert.rejects(simulateMasha(dir, mashaExperimentPlan().fingerprint,
    'I-ATTEST-MASHA-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN', options), /Missing or duplicate bookmarks/);
  assert.deepEqual(await readFile(join(dir, 'listening', 'masha-raw.wav')), bytes);
  assert.equal(await readFile(join(dir, 'private', 'masha-request.ssml'), 'utf8'), mashaPayload());
  const evidence = JSON.parse(await readFile(join(dir, 'private', 'masha-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.status, 'response-received-before-validation');
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.rawAudioSaved, true);
  assert.deepEqual(evidence.events, [
    {type:'bookmarkReached', id:'intro_start', ticks:123},
    {type:'wordBoundary', text:'sample', audioOffsetTicks:456,
      durationTicks:789, textOffset:0, wordLength:6, boundaryType:'SentenceBoundary'}
  ]);
  const validation = JSON.parse(await readFile(join(dir, 'private', 'masha-validation.json'), 'utf8'));
  assert.deepEqual([validation.status, validation.phase, validation.rawAudioSaved], ['failed','validate-bookmarks',true]);
});

test('Masha transport failure preserves partial audio, events, exact SSML and timing', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-masha-transport-evidence-'));
  const dir = join(tmp, 'output'), store = join(tmp, 'grants');
  t.after(async () => { await rm(tmp, {recursive:true, force:true}); });
  const raw = Buffer.alloc(14000 * 2, 1);
  const marks = fixture.utterances.flatMap((u,i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 2000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 2000 * 10000000 / 24000)}
  ]);
  const baselineAssembly = explore(raw, marks);
  const bytes = wav(Buffer.alloc(14000 * 2, 3));
  let time = 20;
  const options = {
    key:'offline-test-key', store, now:() => ++time,
    sdkIntegrityCheck:async () => {}, requireLocalDirectory:async () => {},
    baselineOverride:{wavBytes:wav(raw), assembledBytes:baselineAssembly.audio, markerRows:marks},
    requestSdk:async (_sdk, _ssml, _key, _region, _timeout, capture) => {
      capture.onEvent({type:'bookmarkReached', id:'intro_start', ticks:321});
      await capture.onAudioChunk(bytes, 1);
      throw Error('simulated dropped connection');
    }
  };
  await assert.rejects(simulateMasha(dir, mashaExperimentPlan().fingerprint,
    'I-ATTEST-MASHA-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN', options), /authorization is consumed.*Do not retry/);
  assert.deepEqual(await readFile(join(dir, 'private', 'masha-stream-0001.wav')), bytes);
  await assert.rejects(readFile(join(dir, 'listening', 'masha-raw.wav')), {code:'ENOENT'});
  assert.equal(await readFile(join(dir, 'private', 'masha-request.ssml'), 'utf8'), mashaPayload());
  const evidence = JSON.parse(await readFile(join(dir, 'private', 'masha-provider-evidence.json'), 'utf8'));
  assert.equal(evidence.status, 'request-failed-or-outcome-unknown');
  assert.equal(evidence.responseReceived, false);
  assert.equal(evidence.requestMs, 1);
  assert.equal(evidence.rawAudioSaved, false);
  assert.equal(evidence.streamAudioSaved, true);
  assert.deepEqual(evidence.streamChunks, [{
    index:1, file:'masha-stream-0001.wav', bytes:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')
  }]);
  assert.deepEqual(evidence.events, [{type:'bookmarkReached', id:'intro_start', ticks:321}]);
  const validation = JSON.parse(await readFile(join(dir, 'private', 'masha-validation.json'), 'utf8'));
  assert.deepEqual([validation.status, validation.phase, validation.rawAudioSaved,
    validation.streamAudioSaved, validation.streamChunkCount],
  ['failed','provider-request',false,true,1]);
});

test('sample-exact cue and pauses preserve all input PCM', () => {
  const raw = Buffer.alloc(14000 * 2);
  for (let i = 0; i < raw.length / 2; i++) raw.writeInt16LE(5000, i * 2);
  const ends = [2000,4000,6000,8000,10000,12000,14000];
  const result = assemble(raw, ends);
  assert.deepEqual(result.insertions.map(x => [x.id,x.cueFrames,x.pauseFrames]), [
    ['question',0,19200],['task',1344,144000],['answer',0,19200],['fact',0,19200]
  ]);
  const audio = pcm(result.audio);
  assert.equal(audio.length / 2, 14000 + 1344 + 201600);
  const cueStart = result.insertions[1].at;
  assert.ok(audio.subarray(cueStart * 2, (cueStart + 1344) * 2).some(x => x !== 0));
  assert.ok(audio.subarray((cueStart + 1344) * 2, (cueStart + 1344 + 144000) * 2).every(x => x === 0));
  assert.throws(() => assemble(raw, [1,2]), /end frames/);
  assert.throws(() => assemble(raw, [1,2,3,4,5,6,15000]), /end frame/);
});

test('exploratory bookmark assembly preserves PCM and flags near-splice activity', () => {
  const raw = Buffer.alloc(14000 * 2);
  raw.writeInt16LE(1000, 4000 * 2);
  const marks = fixture.utterances.flatMap((u,i) => [
    {id:`${u.id}_start`, ticks:Math.round(i * 2000 * 10000000 / 24000)},
    {id:`${u.id}_end`, ticks:Math.round((i + 1) * 2000 * 10000000 / 24000)}
  ]);
  // Keep the final bookmark within the sample while leaving analysis windows at insertions.
  const result = explore(raw, marks);
  assert.equal(pcm(result.audio).length / 2, 14000 + 1344 + 201600);
  assert.match(result.timeline, /Acoustically unvalidated/);
  assert.match(result.timeline, /question.*FLAG: activity near splice/);
  assert.match(result.timeline, /task.*No activity flag/);
  assert.throws(() => explore(raw, marks.slice(1)), /bookmarks/);
});

test('marker validation rejects missing, duplicate, reordered and out-of-range events', () => {
  const marks = fixture.utterances.flatMap((u,i) => [{id:`${u.id}_start`,ticks:i*2000000}, {id:`${u.id}_end`,ticks:i*2000000+1000000}]);
  assert.equal(validateMarkers(marks, 40000).length, 14);
  assert.throws(() => validateMarkers(marks.slice(1), 40000));
  assert.throws(() => validateMarkers([...marks.slice(0, 1), marks[0], ...marks.slice(2)], 40000));
  assert.throws(() => validateMarkers(marks, 100));
});

test('WAV parser rejects truncation and quiet detector reports long provider silence', () => {
  const data = Buffer.alloc(24000 * 6 * 2);
  data.writeInt16LE(1000, 0);
  const bytes = wav(data);
  assert.throws(() => pcm(bytes.subarray(0, bytes.length - 2)));
  assert.deepEqual(quietSpans(pcm(bytes)), [{startFrame:480,endFrame:144000}]);
  const summary = waveformSummary(pcm(bytes));
  assert.equal(summary.frames, 144000);
  assert.equal(summary.durationMs, 6000);
  assert.equal(summary.peak, 1000);
  assert.ok(summary.rms > 0);
  assert.equal(summary.clippedFrames, 0);
  assert.deepEqual(summary.quietSpans, [{startFrame:480,endFrame:144000}]);
});

test('SDK guard refuses changed payloads and a second synthesis submission', () => {
  let sends = 0;
  const adapter = {sendSsmlMessage:() => { sends++; }};
  const counts = oneSubmission(adapter, 'approved');
  adapter.sendSsmlMessage(null, 'approved', 'id');
  assert.throws(() => adapter.sendSsmlMessage(null, 'approved', 'id'), /refused/);
  assert.equal(sends, 1);
  assert.deepEqual(counts(), {attempts:2, submissions:1});
  const other = {sendSsmlMessage:() => { throw Error('unexpected'); }};
  oneSubmission(other, 'approved');
  assert.throws(() => other.sendSsmlMessage(null, 'changed', 'id'), /refused/);
});

test('live CLI rejects missing attestation before touching a directory or provider', () => {
  const command = fileURLToPath(new URL('./harness.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [command, 'run', 'not-created', 'irrelevant'], {encoding:'utf8'});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage/);
});

test('direct run rejects missing attestation before any side effects', async () => {
  let calls = 0;
  const dir = join(tmpdir(), `hibiki-denied-${process.pid}-${Date.now()}`);
  const options = {env:{AZURE_SPEECH_KEY:'fake',AZURE_SPEECH_REGION:'westeurope'},
    restRequest:async () => { calls++; }};
  await assert.rejects(run(dir, 'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77', options), /attestation/);
  await assert.rejects(run(dir, 'wrong', 'I-ATTEST-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN'), /approval/);
  await assert.rejects(readdir(dir), {code:'ENOENT'});
  assert.equal(calls, 0);
});

test('one-shot grant is consumed atomically before a failure and cannot be reused in another directory', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-grant-test-')), store = join(tmp, 'grant'), first = join(tmp, 'first');
  t.after(async () => {
    for (const sub of ['private','listening']) {
      const path = join(first, sub);
      for (const file of await readdir(path)) await rm(join(path, file));
      await rmdir(path);
    }
    await rmdir(first);
    for (const file of await readdir(store)) await rm(join(store, file));
    await rmdir(store);
    await rmdir(tmp);
  });
  await assert.rejects(simulate(first, {store, failAt:1}), /unknown outcome/);
  const files = await readdir(store);
  assert.equal(files.length, 1);
  const grant = JSON.parse(await readFile(join(store, files[0]), 'utf8'));
  assert.equal(grant.resourceId, '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts');
  assert.equal(grant.planHash, 'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77');
  assert.equal(grant.requests, 9);
  assert.equal(grant.retries, 0);
  assert.doesNotMatch(JSON.stringify(grant), /offline-only/);
  await assert.rejects(simulate(join(tmp, 'second'), {store}), {code:'EEXIST'});
  await assert.rejects(readdir(join(tmp, 'second')), {code:'ENOENT'});
});

test('direct run consumes its fixed grant before a local failure and refuses reuse', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-direct-grant-'));
  const home = join(tmp, 'home'), output = join(tmp, 'existing');
  await mkdir(home);
  await mkdir(output);
  const env = {...process.env, HOME:home, USERPROFILE:home, AZURE_SPEECH_KEY:'fake-offline-key'};
  const moduleUrl = new URL('./harness.mjs', import.meta.url).href;
  t.after(async () => {
    const store = join(home, '.hibiki', 'full-context-synthesis');
    for (const file of await readdir(store)) await rm(join(store, file));
    await rmdir(store);
    await rmdir(join(home, '.hibiki'));
    await rmdir(home);
    await rmdir(output);
    await rmdir(tmp);
  });
  const homeCheck = spawnSync(process.execPath, ['-e', 'console.log(require("node:os").homedir())'], {env, encoding:'utf8'});
  assert.equal(homeCheck.stdout.trim().toLowerCase(), home.toLowerCase());
  const script = `const cp=require('node:child_process'); cp.spawnSync=()=>({status:0,stdout:'3'});
    require('node:module').syncBuiltinESMExports();
    import(${JSON.stringify(moduleUrl)}).then(m=>m.run(process.argv[1], process.argv[2], process.argv[3]))
    .catch(e=>{console.error(e.message);process.exitCode=1;});`;
  const args = ['-e', script, output, 'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77',
    'I-ATTEST-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN'];
  const first = spawnSync(process.execPath, args, {env, encoding:'utf8'});
  assert.equal(first.status, 1);
  assert.match(first.stderr, /authorization consumed/);
  assert.doesNotMatch(first.stderr, /fake-offline-key/);
  const second = spawnSync(process.execPath, args, {env, encoding:'utf8'});
  assert.equal(second.status, 1);
  assert.match(second.stderr, /EEXIST/);
});

test('concurrent consumers allow at most one simulated run', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-race-test-')), store = join(tmp, 'grant');
  const dirs = [join(tmp, 'one'), join(tmp, 'two')];
  t.after(async () => {
    for (const dir of dirs) {
      try {
        for (const sub of ['private','listening']) {
          for (const file of await readdir(join(dir, sub))) await rm(join(dir, sub, file));
          await rmdir(join(dir, sub));
        }
        await rmdir(dir);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    for (const file of await readdir(store)) await rm(join(store, file));
    await rmdir(store);
    await rmdir(tmp);
  });
  const results = await Promise.allSettled(dirs.map(dir => simulate(dir, {store, failAt:1})));
  assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === 'EEXIST').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected' && /unknown outcome/.test(r.reason.message)).length, 1);
});

test('pinned real SDK does not re-submit SSML after a simulated connection read failure', async () => {
  const actual = require('microsoft-cognitiveservices-speech-sdk');
  const messages = [];
  class OfflineSynthesizer extends actual.SpeechSynthesizer {
    constructor(config, audio) {
      super(config, audio);
      this.internalData.fetchConnection = async () => ({
        send: async message => { messages.push(message.path); },
        read: async () => { throw Error('simulated dropped connection'); }
      });
    }
  }
  const sdk = {...actual, SpeechSynthesizer:OfflineSynthesizer};
  await assert.rejects(sdkRequest(sdk, '<speak/>', 'fake-key', 'westeurope', 30), /timeout/);
  assert.equal(messages.filter(x => x === 'ssml').length, 1);
});

test('pinned SDK sends enabled word and sentence boundary metadata in synthesis context', async () => {
  const actual = require('microsoft-cognitiveservices-speech-sdk'), messages = [];
  class OfflineSynthesizer extends actual.SpeechSynthesizer {
    constructor(config, audio) {
      super(config, audio);
      this.internalData.fetchConnection = async () => ({
        send:async message => messages.push({path:message.path, body:message.textBody}),
        read:async () => { throw Error('offline'); }
      });
    }
  }
  await assert.rejects(sdkRequest({...actual, SpeechSynthesizer:OfflineSynthesizer},
    '<speak/>', 'fake-key', 'westeurope', 100, {
      captureBookmarks:true, captureWordBoundaries:true, captureSentenceBoundaries:true
    }), /timeout/);
  const context = messages.find(message => message.path === 'synthesis.context');
  assert.ok(context);
  const metadata = JSON.parse(context.body).synthesis.audio.metadataOptions;
  assert.equal(String(metadata.wordBoundaryEnabled), 'true');
  assert.equal(String(metadata.punctuationBoundaryEnabled), 'true');
  assert.equal(String(metadata.sentenceBoundaryEnabled), 'true');
  assert.equal(metadata.bookmarkEnabled, true);
  assert.equal(messages.filter(message => message.path === 'ssml').length, 1);
});

test('pinned real SDK stops after a simulated connection setup failure', async () => {
  const actual = require('microsoft-cognitiveservices-speech-sdk');
  let connectionAttempts = 0, submissions = 0;
  class OfflineSynthesizer extends actual.SpeechSynthesizer {
    constructor(config, audio) {
      super(config, audio);
      this.internalData.fetchConnection = async () => { connectionAttempts++; throw Error('offline failure'); };
      this.internalData.sendSsmlMessage = async () => { submissions++; };
    }
  }
  await assert.rejects(sdkRequest({...actual, SpeechSynthesizer:OfflineSynthesizer}, '<speak/>', 'fake-key', 'westeurope', 100));
  assert.equal(connectionAttempts, 1);
  assert.equal(submissions, 0);
});

test('real SDK transport reconnects without resubmitting SSML after a fake WebSocket drop', async () => {
  const sdk = require('microsoft-cognitiveservices-speech-sdk'), original = globalThis.WebSocket;
  let connections = 0;
  const paths = [];
  class FakeSocket {
    constructor() {
      connections++; this.OPEN = 1; this.readyState = 1;
      queueMicrotask(() => this.onopen());
    }
    send(message) {
      const path = typeof message === 'string' ? /^Path:\s*(\S+)\s*$/im.exec(message)?.[1] : null;
      if (path) paths.push({connection:connections, path});
      if (path === 'ssml') {
        queueMicrotask(() => { this.readyState = 3; this.onclose({code:1006, reason:'simulated drop'}); });
      }
    }
    close() {
      this.readyState = 3;
      queueMicrotask(() => this.onclose({code:1000, reason:'closed'}));
    }
  }
  globalThis.WebSocket = FakeSocket;
  try {
    await assert.rejects(sdkRequest(sdk, '<speak/>', 'fake-key', 'westeurope', 1000));
    assert.ok(connections >= 1);
    assert.deepEqual(paths.filter(message => message.path === 'ssml'), [{connection:1, path:'ssml'}]);
  } finally { globalThis.WebSocket = original; }
});

test('SDK event capture is opt-in and preserves bookmark and boundary offsets', async () => {
  const audio = wav(Buffer.alloc(480, 1)), submissions = [], subscriptions = [], properties = [];
  class OfflineSynthesizer {
    constructor() {
      this.internalData = {sendSsmlMessage:async (_connection, ssml) => submissions.push(ssml)};
      this.properties = {setProperty:(name, value) => properties.push([name, value])};
    }
    speakSsmlAsync(ssml, success) {
      void this.internalData.sendSsmlMessage(null, ssml);
      subscriptions.push({bookmark:typeof this.bookmarkReached === 'function', word:typeof this.wordBoundary === 'function'});
      this.synthesisStarted?.(this, {result:{reason:'started'}});
      this.synthesizing?.(this, {result:{reason:'chunk', audioData:audio}});
      this.bookmarkReached?.(this, {text:'m3_start', audioOffset:10});
      this.wordBoundary?.(this, {
        text:'пример', audioOffset:20, duration:30, textOffset:0,
        wordLength:6, boundaryType:'SentenceBoundary'
      });
      this.synthesisCompleted?.(this, {result:{reason:'completed'}});
      success({audioData:audio, reason:'complete'});
    }
    close() {}
  }
  const sdk = {
    SpeechConfig:{fromSubscription:() => ({speechSynthesisOutputFormat:null})},
    SpeechSynthesisOutputFormat:{Riff24Khz16BitMonoPcm:'pcm'},
    PropertyId:{SpeechServiceResponse_RequestSentenceBoundary:'sentence-boundary'},
    SpeechSynthesizer:OfflineSynthesizer,
    ResultReason:{SynthesizingAudioCompleted:'complete'}
  };
  const captured = [], audioChunks = [];
  const result = await sdkRequest(sdk, '<speak/>', 'offline', 'offline', 1000, {
    captureBookmarks:true, captureWordBoundaries:true, captureSentenceBoundaries:true,
    onEvent:event => captured.push(event),
    onAudioChunk:async (bytes, index) => audioChunks.push({bytes, index})
  });
  assert.deepEqual(subscriptions, [{bookmark:true, word:true}]);
  assert.deepEqual(properties, [['sentence-boundary', 'true']]);
  assert.deepEqual(submissions, ['<speak/>']);
  assert.deepEqual(result.markers, [{id:'m3_start', ticks:10}]);
  assert.deepEqual(captured, [
    {type:'synthesisStarted', reason:'started'},
    {type:'synthesizing', index:1, reason:'chunk', audioBytes:audio.length,
      audioSha256:createHash('sha256').update(audio).digest('hex')},
    {type:'bookmarkReached', id:'m3_start', ticks:10},
    {type:'wordBoundary', text:'пример', audioOffsetTicks:20, durationTicks:30,
      textOffset:0, wordLength:6, boundaryType:'SentenceBoundary'},
    {type:'synthesisCompleted', reason:'completed'}
  ]);
  assert.deepEqual(audioChunks, [{bytes:audio,index:1}]);
  assert.deepEqual(result.bytes, audio);
});

test('first provider failure stops the plan and an existing run cannot be resumed', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-stop-test-')), dir = join(tmp, 'run');
  t.after(async () => {
    for (const sub of ['private','listening']) {
      const path = join(dir, sub);
      for (const file of await readdir(path)) await rm(join(path, file));
      await rmdir(path);
    }
    await rmdir(dir);
    await rmdir(tmp);
  });
  await assert.rejects(simulate(dir, {failAt:1}), /unknown outcome/);
  assert.deepEqual((await readdir(join(dir, 'private'))).sort(), ['A-1.attempt','mapping.json']);
  await assert.rejects(simulate(dir));
});

test('mocked nine-request run produces blinded audio, timing and ratings without network calls', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-context-test-')), dir = join(tmp, 'run');
  t.after(async () => {
    for (const sub of ['private','listening']) {
      const path = join(dir, sub);
      for (const file of await readdir(path)) await rm(join(path, file));
      await rmdir(path);
    }
    await rmdir(dir);
    await rmdir(tmp);
  });
  const result = await simulate(dir);
  assert.equal(result.calls, 9);
  assert.equal(result.elapsedMs, 28000);
  assert.deepEqual(result.attempts.map(x => x.transport), [...Array(8).fill('REST'), 'SDK']);
  assert.deepEqual(result.attempts.map(x => x.sha256), [...expectedA, ...plan().arms.B.sha256, ...plan().arms.C.sha256]);
  assert.deepEqual(result.attempts.map(x => x.startMs), Array.from({length:9}, (_, i) => i * 3500));
  const mapping = JSON.parse(await readFile(join(dir, 'private', 'mapping.json'), 'utf8'));
  const waveform = JSON.parse(await readFile(join(dir, 'listening', 'waveform.json'), 'utf8'));
  const ratings = Object.fromEntries(Object.values(mapping.names).map(label => [label,
    {naturalness:4,intelligibility:5,pronunciation:5,speakerRate:4,transitions:4,complete:true,notes:''}]));
  for (const label of Object.values(mapping.names)) {
    assert.equal(waveform[label].frames, 7000);
    assert.equal(pcm(await readFile(join(dir, 'listening', `${label}-raw.wav`))).length / 2, 7000);
  }
  const ratingsPath = join(tmp, 'ratings.json');
  await writeFile(ratingsPath, JSON.stringify(ratings));
  await recordRatings(dir, ratingsPath);
  await rm(ratingsPath);
  const annotations = {};
  for (const label of Object.values(mapping.names))
    annotations[label] = fixture.utterances.map((u,i) => ({id:u.id,start:i*1000,end:(i+1)*1000}));
  const annotationPath = join(tmp, 'annotations.json');
  await writeFile(annotationPath, JSON.stringify(annotations));
  await finalize(dir, annotationPath);
  await rm(annotationPath);
  const timing = JSON.parse(await readFile(join(dir, 'private', 'timing.json'), 'utf8'));
  assert.equal(timing[mapping.names.B].endErrorFrames, null);
  assert.deepEqual(timing[mapping.names.C].endErrorFrames, Array(7).fill(0));
  for (const label of Object.values(mapping.names)) {
    const data = pcm(await readFile(join(dir, 'listening', `${label}-ready.wav`)));
    assert.equal(data.length / 2, 7000 + 1344 + 201600);
  }
  const measurements = JSON.parse(await readFile(join(dir, 'private', 'measurements.json'), 'utf8'));
  assert.deepEqual(measurements.data.C.bookmarkDurationFrames.map(x => x.frames), Array(7).fill(1000));
  await assert.rejects(simulate(dir));
});

test('invalid SDK bookmarks do not block raw listening but prevent later assembly', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'hibiki-markers-test-')), dir = join(tmp, 'run');
  t.after(async () => {
    for (const sub of ['private','listening']) {
      const path = join(dir, sub);
      for (const file of await readdir(path)) await rm(join(path, file));
      await rmdir(path);
    }
    await rm(join(tmp, 'annotations.json'));
    await rmdir(dir);
    await rmdir(tmp);
  });
  await simulate(dir, {invalidMarkers:true});
  const mapping = JSON.parse(await readFile(join(dir, 'private', 'mapping.json'), 'utf8'));
  for (const label of Object.values(mapping.names))
    assert.equal(pcm(await readFile(join(dir, 'listening', `${label}-raw.wav`))).length / 2, 7000);
  const annotations = Object.fromEntries(Object.values(mapping.names).map(label => [label,
    fixture.utterances.map((u,i) => ({id:u.id,start:i*1000,end:(i+1)*1000}))]));
  const path = join(tmp, 'annotations.json');
  await writeFile(path, JSON.stringify(annotations));
  await assert.rejects(finalize(dir, path), /SDK bookmarks unavailable or invalid/);
  assert.ok(!(await readdir(join(dir, 'listening'))).some(name => name.endsWith('-ready.wav')));
});
