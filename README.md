# Hibiki · 響き

**Your personal Japanese audio classroom.**

Hibiki is a private, cloud-first audio lesson library. ChatGPT authors the lessons using the learner's actual study context; Hibiki stores the approved script, renders audio faithfully, and makes it easy to listen, organize and revise. No LLM runs inside Hibiki.

## One daily workflow

1. Discuss Japanese in ChatGPT; request an audio lesson when useful.
2. ChatGPT authors complete original content: natural Japanese, context, readings, explanations, questions, pauses, voices and categories.
3. ChatGPT sends a structured script to Hibiki via authenticated MCP.
4. Hibiki renders that script, persists revision status, and returns a stable episode link. No manual transfer or developer involvement.
5. Owner listens in the private web app (iPhone first); edits title, categories, or deletes lessons.
6. ChatGPT can search the same library, read scripts, revise lessons and regenerate affected audio. Failed revisions never replace the last successful audio.

## MVP: one complete vertical slice

- One owner, private access to application, MCP, database and audio. Separate production/dev resources; no unauthenticated read/write/audio endpoints. Never put credentials in code or logs.
- Vercel web app + server-side API/MCP; Neon Postgres is the source of truth. Private Neon Object Storage for audio, with expiring signed URLs and byte-range playback; no Vercel Blob or Supabase. Azure Speech TTS is verified for the initial Preview pilot. The consolidated candidate uses Svetlana, Nanami and Keita only. No LLM API.
- One concise validated scenario format; ordered utterances with stable IDs, locale, display text, optional translation and confirmed pronunciation override, voice, pace and pause after. Japanese `readingAnnotations` provide author-verified display ruby on explicit UTF-16 text ranges; they do not change canonical text or speech. Whole-utterance `reading` and span-level `ttsAnnotations` remain separate speech controls. See the [teaching protocol](docs/teaching-protocol.md) for the contract and listening caveats. Optional `expectedAnswerId` links a spoken recall cue to its expected answer utterance. When paired with `adaptiveDifficulty` and `learnerProficiency`, Hibiki can insert a deterministic pause from that answer's already-rendered, bookmark-bounded PCM span; an explicit `pauseAfterMs`, including zero, takes precedence. Adaptive timing adds no speech request and never authors or rewrites lesson content. Explicit repetitions stay in the ordered script.
- Minimal catalog: episode stable ID, title, description, timestamps, multiple categories, script, current playable revision and render job state. No raw conversation or textbook uploads.
- MCP: create from script, get including script and status, list/search, update metadata/script, retry rendering, manage categories, delete with owner intent. Use stable IDs, bounded inputs, idempotent create and retry. Tool availability and OAuth acceptance must be proven in actual ChatGPT.
- Generation: queued/running/ready/failed revision state, authenticated direct rendering, sequential bounded speech requests and local exact pauses. Preserve the last playable revision until new audio is valid. No automatic rewriting or semantic assumptions.
- Private responsive library, search/categories, episode detail/shareable-to-owner link, native audio controls and seek; rename, recategorize, delete with confirmation. iPhone foreground/background/lock-screen Bluetooth checks on real device.
- End-to-end acceptance: ChatGPT creates a small real lesson -> MCP returns job and stable link -> render succeeds -> owner opens link and plays/seeks on iPhone -> ChatGPT reads and revises an existing episode -> old version remains available during render -> updated episode plays. Repeat without opening Copilot. Mock tests plus live DEV and real-device acceptance.
- The first pedagogical experiment is Minna no Nihongo II lesson 26, ～んです. Review naturalness, readings, pacing and active recall with the owner. Content quality is measured by what the owner learns, not by number of generated episodes.

## Non-goals

No automatic lesson authoring, LLM agents, prompt builder, recommender engine, textbook OCR, elaborate workflow UI, Windows app, public sharing, Spotify upload, marketplace, multi-user platform, or migration from Japanese Shadowing Generator in MVP. Do not touch the previous app or its data. Do not add paid resources without owner agreement.

## After the first useful lesson

Only based on actual learning feedback: synchronized transcript/ruby, individual utterance re-rendering, listening progress and feedback, export/backup, optional private RSS and offline playback. Preserve the structured script and revision identity now so these are possible without rebuilding the system.

## Status

