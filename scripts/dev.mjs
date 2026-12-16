// Local, read-only UI preview. The mock is the default; Preview mode is opt-in.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import lesson from '../examples/first-lesson.mjs';
import { createDevReload } from './dev-reload.mjs';
import { listLibraryPage } from '../src/catalog.mjs';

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

export function createDevServer({ htmlPath, uiPath, artworkPath } = {}) {
  const reload = createDevReload({ htmlPath, uiPath, artworkPath });
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control','no-store');
    function send(status, type, body) {
      const data = body == null ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': data ? data.length : 0 });
      res.end(req.method === 'HEAD' ? undefined : data);
    }
    function json(status, value) { send(status, 'application/json; charset=utf-8', JSON.stringify(value)); }
    if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'Local UI is read-only' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      try { return send(200, 'text/html; charset=utf-8', await reload.html()); }
      catch { return json(500, { error: 'Unable to read index.html' }); }
    }
    if (url.pathname === '/__dev/version' || url.pathname === '/__dev/reload.js') {
      try {
        return send(200, url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/plain; charset=utf-8',
          url.pathname.endsWith('.js') ? await reload.client() : await reload.version());
      } catch {
        return json(500, { error: 'Local reload monitoring unavailable' });
      }
    }
    if (url.pathname === '/ui.mjs') return send(200, 'text/javascript; charset=utf-8', await readFile(uiPath ?? new URL('../ui.mjs', import.meta.url)));
    if (url.pathname === '/hibiki-artwork.svg') return send(200, 'image/svg+xml', await readFile(artworkPath ?? new URL('../hibiki-artwork.svg', import.meta.url)));
    if (url.pathname === '/api/library') {
      const requested = url.searchParams.get('id');
      if (!requested) {
        const search = url.searchParams.get('search') ?? '';
        const category = url.searchParams.get('category') ?? '';
        const sort = url.searchParams.get('sort') ?? 'newest';
        if (search.length > 160 || category.length > 80 || !['newest', 'oldest', 'title'].includes(sort)) return json(400, { error: 'Invalid search' });
        const matches = (metadata.title + ' ' + metadata.description).toLocaleLowerCase().includes(search.toLocaleLowerCase()) &&
          (!category || metadata.categories.includes(category));
        try {
          const page = await listLibraryPage({ list: async ({ offset, limit }) => (matches ? [metadata] : []).slice(offset, offset + limit) },
            { offset: url.searchParams.get('offset') ?? 0 });
          return json(200, { ...page, categories: metadata.categories.map(category => ({ category, episodes: 1 })) });
        } catch {
          return json(400, { error: 'Invalid library offset' });
        }
      }
      if (requested !== id) return json(404, { error: 'Episode unavailable' });
      return json(200, { ...metadata, script: lesson, audio_timeline: mockTimeline, audio_timeline_revision:1, audioUrl: '/mock-audio.wav' });
    }
    if (url.pathname === '/mock-audio.wav') {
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
  server.listen(port, '127.0.0.1', () => {
    console.log(`Hibiki LOCAL MOCK at http://127.0.0.1:${server.address().port}`);
  });
}
