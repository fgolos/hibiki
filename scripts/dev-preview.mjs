import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

export function loadPreviewConfig(env = process.env, configPath = '.env.preview.local') {
  const absolutePath = resolve(configPath);
  let text;
  try { text = readFileSync(absolutePath, 'utf8'); }
  catch { throw new Error(`Preview config not found: ${configPath}`); }
  const values = parseEnvFile(text);
  const required = [
    'DATABASE_URL','AWS_ENDPOINT_URL_S3','AWS_REGION',
    'AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','HIBIKI_AUDIO_BUCKET'
  ];
  const missing = required.filter(name => !values[name]);
  if (missing.length) throw new Error(`Preview config missing values: ${missing.join(', ')}`);
  return {
    ...env,
    ...values,
    VERCEL_ENV: 'preview',
    HIBIKI_PREVIEW_MODE: 'preview'
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let env;
  try {
    env = loadPreviewConfig(process.env, process.env.HIBIKI_PREVIEW_CONFIG || '.env.preview.local');
  } catch (error) {
    console.error(error.message);
    console.error('Copy .env.preview.example to .env.preview.local and fill Preview-only values.');
    process.exit(1);
  }
  const child = spawn(process.execPath, [resolve('scripts/dev.mjs')], {
    env,
    stdio: 'inherit',
    windowsHide: false
  });
  child.on('exit', code => process.exit(code ?? 1));
}
