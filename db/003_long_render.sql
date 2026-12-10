BEGIN;

CREATE TABLE render_jobs (
  episode_id uuid NOT NULL,
  revision integer NOT NULL,
  script_hash text NOT NULL,
  profile text NOT NULL,
  fragment_count integer NOT NULL CHECK (fragment_count BETWEEN 1 AND 200),
  batch_count integer NOT NULL CHECK (batch_count BETWEEN 1 AND 200),
  completed_batches integer NOT NULL DEFAULT 0 CHECK (completed_batches >= 0),
  started_batch integer,
  duration_ms bigint NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  cleanup_pending boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ready','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (episode_id, revision),
  FOREIGN KEY (episode_id, revision) REFERENCES episode_revisions(episode_id, revision),
  CHECK (completed_batches <= batch_count),
  CHECK (started_batch IS NULL OR started_batch = completed_batches)
);

CREATE UNIQUE INDEX render_jobs_one_running ON render_jobs ((status)) WHERE status = 'running';

COMMIT;
