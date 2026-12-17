import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { localObjectName } from '../src/local-storage.mjs';
import { inspectMp3 } from '../src/mp3.mjs';
import { readWav } from '../src/wav.mjs';

const HASH = /^[a-f0-9]{64}$/;

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object')
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

export function manifestFingerprint(manifest) {
  return createHash('sha256').update(stable(manifest)).digest('hex');
}

export function assertNoUnsyncedEpisodes(working, snapshot) {
  const workingIds = new Set(working.episodes.map(episode => episode.id));
  if (!Array.isArray(snapshot.episodeIds)) {
    if (manifestFingerprint(working) !== snapshot.fingerprint)
      throw new Error('Local snapshot predates authoring protection; preserve the working library before refresh or reset');
    return;
  }
  const snapshotIds = new Set(snapshot.episodeIds);
  const unsynced = [...workingIds].filter(id => !snapshotIds.has(id));
  if (unsynced.length)
    throw new Error(`Local refresh/reset blocked: back up or explicitly delete ${unsynced.length} unsynchronized episode(s) first`);
}

export function snapshotAssetsFromDatabase(manifest) {
  const objects = new Map();
  for (const episode of manifest.episodes) {
    if (episode.status === 'ready' &&
        (!episode.audio_key || !HASH.test(episode.audio_sha256 ?? '') ||
          !Number.isSafeInteger(Number(episode.duration_ms)) || Number(episode.duration_ms) <= 0))
      throw new Error('DEV contains a ready episode with incomplete audio metadata');
    if (!episode.audio_key) continue;
    if (!HASH.test(episode.audio_sha256 ?? '') || !Number.isSafeInteger(Number(episode.duration_ms)) ||
        Number(episode.duration_ms) <= 0)
      throw new Error('DEV contains invalid audio metadata');
    if (episode.audio_timeline?.audioSha256 &&
        episode.audio_timeline.audioSha256 !== episode.audio_sha256)
      throw new Error('DEV audio timeline checksum does not match the episode');
    const item = snapshotAssetForKey(episode.audio_key, episode.audio_sha256, Number(episode.duration_ms));
    const prior = objects.get(item.key);
    if (prior && (prior.sha256 !== item.sha256 || prior.durationMs !== item.durationMs))
      throw new Error('DEV refers to one audio object with conflicting metadata');
    objects.set(item.key, item);
  }
  return [...objects.values()].sort((a, b) => a.keyHash.localeCompare(b.keyHash));
}

export function snapshotAssetsMatch(expected, saved) {
  return stable(expected.map(({ keyHash, sha256, durationMs }) => ({ keyHash, sha256, durationMs }))) ===
    stable(saved.map(({ keyHash, sha256, durationMs }) => ({ keyHash, sha256, durationMs })));
}

export async function verifyAudio(bytes, asset) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) throw new Error('Audio checksum does not match the database');
  if (bytes.toString('ascii', 0, 4) === 'RIFF') {
    let wav;
    try {
      wav = readWav(bytes);
    } catch {
      throw new Error('Audio is not a complete PCM WAV file');
    }
    const durationMs = Math.round(wav.data.length / (wav.channels * 2) * 1000 / wav.rate);
    if (durationMs !== asset.durationMs) throw new Error('Audio duration does not match the database');
    return;
  }
  const mp3 = await inspectMp3(bytes);
  const durationMs = Math.round(mp3.totalFrames * 1000 / mp3.sampleRate);
  if (durationMs !== asset.durationMs) throw new Error('Audio duration does not match the database');
}

export async function readSnapshotManifest(snapshot) {
  let manifest;
  let contents;
  try {
    contents = await readFile(join(snapshot, 'manifest.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Verified local snapshot metadata is missing');
    throw error;
  }
  try {
    manifest = JSON.parse(contents);
  } catch {
    throw new Error('Verified local snapshot metadata is invalid');
  }
  if (manifest?.version !== 1 || !HASH.test(manifest.fingerprint ?? '') || !Array.isArray(manifest.assets))
    throw new Error('Verified local snapshot metadata is invalid');
  if (manifest.episodeIds !== undefined &&
      (!Array.isArray(manifest.episodeIds) ||
       manifest.episodeIds.some(id => typeof id !== 'string' ||
         !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) ||
       new Set(manifest.episodeIds).size !== manifest.episodeIds.length))
    throw new Error('Verified local episode inventory is invalid');
  for (const asset of manifest.assets) {
    if (!asset || !/^[a-f0-9]{64}$/.test(asset.keyHash ?? '') ||
        !HASH.test(asset.sha256 ?? '') || !Number.isSafeInteger(asset.durationMs) || asset.durationMs <= 0)
      throw new Error('Verified local audio manifest is invalid');
  }
  if (new Set(manifest.assets.map(asset => asset.keyHash)).size !== manifest.assets.length)
    throw new Error('Verified local audio manifest contains duplicate objects');
  return manifest;
}

export async function copySnapshotAudio(snapshot, workingAudio, assets) {
  const cache = join(snapshot, 'audio-cache');
  const names = await readdir(cache);
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.bin$/.test(name))
      throw new Error('Verified local audio cache contains an invalid entry');
  }
  await mkdir(workingAudio, { recursive: true });
  for (const asset of assets) {
    const bytes = await readFile(join(cache, asset.sha256 + '.bin'));
    await verifyAudio(bytes, asset);
    await copyFile(join(cache, asset.sha256 + '.bin'), join(workingAudio, asset.keyHash + '.bin'));
  }
}

export function snapshotAssetForKey(key, sha256, durationMs) {
  return {
    key,
    keyHash: localObjectName(key).slice(0, -4),
    sha256,
    durationMs
  };
}
