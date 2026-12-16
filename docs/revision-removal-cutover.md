# Revision removal: DEV cutover preparation

Status: **prepared locally; not approved for execution**. The preflight query
is read-only. The migration and application changes have offline fixture
coverage, but real PostgreSQL concurrency and coordinated Preview acceptance
remain unverified. Do not cut over or deploy based on this document.

## Inventory and prerequisites

1. Obtain separate owner approval for each DEV operation. Explicitly verify
   project `steep-hat-81587037`, branch `br-flat-hat-bgr0jn4f`, database
   `hibiki` and read-only role `hibiki_copilot_reader` for inspection.
   Never access Production.
2. Freeze writes, renders and deletions at every web and MCP entry point,
   including accessible direct deployment URLs. Drain requests and workers.
   Investigate all running revisions, running jobs and unknown outcomes; do
   not retry or release an uncertain job merely to make the inventory pass.
3. Run [the preflight query](../scripts/revision-preflight.sql) only after
   verifying the target. Its results contain private scripts, metadata and
   object keys: protect the export outside Git, and do not paste it into chat,
   logs or issue comments. `candidate_object_keys` are derived possibilities,
   not evidence that an object exists and **not a deletion manifest**.
4. Review every episode, including hidden deletion-pending episodes. The query
   labels an exact active ready row with minimally complete metadata as a
   *candidate*, not a verified artifact. Validate the exact stored script with
   `validateScript`; retrieve only the referenced object using read-only
   access; validate 16-bit PCM WAV, frame-derived duration, and SHA-256 from
   its bytes. For a timeline, also verify its stored SHA-256, frame total,
   sample rate, ordered utterance IDs and boundaries against the script and
   audio. Preserve the exact script and timeline, including schema `version`;
   do not invent a timeline for REST output. Do not select a newer row,
   including when there is no active row. Record invalid or ambiguous
   candidates in the quarantine inventory for owner review.
   The offline [artifact validator](../scripts/validate-migration-artifact.mjs)
   accepts a protected JSON file with `episode_id`, `script`, `audio_key`,
   `duration_ms`, `audio_timeline` (or null) and the local `wav_path`. Run
   `node scripts\validate-migration-artifact.mjs <protected-json-file>` for
   each candidate; it reads only those local files and prints only the computed
   hash. Retain the protected inputs and use that hash in the manifest. A
   failure requires investigation or quarantine, not an automatic fallback.
5. Before any migration, create a restorable DEV database snapshot and a
   separate durable, protected export of all episode, revision and job rows.
   Verify restoration to an isolated non-production target, record the
   snapshot/export identity and checksums, and reconcile row counts and
   per-episode data. A snapshot that has not been restored and checked is not a
   verified rollback. Keep all storage objects unchanged.

## Manifest and transactional cutover

The following is a preparation procedure, not authorization to connect or
execute. First obtain owner approval, verify the target independently, confirm
that the verified backup is restorable, and keep all writes frozen. Use one
direct (non-pooler) PostgreSQL session throughout; the temporary inventories
and migration must share that session.

1. Construct protected CSV inventories from the reviewed preflight, without
   printing scripts, object keys, credentials or sensitive URLs. The verified
   manifest has `episode_id,script,audio_key,duration_ms,audio_timeline,audio_sha256`;
   its JSON fields must contain the exact active database values, with a SQL
   NULL for a missing timeline. The quarantine inventory has
   `episode_id,reason` for each candidate deliberately excluded from the
   verified manifest. Every minimally complete active-ready candidate must be
   in exactly one inventory. Rows with no valid active-ready candidate remain
   `recovery_required`; they must never be silently rendered.
2. In the verified direct session, create the temporary tables:

   ```sql
   CREATE TEMP TABLE hibiki_verified_artifacts (
     episode_id uuid PRIMARY KEY, script jsonb NOT NULL, audio_key text NOT NULL,
     duration_ms bigint NOT NULL, audio_timeline jsonb, audio_sha256 text NOT NULL
   );
   CREATE TEMP TABLE hibiki_quarantine (
     episode_id uuid PRIMARY KEY, reason text NOT NULL
   );
   ```

