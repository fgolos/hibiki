import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createDevServer } from '../scripts/dev.mjs';

async function withServer(run, options) {
  const server = createDevServer(options);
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

test('default server is offline, read-only MOCK and serves only its fixture episode', async () => {
  await withServer(async base => {
    const list = await fetch(base + '/api/library');
    assert.equal(list.status, 200);
    const data = await list.json();
    assert.equal(data.episodes.length, 1);
    assert.equal(data.mode, 'MOCK');
    assert.equal(data.localDevelopment, false);
    assert.equal(data.nextOffset, null);
    const later = await (await fetch(base + '/api/library?offset=50')).json();
    assert.deepEqual(later.episodes, []);
    assert.equal(later.nextOffset, null);
    assert.equal((await fetch(base + '/api/library?offset=bad')).status, 400);
    assert.equal(data.episodes[0].title.startsWith('MOCK'), true);
    const search = await fetch(base + '/api/library?search=mock');
    assert.equal((await search.json()).episodes.length, 1);
    const noMatches = await fetch(base + '/api/library?search=not%20in%20the%20library');
    assert.deepEqual((await noMatches.json()).episodes, []);
    assert.equal((await fetch(base + '/api/library?search=' + 'x'.repeat(161))).status, 400);
    const category = data.categories[0].category;
    const matchingCategory = await (await fetch(base + '/api/library?search=mock&category=' + encodeURIComponent(category))).json();
    assert.equal(matchingCategory.episodes.length, 1);
    const missingCategory = await (await fetch(base + '/api/library?category=missing-category')).json();
    assert.equal(missingCategory.episodes.length, 0);
    assert.deepEqual(missingCategory.categories, data.categories);

    const detail = await fetch(base + '/api/library?id=00000000-0000-4000-8000-000000000001');
    assert.equal(detail.status, 200);
    const episode=await detail.json();
    assert.equal(episode.mode, 'MOCK');
    assert.equal(episode.metadataWritable, false);
    assert.match(episode.audioUrl, /^\/api\/audio\?id=.*&sha256=[a-f0-9]{64}$/);
    assert.deepEqual(episode.audio_timeline.segments.map(segment=>segment.utteranceId),episode.script.utterances.map(utterance=>utterance.id));

    const unavailable = await fetch(base + '/api/library?id=11111111-1111-4111-8111-111111111111');
    assert.equal(unavailable.status, 404);
    const previewAudio = await fetch(base + '/api/audio?id=11111111-1111-4111-8111-111111111111');
    assert.equal(previewAudio.status, 404);

    const range=await fetch(base+episode.audioUrl,{headers:{Range:'bytes=10-19'}});
    assert.equal(range.status,206);
    assert.match(range.headers.get('content-range'),/^bytes 10-19\//);
    assert.equal((await range.arrayBuffer()).byteLength,10);
    const invalid=await fetch(base+episode.audioUrl,{headers:{Range:'bytes=999999-'}});
    assert.equal(invalid.status,416);

    const artwork = await fetch(base + '/hibiki-artwork.svg?v=2');
    assert.equal(artwork.status, 200);
    assert.match(artwork.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await artwork.text(), /<rect width="512" height="512" fill="#[0-9a-fA-F]{6}"\s*\/>/);

    const write = await fetch(base + '/api/library', {method:'POST'});
    assert.equal(write.status, 405);
    assert.equal((await fetch(base + '/api/render', {method:'POST'})).status, 405);
  });
});

test('local reload detects UI edits without modifying the served source', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'hibiki-reload-'));
    const htmlPath = join(directory, 'index.html'), uiPath = join(directory, 'ui.mjs'), artworkPath = join(directory, 'art.svg');
    try {
      const original = '<body>fixture</body>';
      await Promise.all([writeFile(htmlPath, original), writeFile(uiPath, 'first'), writeFile(artworkPath, 'art')]);
      await withServer(async base => {
        const html = await (await fetch(base)).text();
        const version = html.match(/\/__dev\/reload\.js\?v=([a-f0-9]{64})/)[1];
        assert.equal(await (await fetch(base + '/__dev/version')).text(), version);
        const client = await (await fetch(base + '/__dev/reload.js')).text();
        const timers = [];
        let reloads = 0;
        runInNewContext(client, {
          document: { currentScript: { src: `${base}/__dev/reload.js?v=${version}` } },
          URL, fetch: path => fetch(base + path), location: { reload() { reloads++; } },
          setTimeout: fn => timers.push(fn), console
        });
        await timers.shift()();
        assert.equal(reloads, 0);
        assert.equal(await readFile(htmlPath, 'utf8'), original);
        await writeFile(uiPath, 'second');
        await timers.shift()();
        assert.equal(reloads, 1);
        assert.notEqual(await (await fetch(base + '/__dev/version')).text(), version);
        const next = await (await fetch(base + '/__dev/version')).text();
        await writeFile(htmlPath, '<body>updated</body>');
        assert.notEqual(await (await fetch(base + '/__dev/version')).text(), next);
        assert.equal((await fetch(base + '/__dev/version', { method: 'POST' })).status, 405);
        await rm(uiPath);
        assert.equal((await fetch(base + '/__dev/version')).status, 500);
      }, { htmlPath, uiPath, artworkPath });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

test('reload client retries errors and reloads only when the UI version changes', async () => {
    const source = await readFile(new URL('../scripts/dev-reload-client.js', import.meta.url), 'utf8');
    const initial = 'a'.repeat(64), changed = 'b'.repeat(64);
    const timers = [], warnings = [], infos = [];
    let version = initial, fails = false, reloads = 0;
    runInNewContext(source, {
      document: { currentScript: { src: `http://localhost/__dev/reload.js?v=${initial}` } },
      URL, location: { reload() { reloads++; } },
      fetch: async () => fails ? { ok: false, status: 500 } : { ok: true, text: async () => version },
      setTimeout: fn => timers.push(fn),
      console: { warn: (...args) => warnings.push(args), info: (...args) => infos.push(args) }
    });
    await timers.shift()();
    assert.equal(reloads, 0);
    fails = true;
    await timers.shift()();
    await timers.shift()();
    assert.equal(warnings.length, 1);
    fails = false;
    await timers.shift()();
    assert.equal(infos.length, 1);
    version = changed;
    await timers.shift()();
    assert.equal(reloads, 1);
    assert.equal(timers.length, 0);
  });
