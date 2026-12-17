import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createLocalHandler } from '../scripts/local-web.mjs';
import { acquireSpeechLock } from '../scripts/dev-render-queue.mjs';
import { acquireLocalLock, localPaths, readLocalState, writeLocalState } from '../scripts/local-database.mjs';
import {
  assertSourceUnchanged, assertWorkingLibrarySynchronized, sourceConfig, stageAudio
} from '../scripts/local-mirror.mjs';
import { assertNoUnsyncedEpisodes, manifestFingerprint, readSnapshotManifest, snapshotAssetsFromDatabase, verifyAudio } from '../scripts/local-snapshot.mjs';
import { createLocalAudioStore } from '../src/local-storage.mjs';
import { createDevelopmentBackend } from '../src/development-backend.mjs';
import { validateLocalModeEnvironment } from '../scripts/dev-local.mjs';
import { renderSimulatedTts } from '../src/local-tts.mjs';
import { pcmWav, readWav } from '../src/wav.mjs';
import { transcriptAtTime, transcriptTimeline } from '../ui.mjs';
import { setupSingleEpisodeDb } from './fixtures/single-episode-db.mjs';
import { SDK_TRANSPORT } from '../src/azure-sdk-tts.mjs';
import { longRenderPlan } from '../src/long-render-plan.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const digest = 'a'.repeat(64);

function localRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { connection: 'close', ...headers };
    if (body !== undefined) requestHeaders['content-length'] = Buffer.byteLength(body);
    const req = request(url, { method, headers: requestHeaders }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode, headers: res.headers
      })));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function withLocalServer(run,{audioKey=`episodes/${id}/audio.wav`,audioBytes=pcmWav(Buffer.alloc(48000),24000,1)}={}) {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-local-web-'));
  const audioRoot = join(directory, 'audio');
  const store = createLocalAudioStore(audioRoot);
  const key = audioKey;
  const bytes = audioBytes;
  const audioDigest = createHash('sha256').update(bytes).digest('hex');
  await store.put(key, bytes);
  const calls = [];
  let progressReads = 0;
  const backend = {
    mode: 'LOCAL',
    async list() { return { episodes: [], nextOffset: null }; },
    async listCategories() { return []; },
    async get(value) {
      return value === id ? {
        id, title: 'Local lesson', status: 'ready', audio_key: key,
        audio_sha256: audioDigest, duration_ms: 1000
      } : null;
    },
    async getRenderProgress(value) {
      progressReads++;
      return value === id ? {
        id, status: 'running',
        render_progress: { job_id: id, status: 'running', stage: 'synthesizing', completed_fragments: 1, fragment_count: 2 }
      } : null;
    },
    async getDeleted() { return null; },
    audioPath: episode => store.filePath(episode.audio_key),
    async updateMetadata(body) { calls.push(['patch', body]); return { id, title: body.title }; },
    async updateScript(body) { calls.push(['script', body]); return { id, status: 'draft' }; },
    async deleteEpisode(body) { calls.push(['delete', body]); return { id, deleted: true }; },
    async createEpisode(body) { calls.push(['create', body]); return { id, status: 'draft' }; },
    async renderEpisode(body) { calls.push(['render', body]); return { id, status: 'rendering' }; }
  };
  let upstreamCalls = 0;
  let handler;
  const server = createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const address = '192.168.1.20';
  const host = `${address}:${port}`;
  const headers = { host };
  handler = createLocalHandler({
    address, port, backend,
    fetchImpl: async () => { upstreamCalls++; throw new Error('offline mode must not fetch'); }
  });
  try {
    await run({ base: `http://127.0.0.1:${port}`, host, port, headers, calls, audioDigest,
      progressReads: () => progressReads,
      upstreamCalls: () => upstreamCalls });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

test('LOCAL HTTPS enables guarded writes and serves verified local audio ranges', async () => {
  await withLocalServer(async ({ base, host, headers, calls, audioDigest, progressReads, upstreamCalls }) => {
    const listing = await (await localRequest(`${base}/api/library`, { headers })).json();
    assert.equal(listing.mode, 'LOCAL');
    assert.equal(listing.localDevelopment, true);
    const detail = await (await localRequest(`${base}/api/library?id=${id}`, { headers })).json();
    assert.equal(detail.mode, 'LOCAL');
    assert.equal(detail.metadataWritable, true);
    assert.equal(detail.localDevelopment, true);
    assert.equal(detail.audio_key, undefined);
    assert.equal(detail.audioUrl, `/api/audio?id=${id}&sha256=${audioDigest}`);

    const progress = await (await localRequest(`${base}/api/library?id=${id}&progress=1`, { headers })).json();
    assert.deepEqual(progress, {
      id, status: 'running',
      render_progress: { job_id: id, status: 'running', stage: 'synthesizing', completed_fragments: 1, fragment_count: 2 },
      mode: 'LOCAL', localDevelopment: true
    });
    assert.equal(progressReads(), 1);

    const audio = await localRequest(base + detail.audioUrl, {
      headers: { ...headers, range: 'bytes=44-51' }
    });
    assert.equal(audio.status, 206);
    assert.equal(audio.headers.get('content-type'),'audio/wav');
    assert.equal(audio.headers.get('content-range'), 'bytes 44-51/48044');
    assert.equal((await audio.arrayBuffer()).byteLength, 8);
    const invalid = await localRequest(base + detail.audioUrl, {
      headers: { ...headers, range: 'bytes=999999-' }
    });
    assert.equal(invalid.status, 416);
    const head = await localRequest(base + detail.audioUrl, { method: 'HEAD', headers });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), 48044);
    assert.equal(upstreamCalls(), 0);

    const body = JSON.stringify({ id, title: 'Edited locally' });
    assert.equal((await localRequest(base + '/api/library', {
      method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body
    })).status, 403);
    assert.equal((await localRequest(base + '/api/library', {
      method: 'PATCH', headers: { ...headers, origin: 'https://other.example', 'content-type': 'application/json' }, body
    })).status, 403);
    assert.equal((await localRequest(base + '/api/library', {
      method: 'PATCH', headers: { ...headers, origin: `https://${host}`, 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body
    })).status, 403);

    const origin = `https://${host}`;
    const writeHeaders = { ...headers, origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
    assert.equal((await localRequest(base + '/api/library', {
      method: 'PATCH', headers: writeHeaders, body
    })).status, 200);
    assert.equal((await localRequest(base + '/api/library', {
      method: 'POST', headers: writeHeaders,
      body: JSON.stringify({ script: {}, idempotency_key: 'fixture' })
    })).status, 201);
    assert.equal((await localRequest(base + '/api/library', {
      method: 'PUT', headers: writeHeaders,
      body: JSON.stringify({ id, expected_script_token: 'fixture', script: { utterances: [] } })
    })).status, 200);
    assert.equal((await localRequest(base + '/api/render', {
      method: 'POST', headers: writeHeaders, body: JSON.stringify({ id, transport: 'speech-sdk' })
    })).status, 200);
    const deleted = await localRequest(base + '/api/library', {
      method: 'DELETE', headers: writeHeaders,
      body: JSON.stringify({ id, expected_title: 'Local lesson' })
    });
    assert.equal(deleted.status, 200);
    assert.deepEqual(calls.map(call => call[0]), ['patch', 'create', 'script', 'render', 'delete']);
    assert.equal(upstreamCalls(), 0);
  });
});

test('LOCAL serves MP3 audio with its MIME type and preserves byte-range responses',async()=>{
  const bytes=Buffer.from('fake-mp3-object-for-range');
  await withLocalServer(async({base,headers,audioDigest})=>{
    const episode=await(await localRequest(`${base}/api/library?id=${id}`,{headers})).json();
    assert.equal(episode.audio_sha256,audioDigest);
    const audio=await localRequest(base+episode.audioUrl,{headers:{...headers,range:'bytes=0-5'}});
    assert.equal(audio.status,206);
    assert.equal(audio.headers.get('content-type'),'audio/mpeg');
    assert.equal(audio.headers.get('content-range'),`bytes 0-5/${bytes.length}`);
    assert.equal((await audio.arrayBuffer()).byteLength,6);
  },{audioKey:`episodes/${id}/audio.mp3`,audioBytes:bytes});
});

test('external top-level navigation opens only the LOCAL entry page', async () => {
  await withLocalServer(async ({ base, headers, calls }) => {
    const navigation = {
      ...headers, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document'
    };
    const page = await localRequest(base + '/?from=link', { headers: navigation });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.match(await page.text(), /class="environment">LOCAL<\/span>/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal((await localRequest(base + '/', { headers: { ...navigation, 'sec-fetch-site': 'same-site' } })).status, 200);
    assert.equal((await localRequest(base + '/api/library', { headers: navigation })).status, 403);
    assert.equal((await localRequest(base + '/', { headers: { ...navigation, 'sec-fetch-dest': 'iframe' } })).status, 403);
    assert.equal((await localRequest(base + '/', { headers: { ...navigation, 'sec-fetch-mode': 'cors' } })).status, 403);
    assert.equal((await localRequest(base + '/', { headers: { ...navigation, host: 'attacker.example' } })).status, 403);
    assert.equal((await localRequest(base + '/', { headers: { ...navigation, origin: 'https://attacker.example' } })).status, 200);
    assert.equal((await localRequest(base + '/', { method: 'POST', headers: navigation })).status, 403);
    assert.deepEqual(calls, []);
  });
});

test('loopback local URL accepts writes only with its own origin', async () => {
  await withLocalServer(async ({ base, port, calls }) => {
    const origin = `https://127.0.0.1:${port}`;
    const response = await localRequest(base + '/api/library', {
      method: 'PATCH',
      headers: { host: `127.0.0.1:${port}`, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ id, title: 'Loopback edit' })
    });

    test('LOCAL backend reports unavailable Azure Speech instead of simulating audio', async () => {
      let queries = 0;
      const backend = createDevelopmentBackend(() => { queries++; return Promise.resolve([]); }, {
        mode: 'LOCAL',
        store: { async put() {}, async get() {}, async delete() {} },
        env: {}
      });

      test('LOCAL environment allows only local data settings and optional Azure Speech', () => {
        assert.doesNotThrow(() => validateLocalModeEnvironment({
          HIBIKI_MODE: 'LOCAL', AZURE_SPEECH_KEY: 'fixture', AZURE_SPEECH_REGION: 'westeurope'
        }));
        assert.throws(() => validateLocalModeEnvironment({ HIBIKI_MODE: 'MOCK' }), /selected explicitly/);
        assert.throws(() => validateLocalModeEnvironment({
          HIBIKI_MODE: 'LOCAL', DATABASE_URL: 'postgresql://fixture@database.invalid/hibiki'
        }), /refuses cloud credentials/);
        assert.throws(() => validateLocalModeEnvironment({ HIBIKI_MODE: 'LOCAL', VERCEL_ENV: 'preview' }),
          /refuses cloud credentials/);
      });

      test('LOCAL and CLOUD render workers serialize Azure access with the shared lock', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hibiki-render-lock-'));
        const lockPath = join(directory, 'azure-render.lock');
        try {
          const releaseFirst = await acquireSpeechLock(lockPath);
          let secondAcquired = false;
          const second = acquireSpeechLock(lockPath).then(release => {
            secondAcquired = true;
            return release;
          });
          await new Promise(resolve => setTimeout(resolve, 40));
          assert.equal(secondAcquired, false);
          await releaseFirst();
          const releaseSecond = await second;
          assert.equal(secondAcquired, true);
          await releaseSecond();

          await mkdir(lockPath);
          const recovering = acquireSpeechLock(lockPath);
          await new Promise(resolve => setTimeout(resolve, 30));
          const fixtureToken = randomUUID();
          const fixturePath = join(lockPath, `${fixtureToken}.json`);
          await writeFile(fixturePath, JSON.stringify({ pid: process.pid, token: fixtureToken }));
          await new Promise(resolve => setTimeout(resolve, 10));
          await rm(fixturePath);
          await rmdir(lockPath);
          const releaseRecovered = await recovering;
          await releaseRecovered();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      });

      test('stale lock cleanup cannot remove a replacement Azure Speech owner', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hibiki-render-race-'));
        const lockPath = join(directory, 'azure-render.lock');
        const staleToken = randomUUID();
        const replacementToken = randomUUID();
        const stalePid = 1;
        const replacementPath = join(lockPath, `${replacementToken}.json`);
        const originalKill = process.kill;
        let replaced = false;
        let waiting;
        try {
          await mkdir(lockPath);
          await writeFile(join(lockPath, `${staleToken}.json`), JSON.stringify({
            pid: stalePid, token: staleToken
          }));
          process.kill = (pid, signal) => {
            if (pid === stalePid && !replaced) {
              renameSync(lockPath, join(directory, 'stale-lock'));
              mkdirSync(lockPath);
              writeFileSync(replacementPath, JSON.stringify({
                pid: process.pid, token: replacementToken
              }));
              replaced = true;
              throw Object.assign(new Error('Process no longer exists'), { code: 'ESRCH' });
            }
            return originalKill(pid, signal);
          };

          let acquired = false;
          waiting = acquireSpeechLock(lockPath).then(release => {
            acquired = true;
            return release;
          });
          await new Promise(resolve => setTimeout(resolve, 300));
          assert.equal(replaced, true);
          assert.equal(acquired, false);
          assert.equal(JSON.parse(await readFile(replacementPath, 'utf8')).token, replacementToken);
        } finally {
          process.kill = originalKill;
          try { await rm(replacementPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          try { await rmdir(lockPath); } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error; }
          if (waiting) await (await waiting)();
          await rm(directory, { recursive: true, force: true });
        }
      });

      test('stale Azure Speech locks are reclaimed before rendering', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hibiki-render-stale-'));
        const lockPath = join(directory, 'azure-render.lock');
        const staleToken = randomUUID();
        const stalePid = 1;
        const originalKill = process.kill;
        try {
          await mkdir(lockPath);
          await writeFile(join(lockPath, `${staleToken}.json`), JSON.stringify({
            pid: stalePid, token: staleToken
          }));
          process.kill = (pid, signal) => {
            if (pid === stalePid)
              throw Object.assign(new Error('Process no longer exists'), { code: 'ESRCH' });
            return originalKill(pid, signal);
          };

          const release = await acquireSpeechLock(lockPath);
          const names = await readdir(lockPath);
          assert.equal(names.length, 1);
          const owner = JSON.parse(await readFile(join(lockPath, names[0]), 'utf8'));
          assert.equal(owner.pid, process.pid);
          assert.notEqual(owner.token, staleToken);
          await release();
        } finally {
          process.kill = originalKill;
          await rm(directory, { recursive: true, force: true });
        }
      });
      await assert.rejects(backend.renderEpisode({ id }), /Azure Speech is unavailable/);
      assert.equal(queries, 0);
    });

    test('LOCAL script edits report lifecycle conflicts as HTTP conflicts', async () => {
      const backend = createDevelopmentBackend(() => Promise.resolve([]), {
        mode: 'LOCAL',
        store: { async put() {}, async get() {}, async delete() {} },
        env: {}
      });
      await assert.rejects(backend.updateScript({
        id, expected_script_token: id,
        script: {
          version: 1, title: 'Fixture', categories: [],
          utterances: [{ id: 'line', locale: 'ja-JP', text: '今日はいい天気ですね。' }]
        }
      }), error => error.status === 409);
    });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
  });
});

test('local audio storage keeps mutable work separate from the verified cache', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-local-store-'));
  try {
    const key = 'private/remote/object.wav';
    const bytes = pcmWav(Buffer.alloc(48000), 24000, 1);
    const verified = createLocalAudioStore(join(directory, 'verified'));
    const working = createLocalAudioStore(join(directory, 'working'));
    await verified.put(key, bytes);
    await working.put(key, bytes);
    assert.doesNotMatch(working.filePath(key), /private|remote|object/);
    await working.delete(key);
    assert.deepEqual(await verified.get(key), bytes);
    await assert.rejects(working.get(key), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('simulated TTS returns valid local-only WAV audio', async () => {
  const script = { utterances: [
    { id: 'cue', expectedAnswerId: 'answer', pauseAfterMs: 100, responseCueBeforePause: true },
    { id: 'answer', pauseAfterMs: 200 },
    { id: 'next' }
  ] };
  const output = await renderSimulatedTts(script);
  const wav = readWav(output.bytes);
  assert.equal(wav.channels, 1);
  assert.equal(wav.rate, 24000);
  assert.equal(output.durationMs, 1556);
  assert.deepEqual(output.warnings, ['simulated_tts']);
  const episode = {
    id, status: 'ready', audioUrl: '/local-audio',
    audio_sha256: output.timeline.audioSha256,
    script, audio_timeline: output.timeline
  };
  const timeline = transcriptTimeline(episode);
  assert.equal(timeline.answerSpans.length, 1);
  assert.equal(transcriptAtTime(timeline, timeline.segments[0].startFrame / 24000), 'cue');
  assert.equal(transcriptAtTime(timeline, timeline.segments[1].startFrame / 24000), 'answer');
  assert.equal(timeline.segments[0].endFrame - timeline.segments[0].speechEndFrame, 3744);
});

test('DEV refresh requires the dedicated direct read-only role connection', () => {
  const env = {
    AWS_ENDPOINT_URL_S3: 'https://br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech',
    HIBIKI_AUDIO_BUCKET: 'hibiki-audio'
  };
  const direct = 'postgresql://hibiki_copilot_reader:fixture@ep-quiet-violet-bgbtdp7z.c-9.eu-central-1.aws.neon.tech/hibiki?sslmode=require';
  assert.equal(sourceConfig({ ...env, HIBIKI_READONLY_DATABASE_URL: direct }).user, 'hibiki_copilot_reader');
  assert.throws(() => sourceConfig(env), /HIBIKI_READONLY_DATABASE_URL/);
  assert.throws(() => sourceConfig({
    ...env, HIBIKI_READONLY_DATABASE_URL:
      direct.replace('hibiki_copilot_reader', 'hibiki_owner')
  }), /requires the hibiki_copilot_reader role/);
  assert.throws(() => sourceConfig({
    ...env, HIBIKI_READONLY_DATABASE_URL:
      direct.replace('.c-9.eu-central-1', '-pooler.c-9.eu-central-1')
  }), /direct, non-pooled/);
});

test('DEV refresh gives audio downloads a bounded bulk-transfer timeout', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-local-refresh-audio-'));
  const bytes = pcmWav(Buffer.alloc(48000), 24000, 1);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asset = { key: 'synthetic/audio.wav', keyHash: 'synthetic-audio', sha256, durationMs: 1000 };
  let request;
  try {
    const stats = await stageAudio([asset], null, join(directory, 'snapshot'), join(directory, 'working'), {}, {
      async get(key, options) {
        request = { key, options };
        return bytes;
      }
    });
    assert.equal(request.key, asset.key);
    assert.equal(request.options.timeoutMs, 5 * 60 * 1000);
    assert.deepEqual(stats, { downloadedAssets: 1, reusedAssets: 0, downloadedBytes: bytes.length });
    assert.deepEqual(await readFile(join(directory, 'working', 'audio', 'synthetic-audio.bin')), bytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('snapshot fingerprints detect source changes and audio inventories are validated', async () => {
  const before = { episodes: [{ id, title: 'Lesson' }], jobs: [] };
  assert.doesNotThrow(() => assertSourceUnchanged(before, structuredClone(before)));
  assert.throws(() => assertSourceUnchanged(before, {
    episodes: [{ id, title: 'Edited during refresh' }], jobs: []
  }), /changed during refresh/);
  assert.notEqual(manifestFingerprint(before), manifestFingerprint({ episodes: [], jobs: [] }));

  const row = {
    id, status: 'ready', audio_key: 'episodes/audio.wav',
    audio_sha256: digest, duration_ms: 1000,
    audio_timeline: { audioSha256: digest }
  };
  assert.equal(snapshotAssetsFromDatabase({ episodes: [row], jobs: [] }).length, 1);
  assert.throws(() => snapshotAssetsFromDatabase({
    episodes: [{ ...row, audio_timeline: { audioSha256: 'b'.repeat(64) } }], jobs: []
  }), /timeline checksum/);
  await assert.rejects(verifyAudio(Buffer.alloc(44), {
    sha256: digest, durationMs: 1000
  }), /checksum/);
});

test('refresh and reset guard unsynchronized local episode IDs', () => {
  const baseline = { episodes: [{ id }], jobs: [] };
  const snapshot = { fingerprint: manifestFingerprint(baseline), episodeIds: [id] };
  assert.doesNotThrow(() => assertNoUnsyncedEpisodes(baseline, snapshot));
  assert.throws(() => assertNoUnsyncedEpisodes({
    episodes: [{ id }, { id: '11111111-1111-4111-8111-111111111111' }], jobs: []
  }, snapshot), /back up or explicitly delete 1 unsynchronized episode/);
  assert.throws(() => assertNoUnsyncedEpisodes({
    episodes: [{ id: '11111111-1111-4111-8111-111111111111' }], jobs: []
  }, { fingerprint: manifestFingerprint(baseline) }), /predates authoring protection/);
});

test('local refresh reads the verified snapshot before protecting unsynchronized episode IDs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-refresh-baseline-'));
  const snapshotId = 'a'.repeat(32);
  const workingId = 'b'.repeat(32);
  const snapshots = join(directory, 'snapshots');
  const snapshot = join(snapshots, snapshotId);
  const baseline = { episodes: [{ id, title: 'Snapshot lesson' }], jobs: [] };
  await mkdir(snapshot, { recursive: true });
  await writeFile(join(snapshot, 'manifest.json'), JSON.stringify({
    version: 1,
    fingerprint: manifestFingerprint(baseline),
    episodeIds: [id],
    assets: []
  }));
  let databaseName;
  try {
    await assert.rejects(assertWorkingLibrarySynchronized(
      { snapshots },
      { snapshotId, workingId },
      async name => {
        databaseName = name;
        return { episodes: [...baseline.episodes, { id: '00000000-0000-4000-8000-000000000002' }], jobs: [] };
      }
    ), /unsynchronized episode/);
    assert.equal(databaseName, `hibiki_work_${workingId}`);

    await assert.doesNotReject(assertWorkingLibrarySynchronized(
      { snapshots },
      { snapshotId, workingId },
      async () => baseline
    ));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const mode of ['LOCAL', 'CLOUD']) {
  test(`${mode} regular rendering queues the Speech SDK timeline pipeline`, async () => {
    const { db, sql, store } = await setupSingleEpisodeDb();
    try {
      const started = [];
      const script = {
        version: 1,
        title: 'Short speech pipeline check',
        categories: ['Temporary'],
        utterances: [
          { id: 'japanese-nanami', locale: 'ja-JP', text: '今日はいい天気ですね。', pauseAfterMs: 250 },
          { id: 'russian-svetlana', locale: 'ru-RU', text: 'Да, в такую погоду приятно гулять.', pauseAfterMs: 400 },
          { id: 'japanese-keita', locale: 'ja-JP', text: '散歩に行きましょう。', voice: 'speaker-b' }
        ]
      };
      const audioStore = store();
      if (mode === 'CLOUD') audioStore.url = async () => 'https://audio.invalid';
      const backend = createDevelopmentBackend(sql, {
        mode,
        store: audioStore,
        env: {
          HIBIKI_WEB_ORIGIN: 'https://hibiki.local',
          AZURE_SPEECH_KEY: 'test-only',
          AZURE_SPEECH_REGION: 'westeurope'
        },
        startLongRender: async (...args) => { started.push(args); }
      });
      const episode = await backend.createEpisode({ script, idempotency_key: `sdk-${mode.toLowerCase()}` });
      const result = await backend.renderEpisode({ id: episode.id });
      const [job] = await sql`SELECT transport, fragment_count, batch_count
        FROM render_jobs WHERE episode_id=${episode.id}::uuid`;
      const plan = longRenderPlan(script, SDK_TRANSPORT);

      assert.equal(result.status, 'queued');
      assert.equal(job.transport, SDK_TRANSPORT);
      assert.deepEqual(started, [[episode.id, result.job_id, 1]]);
      assert.deepEqual(plan.voices, [
        'ja-JP-NanamiNeural', 'ru-RU-SvetlanaNeural', 'ja-JP-KeitaNeural'
      ]);
      assert.equal(plan.pauseMs, 650);
      assert.equal(plan.timeline.sampleRate, 24000);
      assert.equal(plan.assemblyPlan.length, script.utterances.length);
      assert.equal(job.fragment_count, plan.requests);
      assert.equal(job.batch_count, plan.batches);
      await assert.rejects(backend.renderEpisode({ id: episode.id, transport: 'rest' }),
        /requires the Speech SDK transport/);
    } finally {
      await db.close();
    }
  });
}

test('local reset reads only local snapshot inputs and operation lock excludes concurrent work', async () => {
  const source = await readFile(new URL('../scripts/local-reset.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@neondatabase|audioStorage|AWS_ENDPOINT_URL_S3/);
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-local-lock-'));
  const paths = localPaths({ LOCALAPPDATA: directory });
  try {
    const release = await acquireLocalLock(paths, 'test');
    await assert.rejects(acquireLocalLock(paths, 'second operation'), /already in progress/);
    await release();
    const next = await acquireLocalLock(paths, 'next');
    await next();

    const state = { version: 1, snapshotId: 'a'.repeat(32), workingId: 'b'.repeat(32) };
    await writeLocalState(paths, state);
    assert.deepEqual(await readLocalState(paths), state);
    const updated = { ...state, workingId: 'c'.repeat(32) };
    await writeLocalState(paths, updated);
    assert.deepEqual(await readLocalState(paths), updated);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('verified snapshot manifest rejects invalid or tampered entries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-local-snapshot-'));
  try {
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      version: 1, fingerprint: digest,
      assets: [{ keyHash: digest, sha256: digest, durationMs: 1000 }]
    }));
    assert.equal((await readSnapshotManifest(directory)).assets.length, 1);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      version: 1, fingerprint: digest,
      assets: [{ keyHash: 'invalid', sha256: digest, durationMs: 1000 }]
    }));
    await assert.rejects(readSnapshotManifest(directory), /audio manifest is invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
