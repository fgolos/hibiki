BEGIN;

ALTER TABLE render_jobs
  ADD COLUMN completed_fragments integer NOT NULL DEFAULT 0
    CHECK (completed_fragments >= 0),
  ADD COLUMN stage text NOT NULL DEFAULT 'synthesizing'
    CHECK (stage IN ('queued','synthesizing','assembling','uploading','activating','ready','failed','unknown')),
  ADD COLUMN progress_version bigint NOT NULL DEFAULT 0;

ALTER TABLE render_jobs
  ADD CONSTRAINT render_jobs_fragment_progress
    CHECK (completed_fragments <= fragment_count);

COMMIT;
