import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const defaultFiles = [
  new URL('../index.html', import.meta.url),
  new URL('../ui.mjs', import.meta.url),
  new URL('../hibiki-artwork.svg', import.meta.url)
];
const clientFile = new URL('./dev-reload-client.js', import.meta.url);

export function createDevReload({ htmlPath, uiPath, artworkPath } = {}) {
  const files = [htmlPath ?? defaultFiles[0], uiPath ?? defaultFiles[1], artworkPath ?? defaultFiles[2]];
  const version = async html => {
    const contents = await Promise.all(files.map((file, index) => index === 0 && html ? html : readFile(file)));
    const hash = createHash('sha256');
    for (const content of contents) hash.update(String(content.length)).update(':').update(content);
    return hash.digest('hex');
  };
  return {
    async html() {
      const html = await readFile(files[0]);
      const marker = '</body>';
      const text = html.toString('utf8');
      if (!text.includes(marker)) throw new Error('Local UI is missing its closing body tag');
      return text.replace(marker, `<script src="/__dev/reload.js?v=${await version(html)}"></script>${marker}`);
    },
    version,
    client: () => readFile(clientFile)
  };
}
