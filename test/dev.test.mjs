import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { allowedPreviewPeer, createDevServer, listPreviewEpisodes, validateDevelopmentTargets } from '../scripts/dev.mjs';
import { parseEnvFile } from '../scripts/dev-preview.mjs';

test('Preview config parser preserves values and ignores comments', () => {
  const values = parseEnvFile([
    '# Preview only',
    'VERCEL_ENV=preview',
    'HIBIKI_AUDIO_BUCKET="private-bucket"',
    'DATABASE_URL=\'postgres://preview.invalid/hibiki\'',
    'IGNORED-LINE'
  ].join('\n'));
  assert.equal(values.VERCEL_ENV, 'preview');
  assert.equal(values.HIBIKI_AUDIO_BUCKET, 'private-bucket');
  assert.equal(values.DATABASE_URL, 'postgres://preview.invalid/hibiki');
  assert.equal(values['IGNORED-LINE'], undefined);
});

test('Preview target validation rejects non-development databases and storage', () => {
  const env = {
    DATABASE_URL:'postgresql://test:test@ep-quiet-violet-bgbtdp7z-pooler.c-9.eu-central-1.aws.neon.tech/hibiki',
    AWS_ENDPOINT_URL_S3:'https://br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech',
    HIBIKI_AUDIO_BUCKET:'hibiki-audio'
  };
  assert.doesNotThrow(() => validateDevelopmentTargets(env));
  assert.doesNotThrow(() => validateDevelopmentTargets({
    ...env, DATABASE_URL:env.DATABASE_URL.replace('-pooler.', '.')
  }));
  for (const change of [
    {DATABASE_URL:env.DATABASE_URL.replace('ep-quiet-violet-bgbtdp7z', 'ep-production')},
    {DATABASE_URL:env.DATABASE_URL.replace('/hibiki', '/other')},
    {DATABASE_URL:env.DATABASE_URL.replace('.c-9.', '.c-2.')},
    {DATABASE_URL:env.DATABASE_URL.replace('.neon.tech/', '.neon.tech.attacker.invalid/')},
    {AWS_ENDPOINT_URL_S3:env.AWS_ENDPOINT_URL_S3.replace('br-flat-hat-bgr0jn4f', 'br-production')},
    {AWS_ENDPOINT_URL_S3:env.AWS_ENDPOINT_URL_S3.replace('https:', 'http:')},
    {AWS_ENDPOINT_URL_S3:env.AWS_ENDPOINT_URL_S3.replace('.c-9.', '.c-2.')},
    {AWS_ENDPOINT_URL_S3:env.AWS_ENDPOINT_URL_S3 + '.attacker.invalid'},
    {HIBIKI_AUDIO_BUCKET:'other'}
  ]) assert.throws(() => validateDevelopmentTargets({...env, ...change}), /target/);
});

test('Preview library includes episodes beyond the first catalog page', async () => {
  const episodes = Array.from({length:101}, (_, id) => ({id}));
  const offsets = [];
  const result = await listPreviewEpisodes({
    async list({limit, offset}) {
      offsets.push(offset);
      return episodes.slice(offset, offset + limit);
    }
  });
  assert.deepEqual(result, episodes);
  assert.deepEqual(offsets, [0, 100]);
});

test('Preview listing stops when a catalog never returns a short page', async () => {
  let calls = 0;
  await assert.rejects(listPreviewEpisodes({
    async list() { calls++; return Array(100).fill({}); }
  }), /listing limit/);
  assert.equal(calls, 101);
  const result = await listPreviewEpisodes({
    async list({offset}) { return offset < 10000 ? Array(100).fill({}) : []; }
  });
  assert.equal(result.length, 10000);
});

