import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { audioStorage } from '../src/storage.mjs';
import { localObjectName } from '../src/local-storage.mjs';
import { validateDevelopmentTargets } from './dev-https.mjs';
import {
  assertNoUnsyncedEpisodes, manifestFingerprint, readSnapshotManifest, snapshotAssetsFromDatabase, verifyAudio
} from './local-snapshot.mjs';
import {
  acquireLocalLock, createLocalPool, databaseName, dropDatabase, ensureLocalPostgres,
  localPaths, newWorkId, readDatabaseManifest, readLocalState, restoreDatabase, writeLocalState
} from './local-database.mjs';

const { Client } = pg;
const REFRESH_AUDIO_TIMEOUT_MS = 5 * 60 * 1000;

export function assertSourceUnchanged(before, after) {
  if (manifestFingerprint(before) !== manifestFingerprint(after))
    throw new Error('DEV library changed during refresh; the existing local snapshot was preserved');
}

export function sourceConfig(env) {
  const sourceUrl = env.HIBIKI_READONLY_DATABASE_URL;
  if (!sourceUrl)
    throw new Error('Set HIBIKI_READONLY_DATABASE_URL to the direct DEV connection for hibiki_copilot_reader');
  const url = new URL(sourceUrl);
  const readonlyEnv = { ...env, DATABASE_URL: sourceUrl };
  validateDevelopmentTargets(readonlyEnv);
  const user = decodeURIComponent(url.username);
  if (user !== 'hibiki_copilot_reader')
    throw new Error('Local refresh requires the hibiki_copilot_reader role');
  if (url.hostname.split('.')[0].endsWith('-pooler'))
    throw new Error('Local refresh requires a direct, non-pooled DEV database connection');
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user,
    password: decodeURIComponent(url.password)
  };
}

async function readSourceManifest(config) {
  const client = new Client({
    ...config,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
    application_name: 'hibiki-local-refresh-readonly'
  });
  let inTransaction = false;
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    inTransaction = true;
    const { rows: [identity] } = await client.query(
      'SELECT current_database() AS database, current_user AS role, current_setting(\'transaction_read_only\') AS read_only'
    );
    if (identity.database !== 'hibiki' || identity.role !== 'hibiki_copilot_reader' ||
        identity.read_only !== 'on')
      throw new Error('Remote refresh connection is not the read-only Hibiki DEV database');
    // Normalize JSON-rendered timestamps so DEV and local snapshot fingerprints match.
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const [episodes, jobs] = await Promise.all([
      client.query('SELECT to_jsonb(e) AS row FROM episodes e ORDER BY id'),
      client.query('SELECT to_jsonb(j) AS row FROM render_jobs j ORDER BY id')
    ]);
    const manifest = {
      episodes: episodes.rows.map(row => row.row),
      jobs: jobs.rows.map(row => row.row)
    };
    await client.query('COMMIT');
    inTransaction = false;
    return manifest;
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'DEV read-only snapshot failed and could not be rolled back');
      }
    }
    throw error;
  } finally {
    await client.end();
  }
}

function run(binary, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('Unable to start PostgreSQL dump utility')));
    child.once('close', code => code === 0
      ? resolve()
      : reject(new Error(`PostgreSQL dump failed with exit code ${code}`)));
  });
}

function dumpEnvironment(config) {
  return {
    ...process.env,
    PGHOST: config.host,
    PGPORT: String(config.port),
    PGDATABASE: config.database,
    PGUSER: config.user,
    PGPASSWORD: config.password,
    PGSSLMODE: 'require',
    PGOPTIONS: '-c default_transaction_read_only=on',
    PGAPPNAME: 'hibiki-local-refresh-readonly'
  };
}

async function dumpDatabase(paths, config, destination, env) {
  const bin = await ensureLocalPostgres(paths, env);
  await run(bin.bin('pg_dump'), [
    '--format=custom', '--no-owner', '--no-privileges', '--file', destination,
    '--dbname', config.database
  ], dumpEnvironment(config));
}

