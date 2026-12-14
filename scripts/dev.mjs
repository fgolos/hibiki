// Local, read-only UI preview. The mock is the default; Preview mode is opt-in.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { createSocket } from 'node:dgram';
import lesson from '../examples/first-lesson.mjs';
import { neon } from '@neondatabase/serverless';
import { catalog } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const durationMs = 6000;
const metadata = {
  id, title: 'LOCAL MOCK — ' + lesson.title,
  description: 'Локальный пример для разработки интерфейса. Аудио — 6 секунд тишины, не настоящая озвучка.',
  categories: lesson.categories, status: 'ready',
  revision: 1, active_revision: 1, duration_ms: durationMs, generated_at: "2026-12-08T09:04:00Z",
};
const rate = 24000;
const bytes = rate * durationMs / 1000 * 2;
const wav = Buffer.alloc(44 + bytes);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
// Synthetic positions exercise navigation against the silent offline fixture only.
const mockTimeline = {
  version:1, sampleRate:rate, totalFrames:bytes/2,
  audioSha256:createHash('sha256').update(wav).digest('hex'),
  segments:lesson.utterances.map((utterance,index)=>{
    const startFrame=index*bytes/2/lesson.utterances.length;
    const endFrame=(index+1)*bytes/2/lesson.utterances.length;
    return {utteranceId:utterance.id,startFrame,speechEndFrame:endFrame,cueEndFrame:endFrame,endFrame};
  })
};

function ipv4Number(address) {
  if (!isIPv4(address)) return null;
  return address.split('.').reduce((value, part) => (value * 256 + Number(part)) >>> 0, 0);
}

function privateIpv4(address) {
  const value = ipv4Number(address);
  return value !== null && ((value >>> 24) === 10 ||
    (value >>> 20) === 0xac1 || (value >>> 16) === 0xc0a8);
}

export async function primaryNetworkAddress() {
  const socket = createSocket('udp4');
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      // UDP connect selects a route without sending data; TEST-NET is not a live service.
      socket.connect(9, '192.0.2.1', resolve);
    });
    const address = socket.address().address;
    if (!privateIpv4(address)) throw new Error('The primary network has no private IPv4 address');
    return address;
  } finally {
    socket.close();
  }
}

export function allowedPreviewPeer(localAddress, remoteAddress, interfaces = networkInterfaces()) {
  localAddress = localAddress?.replace(/^::ffff:/, '');
  remoteAddress = remoteAddress?.replace(/^::ffff:/, '');
  if (localAddress === '127.0.0.1') return remoteAddress === '127.0.0.1';
  if (!privateIpv4(localAddress) || !privateIpv4(remoteAddress)) return false;
  const local = ipv4Number(localAddress), remote = ipv4Number(remoteAddress);
  return Object.values(interfaces).flat().some(info => {
    if (!info || info.internal || info.family !== 'IPv4' || info.address !== localAddress) return false;
    const mask = ipv4Number(info.netmask);
    return mask !== null && ((local & mask) >>> 0) === ((remote & mask) >>> 0);
  });
}

export function validateDevelopmentTargets(env) {
  let database, storage;
  try {
    database = new URL(env.DATABASE_URL);
    storage = new URL(env.AWS_ENDPOINT_URL_S3);
  } catch {
    throw new Error('Invalid development database or storage configuration');
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      !/^ep-quiet-violet-bgbtdp7z(?:-pooler)?\.c-9\.eu-central-1\.aws\.neon\.tech$/i.test(database.hostname) ||
      (database.port && database.port !== '5432') || database.pathname !== '/hibiki') {
    throw new Error('Database target must be the Hibiki development branch and database');
  }
  if (storage.protocol !== 'https:' ||
      !/^br-flat-hat-bgr0jn4f\.storage\.c-9\.eu-central-1\.aws\.neon\.tech$/i.test(storage.hostname) ||
      storage.port || storage.username || storage.password || storage.pathname !== '/' ||
      storage.search || storage.hash || env.HIBIKI_AUDIO_BUCKET !== 'hibiki-audio') {
    throw new Error('Storage target must be the Hibiki development branch and bucket');
  }
}

