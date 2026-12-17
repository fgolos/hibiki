import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readFile } from 'node:fs/promises';
import { createDevReload } from './dev-reload.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPrivateAddress(address) {
  const [a, b] = address.split('.').map(Number);
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address) &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}

function sendJson(res, status, value) {
  const data = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
  res.end(data);
}

async function readJson(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1024 * 1024) throw Object.assign(new Error('Request body is too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new Error('Invalid request body');
    return body;
  } catch {
    throw Object.assign(new Error('Invalid JSON request body'), { status: 400 });
  }
}

function validWriteOrigin(req, origin) {
  return req.headers.origin === origin &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');
}

function parseRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return { invalid: true };
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || start > end)
    return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

async function sendLocalAudio(req, res, path) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return sendJson(res, 503, { error: 'Local audio is unavailable' });
  }
  if (!info.isFile()) return sendJson(res, 404, { error: 'Audio unavailable' });
  const range = parseRange(req.headers.range, info.size);
  if (range?.invalid) {
    res.writeHead(416, { 'Content-Range': `bytes */${info.size}`, 'Content-Length': '0' });
    return res.end();
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  const headers = {
    'Content-Type': 'audio/wav',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  try {
    await pipeline(createReadStream(path, { start, end }), res);
  } catch {
    if (!res.headersSent && !res.destroyed) return sendJson(res, 503, { error: 'Local audio is unavailable' });
    if (!res.destroyed) res.destroy();
  }
}

async function routeLocalWrite(req, res, url, backend, origin) {
  if (!validWriteOrigin(req, origin)) return sendJson(res, 403, { error: 'Local write origin rejected' });
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return sendJson(res, error.status ?? 400, { error: error.message });
  }
  try {
    if (url.pathname === '/api/library' && req.method === 'PATCH') {
      try {
        const result = await backend.updateMetadata(body);
        return sendJson(res, 200, result);
      } catch (error) {
        return sendJson(res, error.status ?? 400, { error: error.message || 'Unable to save local changes' });
      }
    }
    if (url.pathname === '/api/library' && req.method === 'DELETE') {
      const result = await backend.deleteEpisode(body);
      return sendJson(res, 200, result);
    }
    if (url.pathname === '/api/library' && req.method === 'POST') {
      const result = await backend.createEpisode(body);
      return sendJson(res, 201, result);
    }
    if (url.pathname === '/api/local/render' && req.method === 'POST') {
      if (typeof body.id !== 'string' || !uuid.test(body.id) ||
          (body.retry !== undefined && typeof body.retry !== 'boolean'))
        return sendJson(res, 400, { error: 'Invalid local render request' });
      return sendJson(res, 200, await backend.simulateRender(body));
    }
  } catch (error) {
    if (url.pathname === '/api/library' && req.method === 'DELETE') {
      if (error.message === 'Episode not found or title changed')
        return sendJson(res, 409, { error: 'Episode changed or unavailable. Refresh before retrying.' });
      if (error.message === 'Episode cannot be deleted while audio is rendering')
        return sendJson(res, 409, { error: 'Wait for local rendering to finish.' });
      if (error.message === 'Episode deletion paused: retained legacy data requires separately approved cleanup')
        return sendJson(res, 409, { error: 'This recovery episode has retained historical data and cannot be deleted.' });
      if (error.message === 'Episode audio metadata is invalid; deletion paused')
        return sendJson(res, 409, { error: 'Audio metadata is invalid. Deletion was not started.' });
      const pending = /Episode hidden|episode records remain/.test(error.message);
      return sendJson(res, pending ? 502 : 500, {
        error: pending ? 'Episode hidden, but local audio cleanup is incomplete. Retry deletion.' :
          'Unable to complete local deletion. Refresh and verify the episode before retrying.',
        ...(pending ? { deletionPending: true } : {})
      });
    }
    return sendJson(res, 400, { error: error.message || 'Local operation failed' });
  }
  return sendJson(res, 404, { error: 'Not found' });
}