export async function stageAudio(assets, previousSnapshot, stageSnapshot, stageWorking, env, storage = audioStorage(env)) {
  const cacheDirectory = join(stageSnapshot, 'audio-cache');
  const workingDirectory = join(stageWorking, 'audio');
  await Promise.all([mkdir(cacheDirectory, { recursive: true }), mkdir(workingDirectory, { recursive: true })]);
  const oldCache = previousSnapshot ? join(previousSnapshot, 'audio-cache') : null;
  const byDigest = new Map();
  const stats = { downloadedAssets: 0, reusedAssets: 0, downloadedBytes: 0 };

  for (const asset of assets) {
    let bytes = byDigest.get(asset.sha256);
    if (bytes) stats.reusedAssets++;
    if (!bytes) {
      const cached = oldCache ? join(oldCache, asset.sha256 + '.bin') : null;
      if (cached) {
        try {
          bytes = await readFile(cached);
          await verifyAudio(bytes, asset);
          stats.reusedAssets++;
        } catch (error) {
          if (error.code !== 'ENOENT' && !/checksum|duration|WAV/.test(error.message)) throw error;
          bytes = null;
        }
      }
      if (!bytes) {
        try {
          bytes = Buffer.from(await storage.get(asset.key, { timeoutMs: REFRESH_AUDIO_TIMEOUT_MS }));
          await verifyAudio(bytes, asset);
        } catch {
          throw new Error('Unable to download or verify a DEV audio object; refresh was not activated');
        }
        stats.downloadedAssets++;
        stats.downloadedBytes += bytes.length;
      }
      byDigest.set(asset.sha256, bytes);
      await writeFile(join(cacheDirectory, asset.sha256 + '.bin'), bytes, { flag: 'wx' });
    }
    const localAudio = join(workingDirectory, asset.keyHash + '.bin');
    try {
      await copyFile(join(cacheDirectory, asset.sha256 + '.bin'), localAudio);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return stats;
}

async function restoreAndVerify(dumpPath, manifest, workingId, env) {
  const name = databaseName(workingId);
  try {
    await restoreDatabase(dumpPath, name, env);
    const restored = await readDatabaseManifest(name);
    const expectedFingerprint = typeof manifest === 'string' ? manifest : manifestFingerprint(manifest);
    if (manifestFingerprint(restored) !== expectedFingerprint)
      throw new Error('Restored database does not match the DEV library snapshot');
    return name;
  } catch (error) {
    try { await dropDatabase(name); }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Local database restore failed and its staging database could not be removed');
    }
    throw error;
  }
}

async function promote(paths, stageRoot, snapshotId, workingId) {
  const stagedSnapshot = join(stageRoot, 'snapshot');
  const stagedWorking = join(stageRoot, 'working');
  const snapshotPath = join(paths.snapshots, snapshotId);
  const workingPath = join(paths.working, workingId);
  await mkdir(paths.snapshots, { recursive: true });
  await mkdir(paths.working, { recursive: true });
  await rename(stagedSnapshot, snapshotPath);
  try {
    await rename(stagedWorking, workingPath);
    const state = { version: 1, snapshotId, workingId };
    await writeLocalState(paths, state);
    return state;
  } catch (error) {
    const current = await readLocalState(paths);
    if (current?.snapshotId === snapshotId && current?.workingId === workingId) return current;
    try {
      await Promise.all([
        rm(snapshotPath, { recursive: true, force: true }),
        rm(workingPath, { recursive: true, force: true })
      ]);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Local snapshot activation failed and staged files could not be removed');
    }
    throw error;
  }
}

async function removePrevious(paths, oldState) {
  if (!oldState) return;
  try {
    await dropDatabase(databaseName(oldState.workingId));
    await rm(join(paths.working, oldState.workingId), { recursive: true, force: true });
    await rm(join(paths.snapshots, oldState.snapshotId), { recursive: true, force: true });
  } catch {
    console.warn('A superseded local working copy could not be removed; the new verified copy is active.');
  }
}

export async function assertWorkingLibrarySynchronized(paths, state, readWorking = readDatabaseManifest) {
  const baseline = await readSnapshotManifest(join(paths.snapshots, state.snapshotId));
  const working = await readWorking(databaseName(state.workingId));
  assertNoUnsyncedEpisodes(working, baseline);
}

function bytesText(value) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MiB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

export async function refreshLocalLibrary(env = process.env) {
  const config = sourceConfig(env);
  const paths = localPaths(env);
  const release = await acquireLocalLock(paths, 'local:refresh');
  let stageRoot, stagedDb, promoted = false;
  try {
    await ensureLocalPostgres(paths, env);
    const oldState = await readLocalState(paths);
    if (oldState) await assertWorkingLibrarySynchronized(paths, oldState);
    const before = await readSourceManifest(config);
    const snapshotId = newWorkId();
    const workingId = newWorkId();
    stageRoot = join(paths.staging, snapshotId);
    const stageSnapshot = join(stageRoot, 'snapshot');
    const stageWorking = join(stageRoot, 'working');
    await Promise.all([
      mkdir(join(stageSnapshot, 'audio-cache'), { recursive: true }),
      mkdir(join(stageWorking, 'audio'), { recursive: true })
    ]);
    const dumpPath = join(stageSnapshot, 'database.dump');
    await dumpDatabase(paths, config, dumpPath, env);
    const assets = snapshotAssetsFromDatabase(before);
    const audioStats = await stageAudio(
      assets,
      oldState ? join(paths.snapshots, oldState.snapshotId) : null,
      stageSnapshot, stageWorking, env
    );
    const after = await readSourceManifest(config);
    assertSourceUnchanged(before, after);
    const dumpStats = await stat(dumpPath);
    const manifest = {
      version: 1,
      fingerprint: manifestFingerprint(after),
      episodeIds: after.episodes.map(episode => episode.id).sort(),
      assets: assets.map(({ keyHash, sha256, durationMs }) => ({ keyHash, sha256, durationMs }))
    };
    await writeFile(join(stageSnapshot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    stagedDb = await restoreAndVerify(dumpPath, after, workingId, env);
    for (const asset of assets) {
      const bytes = await readFile(join(stageSnapshot, 'audio-cache', asset.sha256 + '.bin'));
      await verifyAudio(bytes, asset);
    }
    const state = await promote(paths, stageRoot, snapshotId, workingId);
    promoted = true;
    await removePrevious(paths, oldState);
    try { await rm(stageRoot, { recursive: true, force: true }); }
    catch { console.warn('Local staging files could not be removed after activation.'); }
    const total = audioStats.downloadedBytes + dumpStats.size;
    console.log(`Local library refreshed: ${assets.length} audio assets verified.`);
    console.log(`Downloaded: ${audioStats.downloadedAssets} (${bytesText(audioStats.downloadedBytes)}); reused: ${audioStats.reusedAssets}.`);
    console.log(`Approximate transfer: ${bytesText(total)} (audio bytes plus compressed database dump).`);
    console.log(`Snapshot: ${state.snapshotId}`);
    return { ...audioStats, assets: assets.length, dumpBytes: dumpStats.size, state };
  } catch (error) {
    if (!promoted && stagedDb) {
      try { await dropDatabase(stagedDb); }
      catch { console.warn('The unactivated local staging database could not be removed.'); }
    }
    if (!promoted && stageRoot) {
      try { await rm(stageRoot, { recursive: true, force: true }); }
      catch { console.warn('Local staging files could not be removed.'); }
    }
    throw error;
  } finally {
    await release();
  }
}
