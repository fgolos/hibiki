# Hibiki infrastructure bootstrap

Provisioned 2026-12-07 (Neon free plan, AWS Frankfurt / aws-eu-central-1, PostgreSQL 18).
- Neon project: hibiki (`steep-hat-81587037`).
- Database: `hibiki`.
- Branches: `production` (default, intentionally untouched); `development` (migration 001, smoke-tested).
- Vercel project: `hibiki`, team `fgolos`; no active deployment; the first deployment was incorrectly classified Production even with target=preview, and canceled before completion.
- Vercel Preview contains a sensitive `DATABASE_URL` pointing exclusively to the development branch. Production has no database URL. Do not copy preview credentials to production. Use least-privileged app credentials before a production deployment.
- Development private Neon Object Storage bucket: `hibiki-audio`. The branch-scoped storage credential has only `storage:read` and `storage:write` scopes. Vercel Preview secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `HIBIKI_AUDIO_BUCKET`. All credentials remain server-only; values are not in the repo. Production has no storage credentials.
- Initial schema: `db/001_initial.sql`. Development SQL smoke test exercised queued -> ready revision and rejected ready-without-duration; a failed second revision preserved the active first version. Test changes were rolled back.
- Local invocation of `api/preview-check.mjs` with real development credentials returned HTTP 200, database=true, upload=true, private=true, download=true, byteRange=true. A separate signed PUT/GET test returned 200, a byte-for-byte match, 206 for 44 requested bytes and 403 anonymously. `_checks/silence.wav` is a fixed synthetic one-second test fixture, not an episode. No TTS charge. The endpoint refuses non-Preview environments; do not expose it publicly.\n- Shared catalog module: create episode + initial queued revision atomically, identical idempotent retry, conflict on changed payload, get by stable ID, list/search/filter by category. Seven local unit tests passed. Live development SQL test exercised create/replay/get/category list/conflict; synthetic test rows removed and zero episodes verified.\n- Live runtime connection from Vercel still not tested because Vercel reclassified the first Preview deployment as Production; it was canceled and project live=false verified. No production database or bucket was modified. Git integration, application authentication/OAuth, render worker and actual player are not implemented yet. See #1.
- No paid tier, real TTS call or existing app change.

Do not apply this migration to production until preview acceptance and review have passed. No external user or public access should be enabled.
