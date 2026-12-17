import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createBackend, createLocalHandler, validateDevelopmentTargets } from '../scripts/dev-https.mjs';
import { listLibraryPage } from '../src/catalog.mjs';

const id = '00000000-0000-4000-8000-000000000001';

function localRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { connection: 'close', ...headers };
    if (body !== undefined) requestHeaders['content-length'] = Buffer.byteLength(body);
    const req = request(url, { method, headers: requestHeaders }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('Response aborted')));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode, headers: res.headers
      })));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function withServer(run, list, fetchImpl) {
  const calls = [];
  const backend = {
    mode: 'CLOUD',
    async listCategories() { return [{ category: 'Grammar', episodes: 1 }]; },
    async list(options) { calls.push(options); return list ? list(options) : { episodes: [{ id, title: 'fixture' }], nextOffset: null }; },
    async get(value) { calls.push('get'); return value === id ? { id, status:'ready', audio_sha256:'a'.repeat(64), audio_key: 'private-key' } : null; },
    async getRenderProgress(value) {
      calls.push('progress');
      return value === id ? { id, status: 'running', render_progress: { job_id: id, status: 'running', stage: 'synthesizing' } } : null;
    },
    async createEpisode(value) { calls.push(['create', value]); return { id, status: 'draft' }; },
    async audioUrl() { return 'https://storage.invalid/synthetic'; }
  };
  let handler;
  const server = createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  handler = createLocalHandler({
    address: '192.168.10.1', port, backend,
    fetchImpl: fetchImpl ?? (async (url, options) => {
      calls.push({ url, range: options.headers.Range });
      return new Response('123', { status: 206, headers: {
        'Content-Range': 'bytes 2-4/10', 'Content-Type': 'audio/mpeg'
      } });
    })
  });
  const headers = { host: `192.168.10.1:${port}` };
  try { await run({ base: `http://127.0.0.1:${port}`, headers, calls }); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('CLOUD HTTPS allows trusted access, preserves external navigation, and blocks cross-origin writes', async () => {
  await withServer(async ({ base, headers, calls }) => {
    const warnings = mock.method(console, 'warn', () => {});
    try {
      assert.equal((await localRequest(base + '/api/library', { headers: { ...headers, host: 'attacker.example' } })).status, 403);
      assert.equal((await localRequest(base + '/api/library', { headers: { ...headers, origin: 'https://attacker.example' } })).status, 403);
      assert.equal((await localRequest(base + '/api/library', { headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
      assert.equal((await localRequest(base + '/', { headers: {
        ...headers, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document'
      } })).status, 200);
      assert.match(await (await localRequest(base + '/', { headers })).text(),
        /class="environment">CLOUD<\/span>/);
      assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [
        ['Local access denied: host'], ['Local access denied: origin'], ['Local access denied: fetch-site']
      ]);
    } finally { warnings.mock.restore(); }
    assert.equal((await localRequest(base + '/api/library', { method: 'POST', headers })).status, 403);
    assert.equal((await localRequest(base + '/__dev/version', { method: 'POST', headers })).status, 405);
    assert.deepEqual(calls, []);
    const write = await localRequest(base + '/api/library', {
      method: 'POST',
      headers: { ...headers, origin: `https://${headers.host}`, 'content-type': 'application/json' },
      body: JSON.stringify({ script: {}, idempotency_key: 'fixture' })
    });
    assert.equal(write.status, 201);
    assert.deepEqual(await write.json(), { id, status: 'draft' });
    const response = await localRequest(base + '/api/library', { headers });
    assert.deepEqual((await response.json()).episodes, [{ id, title: 'fixture' }]);
    const search = await localRequest(base + '/api/library?search=fixture&category=Grammar', { headers });
    assert.deepEqual((await search.json()).episodes, [{ id, title: 'fixture' }]);
    assert.deepEqual(calls.at(-1), { search: 'fixture', category: 'Grammar', sort: 'newest', offset: 0 });
  });
});

test('local HTTPS serves reload monitoring behind the same access guards', async () => {
  await withServer(async ({ base, headers, calls }) => {
    const warnings = mock.method(console, 'warn', () => {});
    try {
      assert.equal((await localRequest(base + '/__dev/version', { headers: { ...headers, origin: 'https://attacker.example' } })).status, 403);
    } finally { warnings.mock.restore(); }
    const html = await (await localRequest(base + '/', { headers })).text();
    const version = html.match(/\/__dev\/reload\.js\?v=([a-f0-9]{64})/)[1];
    assert.equal(await (await localRequest(base + '/__dev/version', { headers })).text(), version);
    assert.match(await (await localRequest(base + '/__dev/reload.js', { headers })).text(), /location\.reload/);
    assert.deepEqual(calls, []);
  });
});

test('real-data pages forward search, category, sort and offset to the catalog', async () => {
    const calls = [];
    const catalog = { async list(options) {
      calls.push(options);
      if (options.search === 'missing') return [];
      return Array.from({ length: Math.min(options.limit, 51 - options.offset) }, (_, index) => ({ id: options.offset + index }));
    } };
    await withServer(async ({ base, headers }) => {
      const matches = await localRequest(base + '/api/library?search=lesson&category=Grammar&sort=oldest', { headers });
      const first = await matches.json();
      assert.equal(first.episodes.length, 50);
      assert.equal(first.nextOffset, 50);
      const next = await (await localRequest(base + '/api/library?search=lesson&category=Grammar&sort=oldest&offset=50', { headers })).json();
      assert.deepEqual(next.episodes, [{ id: 50 }]);
      assert.equal(next.nextOffset, null);
      const missing = await localRequest(base + '/api/library?search=missing', { headers });
      assert.deepEqual((await missing.json()).episodes, []);
      assert.equal((await localRequest(base + '/api/library?offset=-1', { headers })).status, 400);
    }, options => listLibraryPage(catalog, options));
    assert.deepEqual(calls, [
      { includeDescriptionAndCategories: false, search: 'lesson', category: 'Grammar', sort: 'oldest', limit: 51, offset: 0 },
      { includeDescriptionAndCategories: false, search: 'lesson', category: 'Grammar', sort: 'oldest', limit: 51, offset: 50 },
      { includeDescriptionAndCategories: false, search: 'missing', category: '', sort: 'newest', limit: 51, offset: 0 }
    ]);
});

test('real audio is proxied without exposing storage keys and pinned to its digest', async () => {
  await withServer(async ({ base, headers, calls }) => {
    const progress = await (await localRequest(`${base}/api/library?id=${id}&progress=1`, { headers })).json();
    assert.deepEqual(progress, {
      id, status: 'running', render_progress: { job_id: id, status: 'running', stage: 'synthesizing' },
      mode: 'CLOUD', localDevelopment: true
    });
    const episode = await (await localRequest(`${base}/api/library?id=${id}`, { headers })).json();
    assert.equal(episode.audio_key, undefined);
    assert.equal(episode.audioUrl, `/api/audio?id=${id}&sha256=${'a'.repeat(64)}`);
    assert.equal((await localRequest(`${base}/api/audio?id=${id}&sha256=${'b'.repeat(64)}`, { headers })).status, 404);
    const audio = await localRequest(base + episode.audioUrl, { headers: { ...headers, range: 'bytes=2-4' } });
    assert.equal(audio.status, 206);
    assert.equal(audio.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await audio.text(), '123');
    assert.equal(calls.at(-1).range, 'bytes=2-4');
  });
});

test('real audio stream failures destroy the partial response', async () => {
  await withServer(async ({ base, headers }) => {
    await assert.rejects(localRequest(
      `${base}/api/audio?id=${id}&sha256=${'a'.repeat(64)}`, { headers }
    ));
  }, undefined, async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('partial audio'));
      controller.error(new Error('synthetic upstream stream failure'));
    }
  }), { status: 206, headers: { 'Content-Range': 'bytes 2-4/10' } }));
});

