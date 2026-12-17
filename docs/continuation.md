# Hibiki — current development checkpoint

Updated: 2026-12-17. Development is paused until January 2027; ordinary LOCAL lesson use may continue.
Read this for development work or material project-state changes, not routine lesson operations.
Replace outdated state; do not append history. Historical evidence lives in Git, Issues and PRs.

## Status and decisions
- Roadmap [#54](https://github.com/fgolos/hibiki/issues/54): stages 1–4 and 5a–5b are complete; cloud MP3 work (5c) remains open in [#66](https://github.com/fgolos/hibiki/issues/66).
- LOCAL lifecycle and furigana import are owner-accepted ([#63](https://github.com/fgolos/hibiki/pull/63)); MP3 implementation and all six LOCAL UAT checks are accepted ([#65](https://github.com/fgolos/hibiki/pull/65)).
- Approved audio: 64 kb/s CBR, mono, 24 kHz MP3 with Xing metadata; existing WAV playback remains supported.
- Retain Neon Object Storage. Defer Vercel Blob unless measured January transfer or cost justifies it.
- LOCAL/CLOUD and MP3 changes are merged but not deployed. Live CLOUD verification remains deferred; local doubles do not establish cloud acceptance.

## LOCAL data preservation
- The accepted conversion changed 42 existing WAV references to MP3 without resynthesis: 293,534,800 → 48,949,824 bytes (83.32% smaller referenced audio).
- Original WAVs remain in place. Separate checksum-verified originals and pre-conversion metadata are under `%LOCALAPPDATA%\Hibiki\local-dev\mp3-conversion-68e09893-f141-4c2a-a5d2-eb5ff102af51`.
- Retaining originals and backups increased disk usage; no disk-space reclamation is claimed.
- All 42 outputs passed decode, checksum, duration, MIME and range checks; sampled waveforms aligned with their WAVs. All 13 existing timelines remained valid; 29 previously untimed episodes stayed untimed.
- IDs, scripts, metadata, bookmarks and segment positions were preserved. Device playback-position storage was untouched, but individual device values were not independently inspected.
- The verified LOCAL snapshot predates conversion. Reset/refresh can replace converted snapshot episodes; preserve the working database/audio, locally authored lessons and conversion archive before either operation.
- LOCAL is left running at `https://127.0.0.1:3443` (trusted-LAN address last used: `https://192.168.0.189:3443`). Keep the server/computer running during rendering; do not expose it publicly.
- Launch and snapshot procedures are in [README](../README.md#local-ui-modes). LOCAL must not load Neon/Vercel configuration; automated tests use simulated TTS only.

## Deployed DEV baseline
- Last verified deployment source: `8ced5d9ab7226a5b299256fbfaf36d94bccb066a` ([#61](https://github.com/fgolos/hibiki/pull/61)); not the current repository head.
- Protected Web: [hibiki-dev-fgolos.vercel.app](https://hibiki-dev-fgolos.vercel.app/), Preview `dpl_HXMbUsHQb4SYDpPdwxjyB6jKPD5c`.
- Isolated MCP: [hibiki-mcp-fgolos.vercel.app/mcp](https://hibiki-mcp-fgolos.vercel.app/mcp), Preview `dpl_2HGeWP5gPJajVnbsZpF9Cg4rWmvN`.
- Auth and route-isolation smoke checks passed at that deployment; not rechecked during the pause. Aliases are manually pinned; retarget only during an approved deployment. Public MCP must use the curated isolated build, never the combined repository root.
- Production remains a protected empty placeholder, unconnected to working data/credentials. Infrastructure procedures and historical evidence: [bootstrap](bootstrap.md).

## Resume in January / unresolved work
1. After the quota reset, follow [#66](https://github.com/fgolos/hibiki/issues/66): verify CLOUD DEV and package/test FFmpeg with `libmp3lame` in Vercel. Deployed MP3 runtime compatibility is unverified.
2. Prepare a reversible DEV cloud WAV-to-MP3 migration in Neon, retaining originals, IDs, timelines and rollback mappings; verify playback and HTTP ranges before acceptance.
3. Measure January transfer and reassess Blob at month end, not before evidence warrants another backend.
4. Fix [#67](https://github.com/fgolos/hibiki/issues/67): imported unsupported voice/`pace` fields can survive import and fail preflight with a subtle English error. Corrected LOCAL draft rendering worked per owner; application validation/UI are not yet fixed.
5. VoiceOver, private-audio URL/auth expiry and full device coverage of the latest UX remain unverified; three recovery-required episodes remain preserved under legacy safeguards.

## Working rules and sources
- Follow [AGENTS](../AGENTS.md); author lessons using the mandatory JSON contract in [teaching protocol](teaching-protocol.md). Routine lesson authoring, JSON preparation, LOCAL imports and rendering do not require this checkpoint.
- No migration, cloud write, deployment, Production change, resource/credential change or WAV deletion is authorized by this handoff. Obtain applicable owner approval; never print secrets or discard rollback data.
- For any separately authorized Neon operation, explicitly verify project `steep-hat-81587037`, DEV branch `br-flat-hat-bgr0jn4f`, database `hibiki`; use the read-only role for inspection. Never access Production.
