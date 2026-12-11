BEGIN;

ALTER TABLE episode_revisions
  ADD COLUMN audio_timeline jsonb
    CHECK (audio_timeline IS NULL OR jsonb_typeof(audio_timeline) = 'object');

ALTER TABLE render_jobs
  ADD COLUMN transport text NOT NULL DEFAULT 'rest'
    CHECK (transport IN ('rest','speech-sdk')),
  ADD COLUMN plan_fingerprint text
    CHECK (plan_fingerprint IS NULL OR plan_fingerprint ~ '^[A-Za-z0-9_-]{43}$');

COMMIT;
