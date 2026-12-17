import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { finalizeRender, renderBatch } from '../src/long-render-worker.mjs';

export async function acquireSpeechLock(path) {
  await mkdir(dirname(path), { recursive: true });
  while (true) {
    const token = randomUUID();
    const markerPath = join(path, `${token}.json`);
    let createdDirectory = false;
    try {
      await mkdir(path);
      createdDirectory = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }

    if (createdDirectory) {
      let handle;
      let markerCreated = false;
      try {
        handle = await open(markerPath, 'wx');
        markerCreated = true;
        await handle.writeFile(JSON.stringify({ pid: process.pid, token }) + '\n');
        await handle.close();
        return async () => {
          try {
            const current = JSON.parse(await readFile(markerPath, 'utf8'));
            if (current.token !== token) return;
            await rm(markerPath);
            try { await rmdir(path); }
            catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error; }
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        };
      } catch (error) {
        if (handle) await handle.close();
        if (markerCreated) {
          try { await rm(markerPath); }
          catch (removeError) { if (removeError.code !== 'ENOENT') throw removeError; }
        }
        try { await rmdir(path); }
        catch (removeError) {
          if (removeError.code !== 'ENOENT' && removeError.code !== 'ENOTEMPTY') throw removeError;
        }
        if (error.code === 'ENOENT') continue;
        throw error;
      }
    }

    let existing;
    for (let attempt = 0; attempt < 5; attempt++) {
      let names;
      try {
        names = await readdir(path);
      } catch (error) {
        if (error.code === 'ENOENT') break;
        if (error.code === 'ENOTDIR')
          throw new Error('Azure Speech lock path is a legacy file; stop renderers and inspect it before retrying');
        throw error;
      }
      if (names.length === 0) {
        await sleep(20);
        continue;
      }
      if (names.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i.test(names[0]))
        throw new Error('Azure Speech lock is invalid; inspect the lock directory before retrying');
      const ownerPath = join(path, names[0]);
      try {
        const contents = await readFile(ownerPath, 'utf8');
        try {
          existing = JSON.parse(contents);
          if (!Number.isInteger(existing.pid) || existing.pid < 1 ||
              existing.token !== names[0].slice(0, -5))
            existing = undefined;
        } catch {
          existing = undefined;
        }
        if (existing || attempt === 4) break;
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      await sleep(20);
    }
    if (!existing) {
      let names;
      try { names = await readdir(path); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (names.length === 0) continue;
      throw new Error('Azure Speech lock is invalid or incomplete; inspect the lock directory before retrying');
    }
    try {
      process.kill(existing.pid, 0);
    } catch (probeError) {
      if (probeError.code !== 'ESRCH') throw probeError;
      const ownerPath = join(path, `${existing.token}.json`);
      try { await rm(ownerPath); }
      catch (removeError) { if (removeError.code !== 'ENOENT') throw removeError; }
      try { await rmdir(path); }
      catch (removeError) {
        if (removeError.code !== 'ENOENT' && removeError.code !== 'ENOTEMPTY') throw removeError;
      }
      continue;
    }
    await sleep(250);
  }
}

export function createDevelopmentRenderQueue({ sql, store, env, root }) {
  const lockPath = join(root, 'azure-render.lock');
  const active = new Set();
  let closed = false;

  async function startLongRender(id, jobId, batches) {
    if (closed) throw new Error('Development render queue is shutting down');
    const task = (async () => {
      let release;
      try {
        release = await acquireSpeechLock(lockPath);
        for (let index = 0; index < batches; index++)
          await renderBatch(sql, id, jobId, index, {
            env, storage: () => store, allowLocalDevelopment: true
          });
        await finalizeRender(sql, id, jobId, {
          env, storage: () => store, allowLocalDevelopment: true
        });
      } catch (error) {
        console.error(`Development render stopped; inspect episode status before retrying: ${error.message}`);
      } finally {
        if (release) {
          try { await release(); }
          catch (error) { console.error(`Azure Speech lock cleanup failed: ${error.message}`); }
        }
      }
    })();
    active.add(task);
    void task.then(() => active.delete(task), error => {
      active.delete(task);
      console.error(`Development render worker failed: ${error.message}`);
    });
  }

  return {
    startLongRender,
    async close() {
      closed = true;
      await Promise.all(active);
    }
  };
}
