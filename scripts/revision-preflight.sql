-- Read-only inventory for issue #52. This is not a migration or an integrity
-- verification. Run only on the explicitly verified DEV target with the
-- read-only role; the result contains private scripts and storage keys.
SELECT
  to_jsonb(e) AS episode,
  CASE
    WHEN e.deleted_at IS NOT NULL THEN 'deletion_pending_review'
    WHEN active.revision IS NULL THEN 'no_active_revision'
    WHEN active.status <> 'ready' THEN 'active_not_ready'
    WHEN active.audio_key IS NULL OR btrim(active.audio_key) = ''
      OR active.duration_ms IS NULL OR active.duration_ms <= 0
      OR jsonb_typeof(active.script) IS DISTINCT FROM 'object'
      THEN 'active_metadata_invalid'
    ELSE 'active_ready_candidate'
  END AS classification,
  to_jsonb(active) AS active_revision,
  COALESCE(history.revisions, '[]'::jsonb) AS revisions,
  COALESCE(jobs.jobs, '[]'::jsonb) AS render_jobs,
  COALESCE(keys.referenced_audio_keys, '[]'::jsonb) AS referenced_audio_keys,
  COALESCE(parts.candidate_object_keys, '[]'::jsonb) AS candidate_object_keys,
  COALESCE(jobs.has_unresolved_job, false) AS has_unresolved_job,
  COALESCE(history.has_running_revision, false) AS has_running_revision
FROM episodes e
LEFT JOIN episode_revisions active
  ON active.episode_id = e.id AND active.revision = e.active_revision
LEFT JOIN LATERAL (
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.revision) AS revisions,
    bool_or(r.status = 'running') AS has_running_revision
  FROM episode_revisions r WHERE r.episode_id = e.id
) history ON true
LEFT JOIN LATERAL (
  SELECT jsonb_agg(to_jsonb(j) ORDER BY j.revision) AS jobs,
    bool_or(j.status = 'running' OR j.stage = 'unknown') AS has_unresolved_job
  FROM render_jobs j WHERE j.episode_id = e.id
) jobs ON true
LEFT JOIN LATERAL (
  SELECT jsonb_agg(DISTINCT r.audio_key) AS referenced_audio_keys
  FROM episode_revisions r
  WHERE r.episode_id = e.id AND r.audio_key IS NOT NULL
) keys ON true
LEFT JOIN LATERAL (
  SELECT jsonb_agg(k.key ORDER BY k.key) AS candidate_object_keys
  FROM (
    SELECT 'episodes/' || r.episode_id || '/' || r.revision || '.mp3' AS key
    FROM episode_revisions r WHERE r.episode_id = e.id
    UNION ALL
    SELECT 'episodes/' || r.episode_id || '/' || r.revision || '.wav' AS key
    FROM episode_revisions r WHERE r.episode_id = e.id
    UNION ALL
    SELECT 'render-parts/' || j.episode_id || '/' || j.revision || '/' || n || '.wav' AS key
    FROM render_jobs j CROSS JOIN LATERAL generate_series(0, j.batch_count - 1) n
    WHERE j.episode_id = e.id
    UNION ALL
    SELECT 'render-parts/' || j.episode_id || '/' || j.revision || '/' || n || '.json'
    FROM render_jobs j CROSS JOIN LATERAL generate_series(0, j.batch_count - 1) n
    WHERE j.episode_id = e.id AND j.transport = 'speech-sdk'
    UNION ALL
    SELECT 'render-evidence/' || j.episode_id || '/' || j.revision || '/' || n || suffix
    FROM render_jobs j
    CROSS JOIN LATERAL generate_series(0, j.batch_count - 1) n
    CROSS JOIN (VALUES ('.bin'), ('.json')) s(suffix)
    WHERE j.episode_id = e.id AND j.transport = 'speech-sdk'
  ) k
) parts ON true
ORDER BY e.created_at, e.id;
