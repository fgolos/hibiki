import { z } from 'zod';
import { catalog, listLibraryPage } from './catalog.mjs';
import { libraryOps } from './mcp-library.mjs';
import { createLocalAudioStore } from './local-storage.mjs';
import { renderSimulatedTts } from './local-tts.mjs';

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

export function createLocalBackend(sql, audioRoot) {
  const c = catalog(sql);
  const store = createLocalAudioStore(audioRoot);
  const operations = libraryOps(sql, {
    env: { VERCEL_ENV: 'preview' },
    storage: () => store,
    render: renderSimulatedTts
  });
  return {
    mode: 'offline',
    list: options => listLibraryPage(c, options),
    listCategories: () => c.listCategories(),
    get: id => c.get(id),
    getRenderProgress: id => c.getRenderProgress(id),
    async getDeleted(id) {
      const rows = await sql`SELECT title FROM episodes WHERE id=${id}::uuid AND deleted_at IS NOT NULL`;
      return rows[0] ?? null;
    },
    audioPath: episode => store.filePath(episode.audio_key),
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
    async deleteEpisode(input) {
      if (typeof input.id !== 'string' || typeof input.expected_title !== 'string')
        throw new Error('Invalid local deletion request');
      return operations.delete_episode({ id: input.id, confirm_title: input.expected_title });
    },
    async createEpisode(input) {
      if (!input || typeof input.idempotency_key !== 'string')
        throw new Error('Invalid local episode request');
      return c.create(input.script, input.idempotency_key);
    },
    async simulateRender(input) {
      const result = await operations.render_episode({
        id: input.id, retry: input.retry ?? false, transport: 'rest'
      });
      return { ...result, simulated: true };
    }
  };
}
