import { z } from 'zod';
import { catalog, listLibraryPage } from './catalog.mjs';
import { libraryOps } from './mcp-library.mjs';
import { SDK_TRANSPORT } from './azure-sdk-tts.mjs';

const metadataSchema = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(2000),
  categories: z.array(z.string().trim().min(1).max(80)).max(12),
  expected: z.object({
    title: z.string().max(160),
    description: z.string().max(2000),
    categories: z.array(z.string().max(80)).max(12)
  }).strict()
}).strict();

function assertAzureSpeechConfigured(env) {
  if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION || !/^[a-z0-9]+$/.test(env.AZURE_SPEECH_REGION))
    throw Object.assign(new Error('Azure Speech is unavailable. Configure AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to render.'), { status: 503 });
}

export function createDevelopmentBackend(sql, {
  mode, store, audioPath, startLongRender, env = process.env
} = {}) {
  if (!['LOCAL', 'CLOUD'].includes(mode)) throw new Error('Development backend mode must be LOCAL or CLOUD');
  if (!store || typeof store.put !== 'function' || typeof store.get !== 'function' ||
      typeof store.delete !== 'function' || (mode === 'CLOUD' && typeof store.url !== 'function'))
    throw new Error('Development audio storage is unavailable');

  const c = catalog(sql);
  const operations = libraryOps(sql, {
    origin: env.HIBIKI_WEB_ORIGIN ?? '',
    env, storage: () => store, startLongRender, allowLocalDevelopment: true
  });
  return {
    mode,
    list: options => listLibraryPage(c, options),
    listCategories: () => c.listCategories(),
    get: id => c.get(id),
    getRenderProgress: id => c.getRenderProgress(id),
    getDeleted: async id => {
      const rows = await sql`SELECT title FROM episodes WHERE id=${id}::uuid AND deleted_at IS NOT NULL`;
      return rows[0] ?? null;
    },
    audioPath,
    audioUrl: mode === 'CLOUD' ? episode => store.url(episode.audio_key, 300) : undefined,
    async updateMetadata(input) {
      const parsed = metadataSchema.safeParse(input);
      if (!parsed.success) throw new Error('Check the title, description and categories');
      const { id, title, description, categories, expected } = parsed.data;
      const rows = await sql`UPDATE episodes SET title=${title},description=${description},
        categories=${categories}::text[],updated_at=now()
        WHERE id=${id}::uuid AND deleted_at IS NULL AND title=${expected.title}
          AND description=${expected.description} AND categories=${expected.categories}::text[]
        RETURNING id,title,description,categories`;
      if (!rows.length) throw Object.assign(new Error('Episode changed or unavailable'), { status: 409 });
      return rows[0];
    },
    deleteEpisode: input => operations.delete_episode({
      id: input.id, confirm_title: input.expected_title
    }),
    createEpisode: input => operations.create_episode({
      script: input.script, idempotency_key: input.idempotency_key
    }),
    async updateScript(input) {
      try {
        return await operations.update_script({
          id: input.id,
          expected_script_token: input.expected_script_token,
          script: input.script
        });
      } catch (error) {
        if (error.message?.startsWith('Script conflict or episode is not editable'))
          throw Object.assign(error, { status: 409 });
        throw error;
      }
    },
    async renderEpisode(input) {
      assertAzureSpeechConfigured(env);
      if (input.transport !== undefined && input.transport !== SDK_TRANSPORT)
        throw new Error('LOCAL and CLOUD rendering requires the Speech SDK transport');
      return operations.render_episode({
        id: input.id,
        retry: input.retry ?? false,
        transport: SDK_TRANSPORT
      });
    }
  };
}
