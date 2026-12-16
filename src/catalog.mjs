import { validateScript } from './script.mjs';

function validateEpisodeId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new Error('Invalid episode ID');
}

export async function listLibraryPage(c, { offset = 0, ...filters } = {}) {
  const start = typeof offset === 'string' && /^\d+$/.test(offset) ? Number(offset) : offset;
  if (!Number.isSafeInteger(start) || start < 0 || start > Number.MAX_SAFE_INTEGER - 51)
    throw new Error('Invalid library offset');
  const rows = await c.list({ includeDescriptionAndCategories: false, ...filters, limit: 51, offset: start });
  return { episodes: rows.slice(0, 50), nextOffset: rows.length > 50 ? start + 50 : null };
}

export function catalog(sql) {
  return {
    async create(script, idempotencyKey) {
      const errors = validateScript(script);
      if (errors.length) throw new Error(errors.join('; '));
      if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(idempotencyKey))
        throw new Error('Invalid idempotency key');
      const payload = JSON.stringify(script);
      const created = await sql`
        INSERT INTO episodes(title,description,categories,idempotency_key,script,create_script_digest,status)
        VALUES (${script.title},${script.description ?? ''},${script.categories},${idempotencyKey},
                ${payload}::jsonb,md5(${payload}::jsonb::text),'draft')
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING id,status,script_token`;
      if (created.length) return created[0];
      const existing = await sql`
        SELECT id,status,script_token,
          (create_script_digest=md5(${payload}::jsonb::text) AND deleted_at IS NULL) AS same
        FROM episodes WHERE idempotency_key=${idempotencyKey}`;
      if (!existing[0]?.same) throw new Error('Idempotency key conflict');
      const {id,status,script_token}=existing[0];
      return {id,status,script_token};
    },

    async listCategories() {
      return sql`SELECT category,count(*)::int AS episodes FROM episodes CROSS JOIN LATERAL unnest(categories) AS category WHERE deleted_at IS NULL GROUP BY category ORDER BY category`;
    },

    async list({
      search = '', category = '', sort = 'newest', limit = 50, offset = 0,
      includeDescriptionAndCategories = true
    } = {}) {
      if (typeof search !== 'string' || search.length > 160 ||
          typeof category !== 'string' || category.length > 80 ||
          !['newest', 'oldest', 'title'].includes(sort) ||
          typeof includeDescriptionAndCategories !== 'boolean' ||
          !Number.isInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid search');
      return sql`
        SELECT e.id,e.title,
               CASE WHEN ${includeDescriptionAndCategories} THEN e.description END AS description,
               CASE WHEN ${includeDescriptionAndCategories} THEN e.categories END AS categories,
               e.created_at,
               CASE WHEN j.stage='unknown' THEN 'unknown' ELSE e.status END AS status,
               e.duration_ms,e.generated_at,
               e.legacy_resume_key
        FROM episodes e LEFT JOIN render_jobs j ON j.episode_id=e.id
        WHERE e.deleted_at IS NULL
          AND (${search} = '' OR position(lower(${search}) in lower(e.title || ' ' || e.description)) > 0)
          AND (${category} = '' OR ${category} = ANY(e.categories))
        ORDER BY
          CASE WHEN ${sort} = 'title' THEN lower(e.title) END ASC,
          CASE WHEN ${sort} = 'oldest' THEN e.created_at END ASC,
          CASE WHEN ${sort} = 'oldest' THEN e.id END ASC,
          e.created_at DESC,e.id DESC LIMIT ${limit} OFFSET ${offset}`;
    },

    async get(id) {
      validateEpisodeId(id);
      const rows = await sql`
        SELECT e.id,e.title,e.description,e.categories,e.created_at,e.updated_at,e.script,e.script_token,
          CASE WHEN j.stage='unknown' THEN 'unknown' ELSE e.status END AS status,
          e.error_code,e.audio_key,e.duration_ms,e.audio_sha256,e.audio_timeline,e.generated_at,
          e.legacy_resume_key,
          CASE WHEN j.id IS NOT NULL THEN jsonb_build_object(
            'job_id',j.id,'status',j.status,'stage',j.stage,
            'completed_fragments',j.completed_fragments,'fragment_count',j.fragment_count,
            'completed_batches',j.completed_batches,'batch_count',j.batch_count,
            'progress_version',j.progress_version,'updated_at',j.updated_at,
            'warnings',j.warnings,'cleanup_pending',j.cleanup_pending,'diagnostic',j.failure_diagnostic
          ) END AS render_progress
        FROM episodes e LEFT JOIN render_jobs j ON j.episode_id=e.id
        WHERE e.id=${id}::uuid AND e.deleted_at IS NULL`;
      return rows[0] ?? null;
    },

    async getRenderProgress(id) {
      validateEpisodeId(id);
      const rows = await sql`
        SELECT e.id,
          CASE WHEN j.stage='unknown' THEN 'unknown' ELSE e.status END AS status,
          CASE WHEN j.id IS NOT NULL THEN jsonb_build_object(
            'job_id',j.id,'status',j.status,'stage',j.stage,
            'completed_fragments',j.completed_fragments,'fragment_count',j.fragment_count,
            'completed_batches',j.completed_batches,'batch_count',j.batch_count,
            'progress_version',j.progress_version,'updated_at',j.updated_at,
            'warnings',j.warnings,'cleanup_pending',j.cleanup_pending,'diagnostic',j.failure_diagnostic
          ) END AS render_progress
        FROM episodes e LEFT JOIN render_jobs j ON j.episode_id=e.id
        WHERE e.id=${id}::uuid AND e.deleted_at IS NULL`;
      return rows[0] ?? null;
    }
  };
}
