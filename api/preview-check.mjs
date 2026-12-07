import { neon } from '@neondatabase/serverless';
import { audioStorage } from '../src/storage.mjs';

// Fixed synthetic fixture: one second of 8 kHz mono PCM silence, no paid TTS.
function silenceWav() {
  const b = Buffer.alloc(44 + 16000);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36);
  b.writeUInt32LE(16000, 40);
  return b;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // Intentionally unavailable in production. Vercel Authentication protects preview.
  if (process.env.VERCEL_ENV !== 'preview') return res.status(404).end();
  if (req.method !== 'GET') return res.status(405).end();
  const checks = { database: false, upload: false, private: false, download: false, byteRange: false };
  try {
    const sql = neon(process.env.DATABASE_URL);
    const rows = await sql`SELECT count(*)::integer AS episodes FROM episodes`;
    checks.database = Number.isInteger(rows[0].episodes);
    const storage = audioStorage();
    const key = '_checks/silence.wav';
    const audio = silenceWav();
    // Same fixed key and bytes for every probe; no user data or new object proliferation.
    await storage.put(key, audio, 'audio/wav');
    checks.upload = true;
    const url = await storage.url(key, 60);
    const anonymous = new URL(url); anonymous.search = '';
    const denied = await fetch(anonymous);
    checks.private = [401, 403, 404].includes(denied.status);
    const downloaded = await fetch(url);
    checks.download = downloaded.ok && Buffer.from(await downloaded.arrayBuffer()).equals(audio);
    const range = await fetch(url, { headers: { Range: 'bytes=0-43' } });
    checks.byteRange = range.status === 206 &&
      range.headers.get('content-range') === 'bytes 0-43/' + audio.length &&
      Buffer.from(await range.arrayBuffer()).equals(audio.subarray(0, 44));
  } catch {
    // Do not expose secrets, endpoints, signed URLs or driver errors.
  }
  const ok = Object.values(checks).every(Boolean);
  return res.status(ok ? 200 : 503).json({ ok, checks });
}
