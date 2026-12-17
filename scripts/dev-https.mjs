import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { catalog, listLibraryPage } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';
import { createLocalHandler } from './local-web.mjs';

export { createLocalHandler };

export function validateDevelopmentTargets(env) {
  let database, storage;
  try {
    database = new URL(env.DATABASE_URL);
    storage = new URL(env.AWS_ENDPOINT_URL_S3);
  } catch {
    throw new Error('Invalid DEV database or storage configuration');
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) ||
      !['ep-quiet-violet-bgbtdp7z.c-9.eu-central-1.aws.neon.tech',
        'ep-quiet-violet-bgbtdp7z-pooler.c-9.eu-central-1.aws.neon.tech'].includes(database.hostname) ||
      (database.port && database.port !== '5432') || database.pathname !== '/hibiki') {
    throw new Error('Database must target the Hibiki DEV branch and database');
  }
  if (storage.protocol !== 'https:' ||
      storage.hostname !== 'br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech' ||
      storage.port || storage.username || storage.password || storage.pathname !== '/' ||
      storage.search || storage.hash || env.HIBIKI_AUDIO_BUCKET !== 'hibiki-audio') {
    throw new Error('Storage must target the Hibiki DEV branch and bucket');
  }
}

export function createBackend(env) {
  validateDevelopmentTargets(env);
  const c = catalog(neon(env.DATABASE_URL));
  const storage = audioStorage(env);
  return {
    list: options => listLibraryPage(c, options),
    listCategories: () => c.listCategories(),
    get: id => c.get(id),
    getRenderProgress: id => c.getRenderProgress(id),
    audioUrl: episode => storage.url(episode.audio_key, 300)
  };
}

async function main() {
  const env = process.env;
  const address = env.HIBIKI_LOCAL_ADDRESS;
  const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
  const handler = createLocalHandler({ address, port, backend: createBackend(env) });
  const [key, cert] = await Promise.all([readFile(env.HIBIKI_TLS_KEY), readFile(env.HIBIKI_TLS_CERT)]);
  const server = createServer({ key, cert, minVersion: 'TLSv1.2' }, handler);
  server.on('error', () => { console.error('Unable to start local HTTPS server'); process.exitCode = 1; });
  server.listen(port, address, () => {
    console.log(`Hibiki local DEV: https://${address}:${port}`);
    console.warn('No authentication: anyone who can reach this address can read the DEV library.');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(`Local HTTPS setup failed: ${error.message}`); process.exitCode = 1; });
