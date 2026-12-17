import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWav } from './wav.mjs';

export const MP3_PROFILE = Object.freeze({ bitrateKbps: 64, channels: 1, sampleRate: 24000 });
export const MP3_PROCESS_TIMEOUT_MS = 120000;
const MAX_MP3_FRAME_SAMPLES = 1152;
const MP3_CONTENT_TYPE = 'audio/mpeg';

function audioError(message, cause) {
  const error = Object.assign(new Error(message), { statusCode: 'audio_encode_failed' });
  if (cause) error.cause = cause;
  return error;
}

function mp3Profile(bytes) {
  let offset = 0;
  if (bytes.toString('ascii', 0, 3) === 'ID3') {
    if (bytes.length < 10 || bytes.subarray(6, 10).some(byte => byte > 127))
      throw Error('Invalid MP3 metadata header');
    const tagSize = bytes[6] * 0x200000 + bytes[7] * 0x4000 + bytes[8] * 0x80 + bytes[9];
    offset = 10 + tagSize + ((bytes[5] & 0x10) ? 10 : 0);
  }
  const searchEnd = Math.min(bytes.length - 4, offset + 16384);
  while (offset < searchEnd &&
      !(bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0)) offset++;
  if (offset >= searchEnd) throw Error('MP3 frame header is missing');

  const version = (bytes[offset + 1] >> 3) & 3;
  const layer = (bytes[offset + 1] >> 1) & 3;
  const bitrateIndex = bytes[offset + 2] >> 4;
  const sampleRateIndex = (bytes[offset + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3)
    throw Error('Unsupported MP3 frame header');
  const baseRate = [44100, 48000, 32000][sampleRateIndex];
  const sampleRate = version === 3 ? baseRate : version === 2 ? baseRate / 2 : baseRate / 4;
  const bitrateKbps = (version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bitrateIndex];
  const channels = ((bytes[offset + 3] >> 6) & 3) === 3 ? 1 : 2;
  const sideInfoBytes = version === 3 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17);
  const xingOffset = offset + 4 + sideInfoBytes;
  const marker = bytes.toString('ascii', xingOffset, xingOffset + 4);
  if (marker !== 'Info' && marker !== 'Xing') throw Error('MP3 Xing metadata is missing');
  return { sampleRate, channels, bitrateKbps, marker };
}

function runFfmpeg(binary, args, timeoutMs, operation) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16384 }, error => {
      if (!error) return resolve();
      const reason = error.code === 'ENOENT'
        ? `FFmpeg executable was not found; configure HIBIKI_FFMPEG_PATH or add ffmpeg to PATH`
        : error.killed ? `FFmpeg ${operation} timed out` : `FFmpeg ${operation} failed`;
      reject(audioError(reason, error));
    });
  });
}

function remainingMs(deadline) {
  const remaining = deadline - Date.now();
  if (remaining < 1) throw audioError('MP3 encoding or validation timed out');
  return remaining;
}

function deadlineFor(timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    throw audioError('Invalid MP3 processing timeout');
  return Date.now() + timeoutMs;
}

async function decodeMp3File(path, decodedPath, { binary, deadline }) {
  const bytes = await readFile(path);
  let profile;
  try {
    profile = mp3Profile(bytes);
  } catch (error) {
    throw audioError('MP3 output is missing valid Xing metadata', error);
  }
  if (profile.sampleRate !== MP3_PROFILE.sampleRate || profile.channels !== MP3_PROFILE.channels ||
      profile.bitrateKbps !== MP3_PROFILE.bitrateKbps)
    throw audioError('MP3 output does not match the required 64 kb/s mono 24 kHz profile');
  await runFfmpeg(binary, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-y',
    '-i', path, '-map', '0:a:0', '-f', 's16le', '-acodec', 'pcm_s16le', decodedPath
  ], remainingMs(deadline), 'MP3 validation');
  const decodedSize = (await stat(decodedPath)).size;
  remainingMs(deadline);
  if (decodedSize < 2 || decodedSize % 2 !== 0)
    throw audioError('MP3 output decoded to an invalid PCM frame count');
  return { ...profile, totalFrames: decodedSize / 2 };
}

