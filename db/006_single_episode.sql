-- PREPARED ONLY. Do not run without the separately approved DEV cutover.
-- The same session must first populate pg_temp.hibiki_verified_artifacts and
-- pg_temp.hibiki_quarantine from the independently verified, protected inventory.
-- Migrated episodes with retained history cannot be deleted until separately
-- approved cleanup is complete and verified; see the cutover plan.
BEGIN;

LOCK TABLE episodes, episode_revisions, render_jobs IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF to_regclass('pg_temp.hibiki_verified_artifacts') IS NULL
     OR to_regclass('pg_temp.hibiki_quarantine') IS NULL THEN
    RAISE EXCEPTION 'Verified artifact manifest and quarantine inventory are required';
  END IF;
  IF EXISTS (SELECT 1 FROM episodes WHERE deleted_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM episode_revisions WHERE status = 'running')
     OR EXISTS (SELECT 1 FROM render_jobs WHERE status = 'running' OR stage = 'unknown') THEN
    RAISE EXCEPTION 'Deletion or rendering is unresolved; cutover is blocked';
  END IF;
  IF EXISTS (SELECT episode_id FROM pg_temp.hibiki_verified_artifacts GROUP BY episode_id HAVING count(*)<>1)
  OR EXISTS (
    SELECT 1 FROM episodes e
    JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=e.active_revision
    WHERE r.status='ready' AND r.audio_key IS NOT NULL AND btrim(r.audio_key)<>''
      AND r.duration_ms IS NOT NULL AND r.duration_ms>0
      AND NOT EXISTS (
        SELECT 1 FROM pg_temp.hibiki_verified_artifacts v
        WHERE v.episode_id=e.id AND v.script=r.script AND v.audio_key=r.audio_key
          AND v.duration_ms=r.duration_ms AND v.audio_timeline IS NOT DISTINCT FROM r.audio_timeline
          AND v.audio_sha256 ~ '^[0-9a-f]{64}$'
          AND (r.audio_timeline IS NULL OR r.audio_timeline->>'audioSha256'=v.audio_sha256)
      )
      AND NOT EXISTS (SELECT 1 FROM pg_temp.hibiki_quarantine q WHERE q.episode_id=e.id)
  ) OR EXISTS (
    SELECT 1 FROM pg_temp.hibiki_verified_artifacts v
    WHERE NOT EXISTS (
      SELECT 1 FROM episodes e JOIN episode_revisions r
        ON r.episode_id=e.id AND r.revision=e.active_revision
      WHERE e.id=v.episode_id AND r.status='ready' AND r.audio_key IS NOT NULL
        AND btrim(r.audio_key)<>'' AND r.duration_ms>0 AND r.script=v.script
        AND r.audio_key=v.audio_key AND r.duration_ms=v.duration_ms
        AND r.audio_timeline IS NOT DISTINCT FROM v.audio_timeline
    )
  ) OR EXISTS (
    SELECT 1 FROM pg_temp.hibiki_quarantine q
    LEFT JOIN episodes e ON e.id=q.episode_id
    WHERE e.id IS NULL OR q.reason IS NULL OR btrim(q.reason)=''
       OR EXISTS (SELECT 1 FROM pg_temp.hibiki_verified_artifacts v WHERE v.episode_id=q.episode_id)
  ) OR EXISTS (
    SELECT episode_id FROM pg_temp.hibiki_quarantine GROUP BY episode_id HAVING count(*)<>1
  ) THEN
    RAISE EXCEPTION 'Verified artifact manifest does not match the exact active ready rows';
  END IF;
END $$;

ALTER TABLE episodes DROP CONSTRAINT episodes_active_revision_fk;
ALTER TABLE episodes RENAME COLUMN active_revision TO legacy_active_revision;
ALTER TABLE episode_revisions DROP CONSTRAINT episode_revisions_episode_id_fkey;
ALTER TABLE episode_revisions RENAME TO legacy_episode_revisions;
ALTER TABLE render_jobs RENAME TO legacy_render_jobs;

