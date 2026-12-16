import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { catalog, listLibraryPage } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';
import { createDevReload } from './dev-reload.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateDevelopmentTargets(env) {
  let database, storage;
  try {
    database = new URL(env.DATABASE_URL);
    storage = new URL(env.AWS_ENDPOINT_URL_S3);
  } catch {
    throw new Error('Invalid DEV database or storage configuration');
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      !['ep-quiet-violet-bgbtdp7z.c-9.eu-central-1.aws.neon.tech',
        'ep-quiet-violet-bgbtdp7z-pooler.c-9.eu-central-1.aws.neon.tech'].includes(database.hostname) ||
      (database.port && database.port !== '5432') || database.pathname !== '/hibiki') {
    throw new Error('Database must target the Hibiki DEV branch and database');
  }
  if (storage.protocol !== 'https:' ||
      storage.hostname !== 'br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech' ||
      storage.port || storage.username || storage.password || storage.pathname !== '/' ||
      storage.search || storage.hash || env.HIBIKI_AUDIO_BUCKET !== 'hibiki-audio') {
    throw new Error('Storage must target the Hibiki DEV branch and bucket');
  }
}

function isPrivateAddress(address) {
  if (!isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function createLocalHandler({ address, port, backend, fetchImpl = fetch, reload = createDevReload() }) {
  if (!isPrivateAddress(address) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Specify a private IPv4 address and a valid port');
  const authority = `${address}:${port}`;
  const origin = `https://${authority}`;

  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const send = (status, type, body) => {
      const data = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    };
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    const denied = req.headers.host !== authority ? 'host' :
      (req.headers.origin && req.headers.origin !== origin) ? 'origin' :
      (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) ? 'fetch-site' : null;
    if (denied) {
      console.warn(`Local access denied: ${denied}`);
      return json(403, { error: 'Local access denied' });
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'Local UI is read-only' });
    const url = new URL(req.url, origin);
    if (url.pathname === '/__dev/version' || url.pathname === '/__dev/reload.js') {
      try {
        return send(200, url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain; charset=utf-8',
          url.pathname.endsWith('.js') ? await reload.client() : await reload.version());
      } catch {
        return json(500, { error: 'Local reload monitoring unavailable' });
      }
    }
    const files = {
      '/': ['../index.html', 'text/html; charset=utf-8'],
      '/ui.mjs': ['../ui.mjs', 'text/javascript; charset=utf-8'],
      '/hibiki-artwork.svg': ['../hibiki-artwork.svg', 'image/svg+xml']
    };
    if (Object.hasOwn(files, url.pathname)) {
      try {
        const [file, type] = files[url.pathname];
        return send(200, type, url.pathname === '/' ? await reload.html() : await readFile(new URL(file, import.meta.url)));
      } catch {
        return json(500, { error: 'Unable to read local UI file' });
      }
    }
    const id = url.searchParams.get('id');
    if (url.pathname === '/api/library') {
      try {
        if (!id) {
          const [page, categories] = await Promise.all([
            backend.list({ search: url.searchParams.get('search') ?? '', category: url.searchParams.get('category') ?? '', sort: url.searchParams.get('sort') ?? 'newest', offset: url.searchParams.get('offset') ?? 0 }),
            backend.listCategories()
          ]);
          return json(200, { ...page, categories });
        }
        if (!uuid.test(id)) return json(404, { error: 'Episode unavailable' });
        const episode = await backend.get(id);
        if (!episode) return json(404, { error: 'Episode unavailable' });
        const { audio_key, ...data } = episode;
        const audioUrl = episode.status==='ready' && audio_key
          ? `/api/audio?id=${encodeURIComponent(id)}&sha256=${episode.audio_sha256}` : null;
        return json(200, { ...data, audioUrl });
      } catch {
        return json(503, { error: 'DEV library unavailable' });
      }
    }
    if (url.pathname === '/api/audio') {
      const digest = url.searchParams.get('sha256');
      if (!id || !uuid.test(id) || !/^[a-f0-9]{64}$/.test(digest ?? ''))
        return json(404, { error: 'Audio unavailable' });
      const controller = new AbortController();
      res.once('close', () => { if (!res.writableFinished) controller.abort(); });
      try {
        const episode = await backend.get(id);
        if (controller.signal.aborted) return;
        if (episode?.status!=='ready' || !episode.audio_key || episode.audio_sha256!==digest)
          return json(404, { error: 'Audio unavailable; refresh the episode' });
        const signedUrl = await backend.audioUrl(episode);
        if (controller.signal.aborted) return;
        const headers = {};
        if (req.headers.range) headers.Range = req.headers.range;
        const upstream = await fetchImpl(signedUrl, {
          method: req.method, headers, signal: controller.signal, redirect: 'error'
        });
        if (![200, 206, 416].includes(upstream.status))
          return json(503, { error: 'DEV audio unavailable' });
        res.statusCode = upstream.status;
        for (const name of ['accept-ranges', 'content-length', 'content-range', 'content-type'])
          if (upstream.headers.has(name)) res.setHeader(name, upstream.headers.get(name));
        if (upstream.status === 416) {
          res.setHeader('Content-Length', '0');
          return res.end();
        }
        if (req.method === 'HEAD') return res.end();
        if (!upstream.body) return json(503, { error: 'DEV audio unavailable' });
        await pipeline(Readable.fromWeb(upstream.body), res);
        return;
      } catch {
        if (controller.signal.aborted) return;
        if (!res.headersSent && !res.destroyed) return json(503, { error: 'DEV audio unavailable' });
        console.error('DEV audio stream failed');
        res.destroy();
        return;
      }
    }
    return json(404, { error: 'Not found' });
  };
}

export function createBackend(env) {
  validateDevelopmentTargets(env);
  const c = catalog(neon(env.DATABASE_URL));
  const storage = audioStorage(env);
  return {
    list: options => listLibraryPage(c, options),
    listCategories: () => c.listCategories(),
    get: id => c.get(id),
    audioUrl: episode => storage.url(episode.audio_key, 300)
  };
}

async function main() {
  const env = process.env;
  const address = env.HIBIKI_LOCAL_ADDRESS;
  const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
  const handler = createLocalHandler({ address, port, backend: createBackend(env) });
  const [key, cert] = await Promise.all([readFile(env.HIBIKI_TLS_KEY), readFile(env.HIBIKI_TLS_CERT)]);
  const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, handler);
  server.on('error', () => { console.error('Unable to start local HTTPS server'); process.exitCode = 1; });
  server.listen(port, address, () => {
    console.log(`Hibiki local DEV: https://${address}:${port}`);
    console.warn('No authentication: anyone who can reach this address can read the DEV library.');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(`Local HTTPS setup failed: ${error.message}`); process.exitCode = 1; });
