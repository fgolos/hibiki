import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import lesson from '../examples/first-lesson.mjs';
import { createDevReload } from './dev-reload.mjs';
import { createLocalHandler } from './local-web.mjs';
import { listenDevelopmentServers } from './dev-server.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const durationMs = 6000;
const rate = 24000;
const bytes = rate * durationMs / 1000 * 2;
const wav = Buffer.alloc(44 + bytes);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
const audioSha256 = createHash('sha256').update(wav).digest('hex');
const metadata = {
  id,
  title: 'MOCK — ' + lesson.title,
  description: 'Offline interface fixture. The six-second audio is silence, not a rendered lesson.',
  categories: lesson.categories,
  status: 'ready',
  duration_ms: durationMs,
  generated_at: '2026-12-08T09:04:00Z',
  audio_sha256: audioSha256,
  audio_key: 'mock-audio.wav'
};
const mockTimeline = {
  version: 1,
  sampleRate: rate,
  totalFrames: bytes / 2,
  audioSha256,
  segments: lesson.utterances.map((utterance, index) => {
    const startFrame = index * bytes / 2 / lesson.utterances.length;
    const endFrame = (index + 1) * bytes / 2 / lesson.utterances.length;
    return { utteranceId: utterance.id, startFrame, speechEndFrame: endFrame, cueEndFrame: endFrame, endFrame };
  })
};

export function createMockBackend() {
  return {
    mode: 'MOCK',
    async list({ search = '', category = '', sort = 'newest', offset = 0 } = {}) {
      const matches = (metadata.title + ' ' + metadata.description).toLocaleLowerCase().includes(search.toLocaleLowerCase()) &&
        (!category || metadata.categories.includes(category));
      const rows = matches ? [{ ...metadata }] : [];
      if (sort === 'title') rows.sort((a, b) => a.title.localeCompare(b.title));
      if (sort === 'oldest') rows.reverse();
      const start = typeof offset === 'string' ? Number(offset) : offset;
      return {
        episodes: rows.slice(start, start + 50),
        nextOffset: rows.length > start + 50 ? start + 50 : null
      };
    },
    async listCategories() {
      return metadata.categories.map(category => ({ category, episodes: 1 }));
    },
    async get(episodeId) {
      return episodeId === id
        ? { ...metadata, script: lesson, audio_timeline: mockTimeline }
        : null;
    },
    async getRenderProgress(episodeId) {
      return episodeId === id ? { id, status: 'ready', render_progress: null } : null;
    },
    async audioBytes() {
      return wav;
    }
  };
}

export function createDevServer(options = {}) {
  const reload = createDevReload(options);
  const backend = options.backend ?? createMockBackend();
  let handler;
  const server = createServer((req, res) => {
    if (!handler) {
      handler = createLocalHandler({
        address: options.address ?? '192.168.10.2',
        port: server.address().port,
        backend,
        reload
      });
    }
    return handler(req, res);
  });
  return server;
}

async function main() {
  const env = process.env;
  if (env.HIBIKI_MODE !== 'MOCK' || !env.HIBIKI_LOCAL_ADDRESS ||
      !env.HIBIKI_TLS_KEY || !env.HIBIKI_TLS_CERT)
    throw new Error('MOCK mode must be started by the common local HTTPS launcher');
  const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
  const handler = createLocalHandler({
    address: env.HIBIKI_LOCAL_ADDRESS,
    port,
    backend: createMockBackend()
  });
  const servers = await listenDevelopmentServers(handler, {
    address: env.HIBIKI_LOCAL_ADDRESS,
    port,
    keyPath: env.HIBIKI_TLS_KEY,
    certPath: env.HIBIKI_TLS_CERT
  });
  console.log(`Hibiki MOCK: https://127.0.0.1:${port}`);
  console.log(`Trusted-LAN Safari: https://${env.HIBIKI_LOCAL_ADDRESS}:${port}`);
  const close = async () => {
    try { await servers.close(); process.exitCode = 0; }
    catch (error) { console.error(`Unable to stop MOCK development cleanly: ${error.message}`); process.exitCode = 1; }
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(`MOCK startup failed: ${error.message}`); process.exitCode = 1; });