export function createLocalHandler({ address, port, backend, fetchImpl = fetch, reload = createDevReload() }) {
  if (!isPrivateAddress(address) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Specify a private IPv4 address and a valid port');
  const authority = `${address}:${port}`;
  const offline = backend.mode === 'offline';
  const allowedAuthorities = new Set([authority, ...(offline ? [`127.0.0.1:${port}`] : [])]);

  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const requestAuthority = req.headers.host ?? '';
    const origin = `https://${requestAuthority}`;
    const externalNavigation = offline && req.method === 'GET' && urlPath(req.url) === '/' &&
      req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
    const denied = !allowedAuthorities.has(requestAuthority) ? 'host' :
      (req.headers.origin && req.headers.origin !== origin) ? 'origin' :
      (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']) && !externalNavigation) ? 'fetch-site' : null;
    if (denied) {
      console.warn(`Local access denied: ${denied}`);
      return sendJson(res, 403, { error: 'Local access denied' });
    }
    const writablePath = urlPath(req.url);
    const writeMethod = ['PATCH', 'DELETE', 'POST'].includes(req.method);
    const localWrite = offline && writeMethod &&
      ((writablePath === '/api/library' && ['PATCH', 'DELETE', 'POST'].includes(req.method)) ||
        (writablePath === '/api/local/render' && req.method === 'POST'));
    if (!['GET', 'HEAD'].includes(req.method) && !localWrite)
      return sendJson(res, 405, { error: offline ? 'Unsupported local method' : 'Local UI is read-only' });
    if (localWrite) return routeLocalWrite(req, res, new URL(req.url, origin), backend, origin);

    const url = new URL(req.url, origin);
    if (url.pathname === '/__dev/version' || url.pathname === '/__dev/reload.js') {
      try {
        const content = url.pathname.endsWith('.js') ? await reload.client() : await reload.version();
        const type = url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain; charset=utf-8';
        const data = Buffer.from(content);
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
        return res.end(req.method === 'HEAD' ? undefined : data);
      } catch {
        return sendJson(res, 500, { error: 'Local reload monitoring unavailable' });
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
        const content = url.pathname === '/' ? await reload.html() : await readFile(new URL(file, import.meta.url));
        const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
        return res.end(req.method === 'HEAD' ? undefined : data);
      } catch {
        return sendJson(res, 500, { error: 'Unable to read local UI file' });
      }
    }
    const id = url.searchParams.get('id');
    if (url.pathname === '/api/library') {
      try {
        if (!id) {
          const [page, categories] = await Promise.all([
            backend.list({ search: url.searchParams.get('search') ?? '', category: url.searchParams.get('category') ?? '',
              sort: url.searchParams.get('sort') ?? 'newest', offset: url.searchParams.get('offset') ?? 0 }),
            backend.listCategories()
          ]);
          return sendJson(res, 200, { ...page, categories, ...(offline ? { localDevelopment: true } : {}) });
        }
        if (!uuid.test(id)) return sendJson(res, 404, { error: 'Episode unavailable' });
        const progressOnly = url.searchParams.get('progress') === '1';
        const episode = progressOnly ? await backend.getRenderProgress(id) : await backend.get(id);
        if (!episode) {
          if (offline) {
            const deleted = await backend.getDeleted(id);
            if (deleted) return sendJson(res, 200, {
              id, title: deleted.title, deletionPending: true, metadataWritable: true, localDevelopment: true
            });
          }
          return sendJson(res, 404, { error: 'Episode unavailable' });
        }
        if (progressOnly)
          return sendJson(res, 200, { ...episode, ...(offline ? { localDevelopment: true } : {}) });
        const { audio_key, ...data } = episode;
        const audioUrl = episode.status === 'ready' && audio_key
          ? `/api/audio?id=${encodeURIComponent(id)}&sha256=${episode.audio_sha256}` : null;
        return sendJson(res, 200, {
          ...data, audioUrl,
          ...(offline ? { metadataWritable: true, localDevelopment: true } : {})
        });
      } catch {
        return sendJson(res, 503, { error: offline ? 'Local library unavailable' : 'DEV library unavailable' });
      }
    }
    if (url.pathname === '/api/audio') {
      const digest = url.searchParams.get('sha256');
      if (!id || !uuid.test(id) || !/^[a-f0-9]{64}$/.test(digest ?? ''))
        return sendJson(res, 404, { error: 'Audio unavailable' });
      const controller = offline ? null : new AbortController();
      if (controller)
        res.once('close', () => { if (!res.writableFinished) controller.abort(); });
      try {
        const episode = await backend.get(id);
        if (episode?.status !== 'ready' || !episode.audio_key || episode.audio_sha256 !== digest)
          return sendJson(res, 404, { error: 'Audio unavailable; refresh the episode' });
        if (offline) return sendLocalAudio(req, res, await backend.audioPath(episode));
        const signedUrl = await backend.audioUrl(episode);
        if (controller.signal.aborted) return;
        const headers = {};
        if (req.headers.range) headers.Range = req.headers.range;
        const upstream = await fetchImpl(signedUrl, {
          method: req.method, headers, signal: controller.signal, redirect: 'error'
        });
        if (![200, 206, 416].includes(upstream.status))
          return sendJson(res, 503, { error: 'DEV audio unavailable' });
        res.statusCode = upstream.status;
        for (const name of ['accept-ranges', 'content-length', 'content-range', 'content-type'])
          if (upstream.headers.has(name)) res.setHeader(name, upstream.headers.get(name));
        if (upstream.status === 416) {
          res.setHeader('Content-Length', '0');
          return res.end();
        }
        if (req.method === 'HEAD') return res.end();
        if (!upstream.body) return sendJson(res, 503, { error: 'DEV audio unavailable' });
        await pipeline(Readable.fromWeb(upstream.body), res);
        return;
      } catch {
        if (controller?.signal.aborted) return;
        if (!res.headersSent && !res.destroyed)
          return sendJson(res, 503, { error: offline ? 'Local audio unavailable' : 'DEV audio unavailable' });
        if (!offline) console.error('DEV audio stream failed');
        if (!res.destroyed) res.destroy();
      }
    }
    return sendJson(res, 404, { error: 'Not found' });
  };
}

function urlPath(value) {
  try {
    return new URL(value, 'https://local.invalid').pathname;
  } catch {
    return '';
  }
}