ALTER TABLE episodes
  ADD COLUMN script jsonb CHECK (script IS NULL OR jsonb_typeof(script)='object'),
  ADD COLUMN create_script_digest text,
  ADD COLUMN script_token uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN status text NOT NULL DEFAULT 'recovery_required'
    CHECK (status IN ('draft','queued','running','ready','failed','recovery_required')),
  ADD COLUMN audio_key text,
  ADD COLUMN duration_ms bigint CHECK (duration_ms IS NULL OR duration_ms>0),
  ADD COLUMN audio_sha256 text CHECK (audio_sha256 IS NULL OR audio_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN audio_timeline jsonb CHECK (audio_timeline IS NULL OR jsonb_typeof(audio_timeline)='object'),
  ADD COLUMN generated_at timestamptz,
  ADD COLUMN legacy_resume_key text,
  ADD COLUMN error_code text,
  ADD COLUMN legacy_retained boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT episode_script_required CHECK (status='recovery_required' OR script IS NOT NULL),
  ADD CONSTRAINT episode_ready_complete CHECK (
    status<>'ready' OR (script IS NOT NULL AND audio_key IS NOT NULL AND btrim(audio_key)<>''
      AND duration_ms IS NOT NULL AND audio_sha256 IS NOT NULL AND generated_at IS NOT NULL)
  );

UPDATE episodes e SET create_script_digest=md5(r.script::text)
FROM legacy_episode_revisions r WHERE r.episode_id=e.id AND r.revision=1;

UPDATE episodes e SET legacy_retained=true
WHERE EXISTS (SELECT 1 FROM legacy_episode_revisions r WHERE r.episode_id=e.id)
   OR EXISTS (SELECT 1 FROM legacy_render_jobs j WHERE j.episode_id=e.id);

UPDATE episodes e SET script=r.script, status='ready', audio_key=r.audio_key,
  duration_ms=r.duration_ms, audio_timeline=r.audio_timeline,
  audio_sha256=v.audio_sha256, generated_at=r.updated_at
FROM legacy_episode_revisions r, pg_temp.hibiki_verified_artifacts v
WHERE r.episode_id=e.id AND r.revision=e.legacy_active_revision
  AND r.status='ready' AND v.episode_id=e.id;

UPDATE episodes e SET legacy_resume_key='["'||e.id::text||'",'||e.legacy_active_revision::text||']'
WHERE e.status='ready' AND e.legacy_active_revision IS NOT NULL;

CREATE TABLE render_jobs (
  id uuid CONSTRAINT current_render_jobs_pk PRIMARY KEY,
  episode_id uuid NOT NULL CONSTRAINT current_render_jobs_episode_unique UNIQUE
    REFERENCES episodes(id),
  script_hash text NOT NULL,
  plan_fingerprint text NOT NULL,
  profile text NOT NULL,
  transport text NOT NULL CHECK (transport IN ('rest','speech-sdk')),
  fragment_count integer NOT NULL CHECK (fragment_count BETWEEN 1 AND 200),
  batch_count integer NOT NULL CHECK (batch_count BETWEEN 1 AND 200),
  completed_batches integer NOT NULL DEFAULT 0 CHECK (completed_batches>=0 AND completed_batches<=batch_count),
  started_batch integer CHECK (started_batch IS NULL OR started_batch=completed_batches),
  completed_fragments integer NOT NULL DEFAULT 0 CHECK (completed_fragments>=0 AND completed_fragments<=fragment_count),
  duration_ms bigint NOT NULL DEFAULT 0 CHECK (duration_ms>=0),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings)='array'),
  cleanup_pending boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('queued','running','ready','failed')),
  stage text NOT NULL CHECK (stage IN ('queued','synthesizing','assembling','uploading','activating','ready','failed','unknown')),
  progress_version bigint NOT NULL DEFAULT 0,
  error_code text,
  failure_diagnostic jsonb CHECK (failure_diagnostic IS NULL OR jsonb_typeof(failure_diagnostic)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX current_render_jobs_one_unresolved ON render_jobs ((true))
  WHERE status IN ('queued','running') OR stage='unknown';

CREATE FUNCTION protect_published_episode_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='ready' AND (NEW.status<>'ready' OR NEW.script IS DISTINCT FROM OLD.script
    OR NEW.audio_timeline IS DISTINCT FROM OLD.audio_timeline
    OR NEW.audio_key IS DISTINCT FROM OLD.audio_key
    OR NEW.audio_sha256 IS DISTINCT FROM OLD.audio_sha256
    OR NEW.duration_ms IS DISTINCT FROM OLD.duration_ms) THEN
    RAISE EXCEPTION 'Published episode content is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_published_episode_content BEFORE UPDATE ON episodes
  FOR EACH ROW EXECUTE FUNCTION protect_published_episode_content();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM episodes e
    JOIN legacy_episode_revisions r ON r.episode_id=e.id AND r.revision=e.legacy_active_revision
    JOIN pg_temp.hibiki_verified_artifacts v ON v.episode_id=e.id
    WHERE r.status='ready' AND (e.status<>'ready' OR e.script IS DISTINCT FROM r.script
      OR e.audio_key IS DISTINCT FROM r.audio_key OR e.duration_ms IS DISTINCT FROM r.duration_ms
      OR e.audio_timeline IS DISTINCT FROM r.audio_timeline OR e.generated_at IS DISTINCT FROM r.updated_at)
  ) THEN RAISE EXCEPTION 'Backfill validation failed'; END IF;
END $$;
COMMIT;
