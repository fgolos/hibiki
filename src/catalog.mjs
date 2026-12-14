import { validateScript } from './script.mjs';

export function catalog(sql) {
  return {
    // The first revision and episode are created atomically. Repeated calls with
    // the same idempotency key and script return the original stable episode ID.
    async create(script, idempotencyKey) {
      const errors = validateScript(script);
      if (errors.length) throw new Error(errors.join('; '));
      if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(idempotencyKey))
        throw new Error('Invalid idempotency key');
      const payload = JSON.stringify(script);
      const created = await sql`
        WITH created AS (
          INSERT INTO episodes(title, description, categories, idempotency_key)
          VALUES (${script.title}, ${script.description ?? ''}, ${script.categories}, ${idempotencyKey})
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING id
        )
        INSERT INTO episode_revisions(episode_id, revision, script)
        SELECT id, 1, ${payload}::jsonb FROM created
        RETURNING episode_id AS id, revision, status`;
      if (created.length) return created[0];
      const existing = await sql`
        SELECT e.id, r.revision, r.status,
               (r.script = ${payload}::jsonb AND e.deleted_at IS NULL) AS same
        FROM episodes e JOIN episode_revisions r ON r.episode_id = e.id AND r.revision = 1
        WHERE e.idempotency_key = ${idempotencyKey}`;
      if (!existing[0]?.same) throw new Error('Idempotency key conflict');
      const { id, revision, status } = existing[0];
      return { id, revision, status };
    },

    async list({ search = '', category = '', limit = 50, offset = 0 } = {}) {
      if (typeof search !== 'string' || search.length > 160 ||
          typeof category !== 'string' || category.length > 80 ||
          !Number.isInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid search');
      return sql`
        SELECT e.id, e.title, e.description, e.categories, e.created_at,
               e.active_revision, latest.status, latest.revision,
               active.duration_ms, active.updated_at AS generated_at
        FROM episodes e
        JOIN LATERAL (SELECT revision, status FROM episode_revisions
                      WHERE episode_id = e.id ORDER BY revision DESC LIMIT 1) latest ON true
        LEFT JOIN episode_revisions active ON active.episode_id = e.id
          AND active.revision = e.active_revision AND active.status = 'ready'
        WHERE e.deleted_at IS NULL
          AND (${search} = '' OR position(lower(${search}) in lower(e.title || ' ' || e.description)) > 0)
          AND (${category} = '' OR ${category} = ANY(e.categories))
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit} OFFSET ${offset}`;
    },

    async get(id) {
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
        throw new Error('Invalid episode ID');
      const rows = await sql`
        SELECT e.id, e.title, e.description, e.categories, e.active_revision,
               latest.revision, latest.status, latest.script, latest.error_code,
               active.audio_key, active.duration_ms, active.audio_timeline, active.revision AS audio_timeline_revision,
               active.updated_at AS generated_at,
               CASE WHEN active.revision <> latest.revision THEN active.script END AS active_script,
               CASE WHEN job.revision IS NOT NULL THEN jsonb_build_object(
                 'revision',job.revision,'status',job.status,
                 'stage',CASE WHEN job.status='ready' THEN 'ready'
                              WHEN job.status='failed' THEN 'failed'
                              ELSE job.stage END,
                 'completed_fragments',job.completed_fragments,'fragment_count',job.fragment_count,
                 'completed_batches',job.completed_batches,'batch_count',job.batch_count,
                 'progress_version',job.progress_version,'updated_at',job.updated_at,
                 'warnings',job.warnings,'cleanup_pending',job.cleanup_pending
               ) END AS render_progress
        FROM episodes e
        JOIN LATERAL (SELECT revision, status, script, error_code FROM episode_revisions
                      WHERE episode_id = e.id ORDER BY revision DESC LIMIT 1) latest ON true
        LEFT JOIN episode_revisions active ON active.episode_id = e.id
          AND active.revision = e.active_revision AND active.status = 'ready'
        LEFT JOIN render_jobs job ON job.episode_id=e.id AND job.revision=latest.revision
        WHERE e.id = ${id}::uuid AND e.deleted_at IS NULL`;
      return rows[0] ?? null;
    }
  };
}
