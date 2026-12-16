import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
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
  const paths = localPaths(env);
  const release = await acquireLocalLock(paths, 'dev:local');
  let pool;
  const servers = [];
  try {
    const state = await readLocalState(paths);
    if (!state) throw new Error('No verified local library exists; run npm run local:refresh first');
    await ensureLocalPostgres(paths, env);
    await verifyWorkingCopy(paths, state);
    pool = createLocalPool(databaseName(state.workingId));
    const backend = createLocalBackend(
      createSqlTag(pool),
      join(paths.working, state.workingId, 'audio')
    );
    const address = env.HIBIKI_LOCAL_ADDRESS;
    const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
    if (!env.HIBIKI_TLS_KEY || !env.HIBIKI_TLS_CERT)
      throw new Error('Local HTTPS certificate paths are missing');
    const [key, cert] = await Promise.all([
      readFile(env.HIBIKI_TLS_KEY),
      readFile(env.HIBIKI_TLS_CERT)
    ]);
    const handler = createLocalHandler({ address, port, backend });
    for (const bindAddress of [address, '127.0.0.1']) {
      const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, handler);
      servers.push(server);
      await new Promise((resolve, reject) => {
        const onError = error => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, bindAddress);
      });
    }
    console.log(`Hibiki offline local: https://127.0.0.1:${port}`);
    console.log(`Trusted-LAN Safari: https://${address}:${port}`);
    console.warn('Unauthenticated write access is available to devices that can reach this trusted LAN server.');
    console.warn('PostgreSQL is bound to 127.0.0.1 only. Stop this server before refresh or reset.');
    return {
      server: servers[0],
      async close() {
        await Promise.all(servers.map(server =>
          new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
        ));
        await pool.end();
        await release();
      }
    };
  } catch (error) {
    await Promise.all(servers.filter(server => server.listening).map(server =>
      new Promise(resolve => server.close(resolve))
    ));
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
  main().catch(error => { console.error(`Offline local startup failed: ${error.message}`); process.exitCode = 1; });