function cloudEnvironment() {
  return {
    HIBIKI_MODE: 'CLOUD',
    VERCEL_ENV: 'preview',
    DATABASE_URL: 'postgresql://fixture@ep-quiet-violet-bgbtdp7z.c-9.eu-central-1.aws.neon.tech/hibiki',
    AWS_ENDPOINT_URL_S3: 'https://br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech',
    AWS_REGION: 'eu-central-1',
    AWS_ACCESS_KEY_ID: 'fixture',
    AWS_SECRET_ACCESS_KEY: 'fixture',
    HIBIKI_AUDIO_BUCKET: 'hibiki-audio',
    LOCALAPPDATA: 'C:\\hibiki-test'
  };
}

test('CLOUD target validation rejects other databases, branches, storage and Production configuration', () => {
  const env = cloudEnvironment();
  assert.doesNotThrow(() => validateDevelopmentTargets(env));
  assert.doesNotThrow(() => validateDevelopmentTargets({ ...env, HIBIKI_MODE: undefined }));
  assert.throws(() => createBackend({ ...env, HIBIKI_MODE: 'LOCAL' }), /selected explicitly/);
  assert.throws(() => validateDevelopmentTargets({ ...env, VERCEL_ENV: 'production' }), /ambiguous or Production/);
  assert.throws(() => validateDevelopmentTargets({ ...env, NODE_ENV: 'production' }), /ambiguous or Production/);
  assert.throws(() => validateDevelopmentTargets({ ...env, HIBIKI_ENV: 'Production' }), /ambiguous or Production/);
  assert.throws(() => validateDevelopmentTargets({ ...env, VERCEL_PROJECT_ID: 'fixture' }), /ambiguous or Production/);
  assert.throws(() => validateDevelopmentTargets({ ...env, DATABASE_URL: 'postgresql://fixture@other.example/hibiki' }));
  assert.throws(() => validateDevelopmentTargets({ ...env, DATABASE_URL: env.DATABASE_URL.replace('/hibiki', '/other') }));
  assert.throws(() => validateDevelopmentTargets({ ...env, AWS_ENDPOINT_URL_S3: 'https://other.example' }));
  assert.throws(() => validateDevelopmentTargets({ ...env, HIBIKI_AUDIO_BUCKET: 'production' }));
  assert.throws(() => createBackend({ ...env, AWS_REGION: undefined }), /explicit Hibiki DEV storage/);
});

