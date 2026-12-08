# Hibiki infrastructure bootstrap

Provisioned 2026-12-07 (Neon free plan, AWS Frankfurt / aws-eu-central-1, PostgreSQL 18).
- Neon project: hibiki (`steep-hat-81587037`).
- Database: `hibiki`.
- Branches: `production` (default, intentionally untouched); `development` (migration 001, smoke-tested).
- Vercel project: `hibiki`, team `fgolos`; 2026-12-08 owner explicitly authorized a static empty protected Production bootstrap (READY, `https://hibiki-fgolos.vercel.app`, no application code or data). The previous misclassified Preview was canceled. Preview deployments now have target=null.
- Vercel Preview contains a sensitive `DATABASE_URL` pointing exclusively to the development branch. Production has no database URL. Do not copy preview credentials to production. Use least-privileged app credentials before a production deployment.
- Development private Neon Object Storage bucket: `hibiki-audio`. The branch-scoped storage credential has only `storage:read` and `storage:write` scopes. Vercel Preview secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `HIBIKI_AUDIO_BUCKET`. All credentials remain server-only; values are not in the repo. Production has no storage credentials.
- Initial schema: `db/001_initial.sql`. Development SQL smoke test exercised queued -> ready revision and rejected ready-without-duration; a failed second revision preserved the active first version. Test changes were rolled back.
- Local invocation of `api/preview-check.mjs` with real development credentials returned HTTP 200, database=true, upload=true, private=true, download=true, byteRange=true. A separate signed PUT/GET test returned 200, a byte-for-byte match, 206 for 44 requested bytes and 403 anonymously. `_checks/silence.wav` is a fixed synthetic one-second test fixture, not an episode. No TTS charge. The endpoint refuses non-Preview environments; do not expose it publicly.
- Shared catalog module: create episode + initial queued revision atomically, identical idempotent retry, conflict on changed payload, get by stable ID, list/search/filter by category. Seven local unit tests passed. Live development SQL test exercised create/replay/get/category list/conflict; synthetic test rows removed and zero episodes verified.
- Vercel Preview runtime check returned 200 with database/upload/private/download/byteRange all true. Anonymous Production and Preview returned 302 to auth; SSO protection unchanged; production secrets count 0.
- Current protected player Preview: https://hibiki-cdsh3kupy-fgolos.vercel.app/ . Library and detail API confirmed 200; first original lesson stored with 8 utterances, stable ID 350f22e6-64f0-4879-9741-6c7d93c2ac28.
- Fixed Preview-only TTS trial used zero-priced Fish Audio S3 Pro Free through Vercel Gateway; rejected HTTP 403, status failed, no audio published. Cause not confirmed. Azure Speech alternative adapter is unit-tested and committed; needs approved resource and Preview-only AZURE_SPEECH_KEY, AZURE_SPEECH_REGION, HIBIKI_TTS_PROVIDER=azure, then new Preview deployment and explicit retry. No Azure requests yet.
- Twelve local tests pass (script, catalog, WAV assembly, Azure SSML). No production database or bucket modified. MCP OAuth, user-facing editing, and iPhone playback acceptance outstanding. See #1.
- No paid-tier upgrade or old app change. No successful TTS synthesis yet.

Do not apply this migration to production until preview acceptance and review have passed. No external user or public access should be enabled.
