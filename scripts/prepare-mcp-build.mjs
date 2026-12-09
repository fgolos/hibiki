import { copyFile,mkdir,readdir,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const destination=process.argv[2];
if(!destination||!path.isAbsolute(destination))throw Error('Provide a new absolute staging directory');
const target=path.resolve(destination);
if(target===root||target.startsWith(root+path.sep))throw Error('Stage outside the repository');
await mkdir(target);
for(const name of ['app/api','app/src','app/deploy','app/workflows'])
  await mkdir(path.join(target,name),{recursive:true});
for(const name of ['package.json','package-lock.json'])
  await copyFile(path.join(root,name),path.join(target,name));
for(const name of ['mcp.mjs','oauth.mjs'])
  await copyFile(path.join(root,'api',name),path.join(target,'app','api',name));
for(const entry of await readdir(path.join(root,'src'),{withFileTypes:true}))
  if(entry.isFile()&&entry.name.endsWith('.mjs'))
    await copyFile(path.join(root,'src',entry.name),path.join(target,'app','src',entry.name));
await copyFile(path.join(root,'deploy','mcp-app.mjs'),path.join(target,'app','deploy','mcp-app.mjs'));
await copyFile(path.join(root,'workflows','long-render.mjs'),path.join(target,'app','workflows','long-render.mjs'));
await copyFile(path.join(root,'deploy','nitro.mcp.config.ts'),path.join(target,'nitro.config.ts'));
await writeFile(path.join(target,'vercel.json'),JSON.stringify({framework:'nitro',buildCommand:'npm run build:mcp'},null,2)+'\n');
await writeFile(path.join(target,'.vercelignore'),'.swc\n.output\n.workflow-data\nnode_modules\n');
console.log('Prepared isolated MCP build at '+target);
