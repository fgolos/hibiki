import { createDevelopmentBackend } from './development-backend.mjs';
import { createLocalAudioStore } from './local-storage.mjs';

export function createLocalBackend(sql, audioRoot, { env = process.env, startLongRender } = {}) {
  const store = createLocalAudioStore(audioRoot);
  return createDevelopmentBackend(sql, {
    mode: 'LOCAL',
    store,
    audioPath: episode => store.filePath(episode.audio_key),
    startLongRender,
    env
  });
}
