import { defineNitroConfig } from 'nitro/config';

export default defineNitroConfig({
  modules:['workflow/nitro'],
  workflow:{dirs:['app/workflows']},
  vercel:{entryFormat:'node'},
  routes:{'/**':{handler:'./app/deploy/mcp-app.mjs',format:'node'}}
});
