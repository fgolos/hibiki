import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function localObjectName(key) {
  if (typeof key !== 'string' || !key || key.length > 2048)
    throw new Error('Invalid local audio key');
  return createHash('sha256').update(key).digest('hex') + '.bin';
}

export function createLocalAudioStore(root) {
  const filePath = key => join(root, localObjectName(key));
  return {
    filePath,
    async get(key) {
      return readFile(filePath(key));
    },
    async put(key, bytes) {
      const target = filePath(key);
      await mkdir(dirname(target), { recursive: true });
      const data = Buffer.from(bytes);
      try {
        const existing = await readFile(target);
        if (existing.equals(data)) return;
        throw new Error('Local audio key already contains different data');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const temporary = target + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, data, { flag: 'wx' });
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
        let existing;
        try {
          existing = await readFile(target);
        } catch (readError) {
          if (readError.code === 'ENOENT') throw error;
          throw readError;
        }
        if (!existing.equals(data)) throw new Error('Local audio key already contains different data');
      }
    },
    async delete(key) {
      await rm(filePath(key), { force: true });
    }
  };
}
