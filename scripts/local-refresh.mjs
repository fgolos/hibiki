import { pathToFileURL } from 'node:url';
import { refreshLocalLibrary } from './local-mirror.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  refreshLocalLibrary().catch(error => {
    console.error(`Local refresh failed: ${error.message}`);
    process.exitCode = 1;
  });
