-- Hibiki MVP: private catalog + immutable rendered script revisions.\nBEGIN;\nCREATE TABLE episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  categories text[] NOT NULL DEFAULT '{}',
  idempotency_key text NOT NULL UNIQUE,
  active_revision integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);\n\nCREATE TABLE episode_revisions (
  episode_id uuid NOT NULL REFERENCES episodes(id),
  revision integer NOT NULL CHECK (revision > 0),
  script jsonb NOT NULL CHECK (jsonb_typeof(script) = 'object'),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  audio_key text,
  duration_ms bigint CHECK (duration_ms >= 0),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (episode_id, revision),
  CHECK (status <> 'ready' OR (audio_key IS NOT NULL AND duration_ms > 0))
);\n\nALTER TABLE episodes ADD CONSTRAINT episodes_active_revision_fk FOREIGN KEY (id, active_revision) REFERENCES episode_revisions(episode_id, revision) DEFERRABLE INITIALLY DEFERRED;\n\nCREATE INDEX episodes_categories_idx ON episodes USING gin (categories);\n\nCREATE INDEX episode_revisions_queue_idx ON episode_revisions (created_at) WHERE status IN ('queued','running');\n\nALTER TABLE episode_revisions ADD CONSTRAINT ready_audio_complete CHECK (status <> 'ready' OR (audio_key IS NOT NULL AND duration_ms IS NOT NULL AND duration_ms > 0));\nCOMMIT;\n