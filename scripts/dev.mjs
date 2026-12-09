// Local, read-only UI preview: no credentials, database, or TTS calls.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import lesson from '../examples/first-lesson.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const durationMs = 6000;
const metadata = {
  id, title: 'LOCAL MOCK — ' + lesson.title,
  description: 'Локальный пример для разработки интерфейса. Аудио — 6 секунд тишины, не настоящая озвучка.',
  categories: lesson.categories, status: 'ready',
  revision: 1, active_revision: 1, duration_ms: durationMs, generated_at: "2026-12-08T09:04:00Z",
};
const htmlPath = new URL('../index.html', import.meta.url);
const rate = 24000;
const bytes = rate * durationMs / 1000 * 2;
const wav = Buffer.alloc(44 + bytes);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(bytes, 40);

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  function send(status, type, body) {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  function json(status, value) { send(status, 'application/json; charset=utf-8', JSON.stringify(value)); }
  if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'Local mock is read-only' });
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    try { return send(200, 'text/html; charset=utf-8', await readFile(htmlPath)); }
    catch { return json(500, { error: 'Unable to read index.html' }); }
  }
  if (url.pathname === '/ui.mjs') return send(200, 'text/javascript; charset=utf-8', await readFile(new URL('../ui.mjs', import.meta.url)));
  if (url.pathname === '/api/library') {
    const requested = url.searchParams.get('id');
    if (!requested) return json(200, { episodes: [metadata] });
    if (requested !== id) return json(404, { error: 'Not found' });
    return json(200, { ...metadata, script: lesson, audioUrl: '/mock-audio.wav' });
  }
  if (url.pathname === '/mock-audio.wav') return send(200, 'audio/wav', wav);
  return json(404, { error: 'Not found' });
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '127.0.0.1', () => console.log('Hibiki LOCAL MOCK at http://127.0.0.1:' + server.address().port + ' (no cloud access)'));
