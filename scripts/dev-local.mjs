import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLocalBackend } from '../src/local-backend.mjs';
import { createLocalAudioStore } from '../src/local-storage.mjs';
import { verifyAudio, readSnapshotManifest, snapshotAssetsFromDatabase } from './local-snapshot.mjs';
import {
  acquireLocalLock, createLocalPool, createSqlTag, databaseName, ensureLocalPostgres,
  localPaths, readDatabaseManifest, readLocalState
} from './local-database.mjs';
import { createLocalHandler } from './local-web.mjs';
import { createDevelopmentRenderQueue } from './dev-render-queue.mjs';
import { listenDevelopmentServers } from './dev-server.mjs';

const CLOUD_VARIABLES = /^(DATABASE_URL|HIBIKI_READONLY_DATABASE_URL|HIBIKI_AUDIO_BUCKET|AWS_|NEON_|VERCEL_)/;

export function validateLocalModeEnvironment(env) {
  if (env.HIBIKI_MODE !== 'LOCAL') throw new Error('LOCAL mode must be selected explicitly');
  const configuredCloudVariables = Object.keys(env).filter(name => CLOUD_VARIABLES.test(name) && env[name]);
  if (configuredCloudVariables.length)
    throw new Error('LOCAL mode refuses cloud credentials or Vercel configuration; use only local data and Azure Speech settings');
}

async function verifyWorkingCopy(paths, state) {
  const snapshot = join(paths.snapshots, state.snapshotId);
  await readSnapshotManifest(snapshot);
  const manifest = await readDatabaseManifest(databaseName(state.workingId));
  const assets = snapshotAssetsFromDatabase(manifest);
  const store = createLocalAudioStore(join(paths.working, state.workingId, 'audio'));
  for (const asset of assets) {
    const bytes = await store.get(asset.key);
    await verifyAudio(bytes, asset);
  }
}

export async function startLocalServer(env = process.env) {
  validateLocalModeEnvironment(env);
  const paths = localPaths(env);
  const release = await acquireLocalLock(paths, 'dev:local');
  let pool, servers, renderQueue;
  try {
    const state = await readLocalState(paths);
    if (!state) throw new Error('No verified local library exists; run npm run local:refresh first');
    await ensureLocalPostgres(paths, env);
    await verifyWorkingCopy(paths, state);
    pool = createLocalPool(databaseName(state.workingId));
    const sql = createSqlTag(pool);
    const audioRoot = join(paths.working, state.workingId, 'audio');
    const store = createLocalAudioStore(audioRoot);
    renderQueue = createDevelopmentRenderQueue({ sql, store, env, root: paths.root });
    const backend = createLocalBackend(sql, audioRoot, {
      env, startLongRender: renderQueue.startLongRender
    });
    const address = env.HIBIKI_LOCAL_ADDRESS;
    const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
    if (!env.HIBIKI_TLS_KEY || !env.HIBIKI_TLS_CERT)
      throw new Error('Local HTTPS certificate paths are missing');
    const handler = createLocalHandler({ address, port, backend });
    servers = await listenDevelopmentServers(handler, {
      address, port, keyPath: env.HIBIKI_TLS_KEY, certPath: env.HIBIKI_TLS_CERT
    });
    console.log(`Hibiki LOCAL: https://127.0.0.1:${port}`);
    console.log(`Trusted-LAN Safari: https://${address}:${port}`);
    console.warn('Unauthenticated LOCAL write access is available to devices that can reach this trusted LAN server.');
    console.warn('PostgreSQL is bound to 127.0.0.1 only. Stop this server before refresh or reset.');
    return {
      servers,
      async close() {
        await servers.close();
        await renderQueue.close();
        await pool.end();
        await release();
      }
    };
  } catch (error) {
    if (servers) await servers.close();
    if (renderQueue) await renderQueue.close();
    if (pool) await pool.end();
    await release();
    throw error;
  }
}

async function main() {
  const running = await startLocalServer();
  const close = async () => {
    try { await running.close(); process.exitCode = 0; }
    catch (error) { console.error(`Unable to stop local development cleanly: ${error.message}`); process.exitCode = 1; }
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(`LOCAL startup failed: ${error.message}`); process.exitCode = 1; });