3. Use `psql`'s client-side `\copy` with CSV headers to load both protected
   inventories into those tables. Use an unquoted empty CSV field for a SQL
   NULL timeline and proper CSV quoting for JSON. Verify row counts, uniqueness,
   completeness and absence of overlap against the protected report. A
   quarantine reason is operational evidence, not a script or secret.
4. Review and execute [the migration](../db/006_single_episode.sql) in the
   same session only after separate authorization. It locks the three legacy
   tables, rejects unresolved work, cross-checks the inventories against the
   actual active rows, and commits the schema and backfill together. Any
   exception aborts the transaction; explicitly roll it back and investigate.
   Never work around a rejected manifest by selecting another revision.
5. Before unfreezing, compare every episode against the protected inventory:
   ID, idempotency key, metadata, creation/update/generation timestamps, exact
   script and timeline JSON, audio key, frame-derived duration and SHA-256.
   Verify `legacy_resume_key` preserves the exact active-playable browser
   position key for ready episodes; the application must not query
   `legacy_active_revision`.
   Reconcile ready and quarantine counts and retained legacy rows. Verify
   references and bytes again through approved read-only access. Confirm the
   coordinated app build understands the new schema, authenticated MCP and
   route isolation, and the historical active-playable resume mapping. No
   old revision-based writer may be enabled after cutover.

Keep legacy rows and all storage objects intact during the initial cutover and
validation window. Existing audio keys are never renamed.

## Recovery and later cleanup

Keep writes frozen until post-cutover verification is complete. If the
transaction has not committed, roll it back and investigate. After commit,
either prepare a reviewed forward fix or, with owner approval, restore the
verified snapshot to the verified DEV target. Before restoring, identify and
preserve every post-snapshot write; do not silently discard it. Verify the
restored schema, row hashes, storage references, application compatibility,
route isolation and protected Preview before resuming traffic.

Legacy schema removal and object cleanup are separate, explicitly approved
operations after the validation window. Derive and review a precise manifest,
verify references and object identity immediately before bounded idempotent
deletes, and retain the export and failure record. Never delete by prefix or
combine object deletion with database migration. The `legacy_resume_key`
compatibility value is copied onto the episode during migration, so removing
`legacy_active_revision` and the retained revision tables does not break
playback-position import.

While migrated episodes retain legacy data, permanent deletion must be rejected
before any database or storage mutation, with an actionable explanation. No
hidden episode or deferred deletion is created. Newly created episodes remain
eligible for normal permanent deletion. After separately approved cleanup has
successfully removed and verified all retained legacy data for an episode, a
reviewed cleanup procedure must clear its `legacy_retained` flag; only then may
normal deletion resume. Do not clear the flag before verification or silently
claim that retained historical content has been erased.

## Acceptance still required

The [real PostgreSQL harness](../test/postgres-concurrency.test.mjs) is prepared
but has not been run. It is skipped in `npm test` unless explicitly enabled.
After separate approval, a dedicated local test instance must use loopback,
database and role `hibiki_concurrency_test`, and database-level setting
`hibiki.test_only_identity = hibiki-isolated-concurrency-test`; independently
verify that target and its credentials before enabling it. Set `PGHOST`,
`PGPORT`, `PGDATABASE`, `PGUSER` and `HIBIKI_PG_CONCURRENCY_CONFIRM=isolated-local`
in the test process; use an authorized private PostgreSQL credential mechanism
without printing credentials. Run `node --test test\postgres-concurrency.test.mjs`.
The harness verifies the target before creating a random isolated schema and
drops only that schema afterward. It must never connect to DEV or Production.

Real PostgreSQL interleavings, coordinated Preview validation, and focused
iPhone playback and resume checks remain outstanding. Mock or PGlite results
are not evidence of real concurrent PostgreSQL behavior. No DEV preflight,
migration, audio generation, deployment or object deletion is authorized by
this document.