test('Preview accepts only loopback or peers on the local private subnet', () => {
  const interfaces = {wifi:[{address:'192.168.10.2', netmask:'255.255.255.0', family:'IPv4', internal:false}]};
  assert.equal(allowedPreviewPeer('127.0.0.1', '127.0.0.1', interfaces), true);
  assert.equal(allowedPreviewPeer('::ffff:192.168.10.2', '::ffff:192.168.10.20', interfaces), true);
  assert.equal(allowedPreviewPeer('192.168.10.2', '192.168.11.20', interfaces), false);
  assert.equal(allowedPreviewPeer('192.168.10.2', '8.8.8.8', interfaces), false);
  assert.equal(allowedPreviewPeer('192.168.10.3', '192.168.10.20', interfaces), false);
  assert.equal(allowedPreviewPeer('127.0.0.1', '192.168.10.20', interfaces), false);
});

async function withServer(env, preview, run) {
  const server = createDevServer({env, preview,
    fetchImpl: preview?.fetchImpl,
  });
  // Node's fetch blocks certain ports even when the OS assigns them to a local test server.
  let address;
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    address = server.address();
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/`, {method:'HEAD'});
      if (!response.ok) throw new Error(`Local test server returned ${response.status}`);
      break;
    } catch (error) {
      await new Promise(resolve => server.close(resolve));
      if (error.cause?.message !== 'bad port') throw error;
      address = null;
    }
  }
  if (!address) throw new Error('Unable to allocate a suitable local test port');
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('default local server remains offline mock and read-only', async () => {
  await withServer({}, null, async base => {
    const list = await fetch(base + '/api/library');
    assert.equal(list.status, 200);
    const data = await list.json();
    assert.equal(data.episodes.length, 1);
    assert.equal(data.episodes[0].title.startsWith('LOCAL MOCK'), true);

    const detail = await fetch(base + '/api/library?id=00000000-0000-4000-8000-000000000001');
    assert.equal(detail.status, 200);
    const episode=await detail.json();
    assert.equal(episode.audioUrl, '/mock-audio.wav');
    assert.equal(episode.audio_timeline_revision,episode.active_revision);
    assert.deepEqual(episode.audio_timeline.segments.map(segment=>segment.utteranceId),episode.script.utterances.map(utterance=>utterance.id));
    const range=await fetch(base+'/mock-audio.wav',{headers:{Range:'bytes=10-19'}});
    assert.equal(range.status,206);
    assert.match(range.headers.get('content-range'),/^bytes 10-19\//);
    assert.equal((await range.arrayBuffer()).byteLength,10);
    const invalid=await fetch(base+'/mock-audio.wav',{headers:{Range:'bytes=999999-'}});
    assert.equal(invalid.status,416);

    const artwork = await fetch(base + '/hibiki-artwork.svg');
    assert.equal(artwork.status, 200);
    assert.match(artwork.headers.get('content-type'), /image\/svg\+xml/);

    const write = await fetch(base + '/api/library', {method:'POST'});
    assert.equal(write.status, 405);
  });
});

test('Preview mode lists and proxies only existing read-only data', async () => {
  const episodeId = '11111111-1111-4111-8111-111111111111';
  const preview = {
    async list() { return [{id:episodeId,title:'Preview episode',status:'ready'}]; },
    async get(id) {
      if (id !== episodeId) return null;
      return {id:episodeId,title:'Preview episode',status:'ready',audio_key:'private/audio.wav',script:{utterances:[]}};
    },
    async audioUrl() { return 'https://storage.invalid/private-audio'; },
    fetchImpl: async () => new Response(Uint8Array.from([82,73,70,70]), {
      status:206,
      headers:{'Content-Type':'audio/wav','Content-Range':'bytes 0-3/4','Content-Length':'4','Accept-Ranges':'bytes'}
    })
  };
  await withServer({HIBIKI_PREVIEW_MODE:'preview',VERCEL_ENV:'preview'}, preview, async base => {
    const list = await fetch(base + '/api/library');
    assert.equal(list.status, 200);
    assert.equal((await list.json()).episodes[0].id, episodeId);

    const detail = await fetch(base + '/api/library?id=' + episodeId);
    assert.equal(detail.status, 200);
    const data = await detail.json();
    assert.equal(data.audioUrl, '/api/audio?id=' + episodeId);
    assert.equal('audio_key' in data, false);

    const audio = await fetch(base + '/api/audio?id=' + episodeId, {headers:{Range:'bytes=0-3'}});
    assert.equal(audio.status, 206);
    assert.equal(audio.headers.get('content-range'), 'bytes 0-3/4');

    const missing = await fetch(base + '/api/library?id=22222222-2222-4222-8222-222222222222');
    assert.equal(missing.status, 404);

    const write = await fetch(base + '/api/audio?id=' + episodeId, {method:'DELETE'});
    assert.equal(write.status, 405);
  });
});

test('Preview mode fails clearly when authorization is unavailable', async () => {
  await withServer({HIBIKI_PREVIEW_MODE:'preview',VERCEL_ENV:'preview'}, null, async base => {
    const response = await fetch(base + '/api/library');
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /authorization/i);
  });
});

test('Preview mode rejects DNS rebinding and cross-origin requests', async () => {
  const preview = { async list() { return []; } };
  await withServer({HIBIKI_PREVIEW_MODE:'preview',VERCEL_ENV:'preview'}, preview, async base => {
    for (const headers of [
      {Host:'attacker.invalid'},
      {Origin:'https://attacker.invalid'},
      {'Sec-Fetch-Site':'cross-site'}
    ]) {
      const status = await new Promise((resolve, reject) => {
        get(base + '/api/library', {headers}, response => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
      assert.equal(status, 403, JSON.stringify(headers));
    }
    const response = await fetch(base + '/api/library', {
      headers:{Origin:base, 'Sec-Fetch-Site':'same-origin'}
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  });
});
test('Preview audio streams a requested range before the upstream finishes', async () => {
  const episodeId = '11111111-1111-4111-8111-111111111111';
  let upstream;
  const preview = {
    async get() { return {audio_key:'private/audio.wav'}; },
    async audioUrl() { return 'https://storage.invalid/private-audio'; },
    async fetchImpl(_url, options) {
      assert.equal(options.headers.Range, 'bytes=100-103');
      return new Response(new ReadableStream({
        start(controller) {
          upstream = controller;
          controller.enqueue(Uint8Array.from([1, 2]));
        }
      }), {
        status:206,
        headers:{'Content-Type':'audio/wav','Content-Range':'bytes 100-103/200','Content-Length':'4'}
      });
    }
  };
  await withServer({HIBIKI_PREVIEW_MODE:'preview',VERCEL_ENV:'preview'}, preview, async base => {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 2000);
    try {
      const response = await fetch(base + '/api/audio?id=' + episodeId, {
        headers:{Range:'bytes=100-103'}, signal:abort.signal
      });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-range'), 'bytes 100-103/200');
      const reader = response.body.getReader();
      assert.deepEqual((await reader.read()).value, Uint8Array.from([1, 2]));
      upstream.enqueue(Uint8Array.from([3, 4]));
      upstream.close();
      assert.deepEqual((await reader.read()).value, Uint8Array.from([3, 4]));
      assert.equal((await reader.read()).done, true);
    } finally {
      clearTimeout(timeout);
      abort.abort();
    }
  });
});

test('cancelling playback aborts the upstream audio request', async () => {
  const episodeId = '11111111-1111-4111-8111-111111111111';
  let upstreamAborted;
  const aborted = new Promise(resolve => { upstreamAborted = resolve; });
  const preview = {
    async get() { return {audio_key:'private/audio.wav'}; },
    async audioUrl() { return 'https://storage.invalid/private-audio'; },
    async fetchImpl(_url, options) {
      options.signal.addEventListener('abort', upstreamAborted, {once:true});
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.from([1, 2])); }
      }), {headers:{'Content-Type':'audio/wav'}});
    }
  };
  await withServer({HIBIKI_PREVIEW_MODE:'preview',VERCEL_ENV:'preview'}, preview, async base => {
    const response = await fetch(base + '/api/audio?id=' + episodeId);
    await response.body.cancel();
    let timer;
    try {
      await Promise.race([
        aborted,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Upstream was not aborted')), 2000); })
      ]);
    } finally { clearTimeout(timer); }
  });
});