export async function listPreviewEpisodes(c) {
  const episodes = [];
  for (let i = 0; i < 100; i++) {
    const page = await c.list({limit:100, offset:episodes.length});
    episodes.push(...page);
    if (page.length < 100) return episodes;
  }
  if ((await c.list({limit:1, offset:episodes.length})).length === 0) return episodes;
  throw new Error('Library exceeds the local Preview listing limit of 10,000 episodes');
}

function previewBackend(env) {
  if (!env.DATABASE_URL) throw new Error('Preview database authorization is unavailable');
  validateDevelopmentTargets(env);
  const c = catalog(neon(env.DATABASE_URL));
  const s = audioStorage(env);
  return {
    async list() { return listPreviewEpisodes(c); },
    async get(episodeId) { return c.get(episodeId); },
    async audioUrl(episode) { return episode?.audio_key ? s.url(episode.audio_key, 300) : null; }
  };
}

export function createDevServer({ env = process.env, preview, htmlPath, uiPath, fetchImpl = fetch } = {}) {
  const previewMode = env.HIBIKI_PREVIEW_MODE === 'preview';
  let previewReady = preview;
  if (previewMode && !previewReady) {
    if (env.VERCEL_ENV !== 'preview')
      previewReady = { error: 'Preview mode requires VERCEL_ENV=preview' };
    else {
      try { previewReady = previewBackend(env); }
      catch (error) { previewReady = { error: error.message }; }
    }
  }

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control','no-store');
    function send(status, type, body) {
      const data = body == null ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': data ? data.length : 0 });
      res.end(req.method === 'HEAD' ? undefined : data);
    }
    function json(status, value) { send(status, 'application/json; charset=utf-8', JSON.stringify(value)); }
    if (previewMode) {
      const localAddress = req.socket.localAddress?.replace(/^::ffff:/, '');
      const authority = `${localAddress}:${req.socket.localPort}`;
      const origin = `http://${authority}`;
      if (!allowedPreviewPeer(localAddress, req.socket.remoteAddress) ||
          req.headers.host !== authority ||
          (req.headers.origin && req.headers.origin !== origin) ||
          (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])))
        return json(403, { error: 'Local Preview access denied' });
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'Local UI is read-only' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      try { return send(200, 'text/html; charset=utf-8', await readFile(htmlPath ?? new URL('../index.html', import.meta.url))); }
      catch { return json(500, { error: 'Unable to read index.html' }); }
    }
    if (url.pathname === '/ui.mjs') return send(200, 'text/javascript; charset=utf-8', await readFile(uiPath ?? new URL('../ui.mjs', import.meta.url)));
    if (url.pathname === '/hibiki-artwork.svg') return send(200, 'image/svg+xml', await readFile(new URL('../hibiki-artwork.svg', import.meta.url)));
    if (url.pathname === '/api/library') {
      if (!previewMode) {
        const requested = url.searchParams.get('id');
        if (!requested) return json(200, { episodes: [metadata] });
        if (requested !== id) return json(404, { error: 'Episode unavailable' });
        return json(200, { ...metadata, script: lesson, audio_timeline: mockTimeline, audio_timeline_revision:1, audioUrl: '/mock-audio.wav' });
      }
      if (previewReady?.error) return json(503, { error: previewReady.error });
      try {
        const requested = url.searchParams.get('id');
        if (!requested) {
          const episodes = await previewReady.list();
          return json(200, { episodes });
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requested))
          return json(404, { error: 'Episode unavailable' });
        const episode = await previewReady.get(requested);
        if (!episode) return json(404, { error: 'Episode unavailable' });
        const { audio_key, ...data } = episode;
        const audioUrl = audio_key ? `/api/audio?id=${encodeURIComponent(requested)}` : null;
        return json(200, { ...data, audioUrl });
      } catch {
        return json(503, { error: 'Preview is unavailable or authorization has expired' });
      }
    }
    if (url.pathname === '/api/audio') {
      if (!previewMode) return json(404, { error: 'Mock audio endpoint is unavailable' });
      if (previewReady?.error) return json(503, { error: previewReady.error });
      const requested = url.searchParams.get('id');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requested ?? ''))
        return json(404, { error: 'Episode unavailable' });
      const controller = new AbortController();
      res.once('close', () => {
        if (!res.writableFinished) controller.abort();
      });
      try {
        const episode = await previewReady.get(requested);
        if (controller.signal.aborted) return;
        if (!episode?.audio_key) return json(404, { error: 'Audio is unavailable for this episode' });
        const signedUrl = await previewReady.audioUrl(episode);
        if (controller.signal.aborted) return;
        if (!signedUrl) return json(404, { error: 'Audio is unavailable for this episode' });
        const headers = {};
        if (req.headers.range) headers.Range = req.headers.range;
        const upstream = await fetchImpl(signedUrl, { headers, method: req.method, signal: controller.signal, redirect: 'error' });
        if (!upstream.ok && upstream.status !== 206) {
          if (upstream.status === 401 || upstream.status === 403)
            return json(401, { error: 'Preview authorization has expired' });
          return json(upstream.status === 404 ? 404 : 503,
            { error: upstream.status === 404 ? 'Audio expired or became unavailable' : 'Preview audio is temporarily unavailable' });
        }
        if (req.method !== 'HEAD' && !upstream.body)
          return json(503, { error: 'Preview audio is temporarily unavailable' });
        res.statusCode = upstream.status;
        for (const name of ['accept-ranges','content-length','content-range','content-type','etag','last-modified'])
          if (upstream.headers.has(name)) res.setHeader(name, upstream.headers.get(name));
        res.setHeader('Cache-Control','private, no-store');
        if (req.method === 'HEAD') return res.end();
        await pipeline(Readable.fromWeb(upstream.body), res);
        return;
      } catch {
        if (controller.signal.aborted) return;
        if (!res.headersSent && !res.destroyed)
          return json(503, { error: 'Preview audio is temporarily unavailable' });
        console.error('Preview audio stream failed');
        res.destroy();
      }
    }
    if (url.pathname === '/mock-audio.wav') {
      if (previewMode) return json(404, { error: 'Not found' });
      const range=req.headers.range;
      const match=range?.match(/^bytes=(\d+)-(\d*)$/);
      const start=match?Number(match[1]):0;
      const end=match&&match[2]?Math.min(Number(match[2]),wav.length-1):wav.length-1;
      if(range&&(!match||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=wav.length)){
        res.writeHead(416,{'Content-Range':`bytes */${wav.length}`});
        return res.end();
      }
      const headers={'Content-Type':'audio/wav','Content-Length':end-start+1,'Accept-Ranges':'bytes','Cache-Control':'no-store'};
      if(range)headers['Content-Range']=`bytes ${start}-${end}/${wav.length}`;
      res.writeHead(range?206:200,headers);
      res.end(req.method === 'HEAD' ? undefined : wav.subarray(start,end+1));
      return;
    }
    return json(404, { error: 'Not found' });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const server = createDevServer();
  const previewMode = process.env.HIBIKI_PREVIEW_MODE === 'preview';
  server.listen(port, previewMode ? '0.0.0.0' : '127.0.0.1', () => {
    const mode = previewMode ? 'PREVIEW proxy' : 'LOCAL MOCK';
    console.log(`Hibiki ${mode} at http://127.0.0.1:${server.address().port}`);
    if (previewMode) {
      console.warn('Preview has no authentication or HTTPS. Anyone on the local network can read the library.');
      primaryNetworkAddress()
        .then(address => console.log(`Local network: http://${address}:${server.address().port}`))
        .catch(() => console.error('Unable to select a local-network URL. Check your network connection and VPN.'));
    }
  });
}
