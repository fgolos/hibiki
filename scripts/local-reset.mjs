import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  acquireLocalLock, databaseName, dropDatabase, ensureLocalPostgres, localPaths,
  newWorkId, readDatabaseManifest, readLocalState, restoreDatabase, writeLocalState
} from './local-database.mjs';
import {
  assertNoUnsyncedEpisodes, copySnapshotAudio, manifestFingerprint, readSnapshotManifest,
  snapshotAssetsFromDatabase, snapshotAssetsMatch
} from './local-snapshot.mjs';

export async function resetLocalLibrary(env = process.env) {
  const paths = localPaths(env);
  const release = await acquireLocalLock(paths, 'local:reset');
  let stageRoot, stagedDb, promoted = false;
  try {
    await ensureLocalPostgres(paths, env);
    const state = await readLocalState(paths);
    if (!state) throw new Error('No verified local snapshot exists; run npm run local:refresh first');

    const snapshot = join(paths.snapshots, state.snapshotId);
    const manifest = await readSnapshotManifest(snapshot);
    const working = await readDatabaseManifest(databaseName(state.workingId));
    assertNoUnsyncedEpisodes(working, manifest);
    const workingId = newWorkId();
    stagedDb = databaseName(workingId);
    stageRoot = join(paths.staging, workingId);
    const stageWorking = join(stageRoot, 'working');
    const workingPath = join(paths.working, workingId);

    const dumpPath = join(snapshot, 'database.dump');
    await restoreDatabase(dumpPath, stagedDb, env);
    const restored = await readDatabaseManifest(stagedDb);
    if (manifestFingerprint(restored) !== manifest.fingerprint)
      throw new Error('Verified snapshot database does not match its saved manifest');
    const expectedAssets = snapshotAssetsFromDatabase(restored);
    if (!snapshotAssetsMatch(expectedAssets, manifest.assets))
      throw new Error('Verified snapshot audio inventory does not match its database');
    await copySnapshotAudio(snapshot, join(stageWorking, 'audio'), manifest.assets);

    await mkdir(paths.working, { recursive: true });
    await rename(stageWorking, workingPath);
    try {
      await writeLocalState(paths, { version: 1, snapshotId: state.snapshotId, workingId });
      promoted = true;
    } catch (error) {
      const current = await readLocalState(paths);
      if (current?.snapshotId === state.snapshotId && current?.workingId === workingId) {
        promoted = true;
      } else {
        await rm(workingPath, { recursive: true, force: true });
        throw error;
      }
    }

    try {
      await dropDatabase(databaseName(state.workingId));
      await rm(join(paths.working, state.workingId), { recursive: true, force: true });
      await rm(stageRoot, { recursive: true, force: true });
    } catch {
      console.warn('The previous local working copy could not be fully removed; the restored copy is active.');
    }
    console.log(`Local working library restored from verified snapshot ${state.snapshotId}.`);
    return { snapshotId: state.snapshotId, workingId };
  } catch (error) {
    if (!promoted && stagedDb) {
      try { await dropDatabase(stagedDb); }
      catch { console.warn('The unactivated local reset database could not be removed.'); }
    }
    if (!promoted && stageRoot) {
      try { await rm(stageRoot, { recursive: true, force: true }); }
      catch { console.warn('Local reset staging files could not be removed.'); }
    }
    throw error;
  } finally {
    await release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  resetLocalLibrary().catch(error => {
    console.error(`Local reset failed: ${error.message}`);
    process.exitCode = 1;
  });
}