test('CLOUD backend uses injected local test doubles without making cloud requests', async () => {
  let queries = 0, closed = 0;
  const backend = createBackend(cloudEnvironment(), {
    connect: () => (...args) => { queries++; return Promise.resolve([]); },
    createStorage: () => ({
      async put() {}, async get() {}, async delete() {}, async url() { return 'https://fixture.invalid'; }
    }),
    createQueue: () => ({
      startLongRender() {},
      async close() { closed++; }
    })
  });
  assert.equal(backend.mode, 'CLOUD');
  assert.equal(typeof backend.getRenderProgress, 'function');
  assert.equal(queries, 0);
  await backend.close();
  assert.equal(closed, 1);
});

test('Wi-Fi detection selects one active private address and rejects ambiguity', { skip: process.platform !== 'win32' }, () => {
  const script = `
    $ErrorActionPreference = 'Stop'
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) 'scripts\\dev-https.ps1'), [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw 'Unable to parse setup script' }
    $definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-LocalWifiAddress' }, $true)
    if (-not $definition) { throw 'Wi-Fi detection function not found' }
    Invoke-Expression $definition.Extent.Text
    function Get-NetAdapter { param([switch]$Physical)
      [pscustomobject]@{ Status = 'Up'; MediaType = 'Native 802.11'; ifIndex = 1 }
      [pscustomobject]@{ Status = 'Up'; MediaType = '802.3'; ifIndex = 2 }
      [pscustomobject]@{ Status = 'Disconnected'; MediaType = 'Native 802.11'; ifIndex = 3 }
    }
    function Get-NetIPAddress { [CmdletBinding()] param($InterfaceIndex, $AddressFamily)
      if ($InterfaceIndex -ne 1) { throw 'Wrong adapter selected' }
      foreach ($ip in $script:ips) {
        [pscustomobject]@{ IPAddress = $ip; AddressState = 'Preferred'; SkipAsSource = $false }
      }
    }
    $script:ips = @('192.168.10.2', '169.254.1.1')
    if ((Get-LocalWifiAddress) -ne '192.168.10.2') { throw 'Incorrect Wi-Fi address' }
    foreach ($case in @(@(), @('10.0.0.1', '192.168.1.1'))) {
      $script:ips = $case
      $failed = $false
      try { Get-LocalWifiAddress | Out-Null } catch { $failed = $true }
      if (-not $failed) { throw 'Missing or ambiguous Wi-Fi must fail' }
    }
  `;
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'pipe' });
});
