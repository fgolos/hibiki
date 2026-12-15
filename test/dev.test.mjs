import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevServer } from '../scripts/dev.mjs';

async function withServer(run) {
  const server = createDevServer();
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

test('default local server stays offline, read-only, and serves only its mock episode', async () => {
  await withServer(async base => {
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

    const unavailable = await fetch(base + '/api/library?id=11111111-1111-4111-8111-111111111111');
    assert.equal(unavailable.status, 404);
    const previewAudio = await fetch(base + '/api/audio?id=11111111-1111-4111-8111-111111111111');
    assert.equal(previewAudio.status, 404);

    const range=await fetch(base+'/mock-audio.wav',{headers:{Range:'bytes=10-19'}});
    assert.equal(range.status,206);
    assert.match(range.headers.get('content-range'),/^bytes 10-19\//);
    assert.equal((await range.arrayBuffer()).byteLength,10);
    const invalid=await fetch(base+'/mock-audio.wav',{headers:{Range:'bytes=999999-'}});
    assert.equal(invalid.status,416);

    const artwork = await fetch(base + '/hibiki-artwork.svg?v=2');
    assert.equal(artwork.status, 200);
    assert.match(artwork.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await artwork.text(), /<rect width="512" height="512" fill="#[0-9a-fA-F]{6}"\s*\/>/);

    const write = await fetch(base + '/api/library', {method:'POST'});
    assert.equal(write.status, 405);
  });
});
