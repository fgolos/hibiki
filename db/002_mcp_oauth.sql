BEGIN;
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash text PRIMARY KEY,
  challenge text NOT NULL,
  scope text NOT NULL,
  expires_at timestamptz NOT NULL
);
COMMIT;