PR [#42](https://github.com/fgolos/hibiki/pull/42) is deployed to the isolated MCP DEV alias. Direct authenticated rendering without per-render grants or mandatory plan confirmation was verified in real DEV episodes; [issue #41](https://github.com/fgolos/hibiki/issues/41) is closed after runtime acceptance. The owner accepted current pronunciation quality for DEV, with a known unannotated Russian stress error; [issue #33](https://github.com/fgolos/hibiki/issues/33) is closed after owner listening acceptance. Future feedback belongs in [#2](https://github.com/fgolos/hibiki/issues/2).

Protected empty Production remains unconnected to working data. The protected web Preview and separate MCP-only Preview are live. The owner-facing web alias is [hibiki-dev-fgolos.vercel.app](https://hibiki-dev-fgolos.vercel.app/), a manually assigned alias to the protected web Preview; it is pinned to the current deployment and must be retargeted after a future Preview deployment. ChatGPT created and verified [Active Recall — Глава 26](https://hibiki-dev-fgolos.vercel.app/#bc2b325b-851d-4a5f-8099-c0ccde90577e), and its `azure-svetlana-listen-v3` render completed with 22 requests in one batch. An identical-script revision 2 was rendered once: revision 1 remained active while revision 2 ran, then a read-only check confirmed revision 2 `ready` and active, 1/1 batches complete, duration 233,790 ms, no warnings, no cleanup pending and no error. The owner reports the same-chat readback and all iPhone playback, seek, management and privacy checks passed. Live title search and category listing returned the expected episode; `npm test` passes 61/61. Technical acceptance is complete and [issue #1](https://github.com/fgolos/hibiki/issues/1) is closed. Content/voice feedback moved to [issue #2](https://github.com/fgolos/hibiki/issues/2). The owner chose to stay on DEV/Preview for now; [issue #10](https://github.com/fgolos/hibiki/issues/10) tracks a separately approved Production transition. Exact per-run Workflow data remains unverified. Production and the existing Vocabulary in Context audio remain untouched. See [current handoff](docs/continuation.md) for status and next action.

## Work on Hibiki

Use Node.js 22 or newer for local development and deployment; the pinned Speech SDK dependency requires it.

- [Project handoff / local VS Code setup](docs/continuation.md): current checkpoint, tested local mock mode, restart instructions.
- [AGENTS.md](AGENTS.md): durable working rules for ChatGPT, Copilot, and other coding agents.
- [MVP tracker #1 (closed)](https://github.com/fgolos/hibiki/issues/1), [UX feedback inbox #2](https://github.com/fgolos/hibiki/issues/2), [Japanese pronunciation and bilingual speech #33](https://github.com/fgolos/hibiki/issues/33), and [Production promotion plan #10](https://github.com/fgolos/hibiki/issues/10).

### Local UI modes

`npm run dev` remains the offline read-only mock. Preview mode allows list, detail and private-audio GET operations only, and streams audio and byte ranges through the local server. It connects directly to the configured database and storage, not through Vercel Authentication. The owner chose an unauthenticated, unencrypted local-network exception for development: anyone on the same permitted subnet can read the library and audio, and network traffic can be observed. Use it only on a trusted network and stop it when finished. Host/Origin checks and subnet restrictions are not user authorization. The development credentials may have more than read-only privileges even though this server exposes only GET/HEAD. Preview mode validates the documented development database endpoint, database, storage branch and bucket before accessing them. Use only development-scoped credentials; never use Production credentials.

For local Preview runs, copy `.env.preview.example` to `.env.preview.local` once, fill only the authorized Preview values, and run `npm run dev:preview`. `.env.preview.local` is gitignored but contains secrets stored on disk; protect and remove it when no longer needed. The Preview command forces Preview mode and refuses to start if any required credential value is missing. Library listing is bounded to 10,000 episodes; a larger catalog returns an error rather than a partial list.

For local iPhone testing, connect it to the same trusted Wi-Fi and open the local-network URL printed by `npm run dev:preview`. The address is selected by OS routing without sending packets, not by adapter names. A VPN can change the selected route; in that case use the computer's Wi-Fi IPv4 address instead. The server accepts loopback and same-subnet private IPv4 clients only; it listens on IPv4 interfaces, not IPv6. A local firewall may need to allow inbound connections on the displayed port. Do not expose or forward the port to the internet. The owner confirmed iPhone playback and seeking; this does not meet issue #24's secure-access criterion, and expiry handling remains unverified.

The global player continues across library and lesson navigation. Selecting Play or a transcript line switches to that lesson; simply opening it does not interrupt the current audio. Playback positions are stored locally by episode and playable revision, and speed and furigana preferences stay on the device. Playback resumes only after an explicit action. Completing a lesson clears its saved position. If an existing protected request confirms sign-out, open tabs are notified locally, playback stops and saved positions are removed; speed and furigana preferences remain. Sign-out cannot be detected until at least one tab observes authentication loss. Network and generic server failures do not clear positions.

The isolated MCP DEV alias is `https://hibiki-mcp-fgolos.vercel.app/mcp`. An authenticated client with write access can call `render_episode` directly when the user requests audio; `prepare_render` is optional and does not authorize the job. Select `speech-sdk` for adaptive timing. Internal plan fingerprints protect job and audio integrity. Uncertain provider or workflow-start outcomes retain the global render lock for investigation, rather than risking a second synthesis. A successful render keeps the previous audio until the new WAV is stored and activated. Temporary fragments are removed after success when storage permits; `cleanup_pending` reports unfinished cleanup.

The maximum episode duration defaults to 2,700,000 ms (45 minutes). Set `HIBIKI_MAX_EPISODE_DURATION_MS` to a positive integer no greater than 2,700,000 to lower it; invalid values fail closed. Keep the setting unchanged while jobs are active, since it is part of their integrity-checked plan. The legacy synchronous path also retains its lower 900,000 ms cap.

The development-only migration `db/003_long_render.sql` is applied to Neon development branch `br-flat-hat-bgr0jn4f`, database `hibiki`. At the 2026-12-10 checkpoint, the isolated MCP Preview was deployment `dpl_G8WpHbukcbm5JLosSvxsBbhq6o5D`. Route isolation, authenticated read-only MCP access and ChatGPT tool discovery were confirmed. The owner-approved identical-script revision 2 rendered successfully in one batch, with revision 1 remaining active while it ran. The final read-only check confirmed revision 2 `ready` and active, 1/1 batches complete, duration 233,790 ms, no warnings, no cleanup pending and no error. The owner reports all iPhone playback/seek, management and privacy checks passed. Live title search and category listing returned the expected episode; `npm test` passed 61/61 at that checkpoint. Content/voice feedback moved to issue #2, and technical issue #1 is closed. Exact per-run Workflow usage remains unverified. `scripts/prepare-mcp-build.mjs` prepares a new staging directory outside the repository; do not deploy the combined repository root to the public MCP alias. Never apply the migration to Production.
