import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { audioStorage } from '../src/storage.mjs';
import { createDevelopmentBackend } from '../src/development-backend.mjs';
import { createDevelopmentRenderQueue } from './dev-render-queue.mjs';
import { createLocalHandler } from './local-web.mjs';
import { listenDevelopmentServers } from './dev-server.mjs';

export { createLocalHandler };

export function validateDevelopmentTargets(env) {
  if (Object.keys(env).some(name => name.startsWith('VERCEL_') && name !== 'VERCEL_ENV') ||
      (env.VERCEL_ENV && env.VERCEL_ENV.toLowerCase() !== 'preview') ||
      env.NODE_ENV?.toLowerCase() === 'production' ||
      env.HIBIKI_ENV?.toLowerCase() === 'production')
    throw new Error('CLOUD mode refuses ambiguous or Production configuration');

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
      (database.port && database.port !== '5432') || database.pathname !== '/hibiki' || database.hash) {
    throw new Error('Database must target the Hibiki DEV branch and database');
  }
  if (storage.protocol !== 'https:' ||
      storage.hostname !== 'br-flat-hat-bgr0jn4f.storage.c-9.eu-central-1.aws.neon.tech' ||
      storage.port || storage.username || storage.password || storage.pathname !== '/' ||
      storage.search || storage.hash || env.HIBIKI_AUDIO_BUCKET !== 'hibiki-audio') {
    throw new Error('Storage must target the configured Hibiki DEV branch and bucket');
  }
}

export function createBackend(env, {
  connect = connectionString => neon(connectionString),
  createStorage = audioStorage,
  createQueue = createDevelopmentRenderQueue
} = {}) {
  if (env.HIBIKI_MODE !== 'CLOUD')
    throw new Error('CLOUD mode must be selected explicitly');
  validateDevelopmentTargets(env);
  if (env.AWS_REGION !== 'eu-central-1' || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY)
    throw new Error('CLOUD mode requires explicit Hibiki DEV storage credentials and region');
  if (!env.LOCALAPPDATA) throw new Error('LOCALAPPDATA is required for the shared Azure Speech lock');
  const sql = connect(env.DATABASE_URL);
  const store = createStorage(env);
  const renderQueue = createQueue({
    sql, store, env, root: join(env.LOCALAPPDATA, 'Hibiki', 'local-dev')
  });
  return {
    ...createDevelopmentBackend(sql, {
      mode: 'CLOUD', store, startLongRender: renderQueue.startLongRender, env
    }),
    async close() {
      await renderQueue.close();
    }
  };
}

async function main() {
  const env = process.env;
  const address = env.HIBIKI_LOCAL_ADDRESS;
  const port = Number(env.HIBIKI_LOCAL_PORT || 3443);
  const backend = createBackend(env);
  const handler = createLocalHandler({ address, port, backend });
  const servers = await listenDevelopmentServers(handler, {
    address, port, keyPath: env.HIBIKI_TLS_KEY, certPath: env.HIBIKI_TLS_CERT
  });
  console.log(`Hibiki CLOUD: https://127.0.0.1:${port}`);
  console.log(`Trusted-LAN Safari: https://${address}:${port}`);
  console.warn('Unauthenticated CLOUD access exposes the DEV library and allows DEV writes to reachable trusted-LAN devices.');
  const close = async () => {
    try {
      await servers.close();
      await backend.close();
      process.exitCode = 0;
    } catch (error) {
      console.error(`Unable to stop CLOUD development cleanly: ${error.message}`);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(`CLOUD startup failed: ${error.message}`); process.exitCode = 1; });