async function withTemporaryDirectory(operation) {
  const directory = await mkdtemp(join(tmpdir(), 'hibiki-mp3-'));
  try {
    return await operation(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function inspectMp3(bytes, {
  binary = process.env.HIBIKI_FFMPEG_PATH || 'ffmpeg',
  timeoutMs = MP3_PROCESS_TIMEOUT_MS
} = {}) {
  const deadline = deadlineFor(timeoutMs);
  return withTemporaryDirectory(async directory => {
    const inputPath = join(directory, 'audio.mp3');
    const decodedPath = join(directory, 'decoded.pcm');
    await writeFile(inputPath, Buffer.from(bytes));
    const decoded = await decodeMp3File(inputPath, decodedPath, { binary, deadline });
    return {
      sampleRate: decoded.sampleRate,
      channels: decoded.channels,
      bitrateKbps: decoded.bitrateKbps,
      totalFrames: decoded.totalFrames
    };
  });
}

export async function encodeFinalWavToMp3(bytes, {
  binary = process.env.HIBIKI_FFMPEG_PATH || 'ffmpeg',
  timeoutMs = MP3_PROCESS_TIMEOUT_MS
} = {}) {
  const deadline = deadlineFor(timeoutMs);
  let wav;
  try {
    wav = readWav(bytes);
  } catch (error) {
    throw audioError('MP3 encoding requires a complete WAV input', error);
  }
  if (wav.channels !== MP3_PROFILE.channels || wav.rate !== MP3_PROFILE.sampleRate ||
      wav.data.length % (wav.channels * 2) !== 0)
    throw audioError('MP3 encoding requires mono 24 kHz PCM');
  const sourceFrames = wav.data.length / (wav.channels * 2);
  try {
    return await withTemporaryDirectory(async directory => {
      const wavPath = join(directory, 'assembled.wav');
      const mp3Path = join(directory, 'episode.mp3');
      const decodedPath = join(directory, 'decoded.pcm');
      await writeFile(wavPath, bytes);
      await runFfmpeg(binary, [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-y',
        '-i', wavPath, '-map', '0:a:0', '-map_metadata', '-1', '-c:a', 'libmp3lame',
        '-b:a', `${MP3_PROFILE.bitrateKbps}k`, '-abr', '0', '-ar', String(MP3_PROFILE.sampleRate),
        '-ac', String(MP3_PROFILE.channels), '-write_xing', '1', '-id3v2_version', '0',
        '-f', 'mp3', mp3Path
      ], remainingMs(deadline), 'MP3 encoding');
      const bytesOut = await readFile(mp3Path);
      const decoded = await decodeMp3File(mp3Path, decodedPath, { binary, deadline });
      if (decoded.totalFrames < sourceFrames ||
          decoded.totalFrames - sourceFrames > MAX_MP3_FRAME_SAMPLES)
        throw audioError('MP3 decoded duration differs from the assembled WAV by more than encoder padding');
      return {
        bytes: bytesOut,
        sourceFrames,
        decodedFrames: decoded.totalFrames,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        bitrateKbps: decoded.bitrateKbps
      };
    });
  } catch (error) {
    if (error?.statusCode === 'audio_encode_failed') throw error;
    throw audioError('Unable to complete MP3 encoding', error);
  }
}

export function preparePublishedMp3(encoded, sourceFrames, timeline) {
  if (!encoded || !Buffer.isBuffer(encoded.bytes) || encoded.bytes.length < 4 ||
      encoded.bytes.toString('ascii', 0, 4) === 'RIFF' ||
      encoded.sampleRate !== MP3_PROFILE.sampleRate || encoded.channels !== MP3_PROFILE.channels ||
      encoded.bitrateKbps !== MP3_PROFILE.bitrateKbps ||
      encoded.sourceFrames !== sourceFrames ||
      !Number.isSafeInteger(encoded.decodedFrames) || encoded.decodedFrames < sourceFrames ||
      encoded.decodedFrames - sourceFrames > MAX_MP3_FRAME_SAMPLES)
    throw audioError('Encoded MP3 metadata does not match the assembled audio');
  const durationMs = Math.round(encoded.decodedFrames * 1000 / MP3_PROFILE.sampleRate);
  const audioSha256 = createHash('sha256').update(encoded.bytes).digest('hex');
  let audioTimeline = timeline;
  if (timeline) {
    if (timeline.sampleRate !== MP3_PROFILE.sampleRate || timeline.totalFrames !== sourceFrames)
      throw audioError('Encoded MP3 timeline does not match the assembled audio');
    audioTimeline = {
      ...timeline,
      audioSha256,
      totalFrames: encoded.decodedFrames,
      codecPaddingFrames: encoded.decodedFrames - sourceFrames
    };
  }
  return { bytes: encoded.bytes, durationMs, audioSha256, audioTimeline };
}

export const MP3_AUDIO_CONTENT_TYPE = MP3_CONTENT_TYPE;
