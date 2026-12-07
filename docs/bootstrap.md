# Hibiki infrastructure bootstrap

Provisioned 2026-12-07 (Neon free plan, AWS Frankfurt / aws-eu-central-1, PostgreSQL 18).
- Neon project: hibiki (`steep-hat-81587037`).
- Database: `hibiki`.
- Branches: `production` (default, intentionally untouched); `development` (migration 001, smoke-tested).
- Vercel project: `hibiki`, team `fgolos`; no deployment yet.
- Vercel Preview contains a sensitive `DATABASE_URL` pointing exclusively to the development branch. Production has no database URL. Do not copy preview credentials to production. Use least-privileged app credentials before a production deployment.
- Credential values are not in the repo.
- Initial schema: `db/001_initial.sql`. Development SQL smoke test exercised queued -> ready revision and rejected ready-without-duration; a failed second revision preserved the active first version. Test changes were rolled back.
- Live runtime connection from Vercel not tested. Git integration, app authentication/OAuth, private audio storage, render worker and playback are not implemented yet. See #1.
- No paid tier, real TTS call or existing app change.

Do not apply this migration to production until preview acceptance and review have passed. No external user or public access should be enabled.
