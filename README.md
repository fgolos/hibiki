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

- One owner, private access to application, MCP, database and audio. Separate production/dev resources; deployed read/write/audio endpoints require authentication. The owner-approved local DEV HTTPS mode is an explicit unauthenticated, read-only exception for trusted networks. Never put credentials in code or logs.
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

On 2026-12-15, the owner reported that all proposed iPhone smoke-test checks passed and closed the feedback inbox [#2](https://github.com/fgolos/hibiki/issues/2). No open issues remained at that checkpoint. VoiceOver, private-audio URL expiry and authorization-expiry/privacy cleanup remain deferred. The Production plan issue [#10](https://github.com/fgolos/hibiki/issues/10) is closed, but Production promotion still requires explicit approval. This checkpoint supersedes older status notes below; see the [current handoff](docs/continuation.md) for the latest state.

PR [#42](https://github.com/fgolos/hibiki/pull/42) is deployed to the isolated MCP DEV alias. Direct authenticated rendering without per-render grants or mandatory plan confirmation was verified in real DEV episodes; [issue #41](https://github.com/fgolos/hibiki/issues/41) is closed after runtime acceptance. The owner accepted current pronunciation quality for DEV, with a known unannotated Russian stress error; [issue #33](https://github.com/fgolos/hibiki/issues/33) is closed after owner listening acceptance. Future feedback belongs in [#2](https://github.com/fgolos/hibiki/issues/2).

Protected empty Production remains unconnected to working data. The protected web Preview and separate MCP-only Preview are live. The owner-facing web alias is [hibiki-dev-fgolos.vercel.app](https://hibiki-dev-fgolos.vercel.app/), a manually assigned alias to the protected web Preview; it is pinned to the current deployment and must be retargeted after a future Preview deployment. ChatGPT created and verified [Active Recall — Глава 26](https://hibiki-dev-fgolos.vercel.app/#bc2b325b-851d-4a5f-8099-c0ccde90577e), and its `azure-svetlana-listen-v3` render completed with 22 requests in one batch. An identical-script revision 2 was rendered once: revision 1 remained active while revision 2 ran, then a read-only check confirmed revision 2 `ready` and active, 1/1 batches complete, duration 233,790 ms, no warnings, no cleanup pending and no error. The owner reports the same-chat readback and all iPhone playback, seek, management and privacy checks passed. Live title search and category listing returned the expected episode; `npm test` passes 61/61. Technical acceptance is complete and [issue #1](https://github.com/fgolos/hibiki/issues/1) is closed. Content/voice feedback moved to [issue #2](https://github.com/fgolos/hibiki/issues/2). The owner chose to stay on DEV/Preview for now; [issue #10](https://github.com/fgolos/hibiki/issues/10) tracks a separately approved Production transition. Exact per-run Workflow data remains unverified. Production and the existing Vocabulary in Context audio remain untouched. See [current handoff](docs/continuation.md) for status and next action.

## Work on Hibiki

Use Node.js 22 or newer for local development and deployment; the pinned Speech SDK dependency requires it.

- [Project handoff / local VS Code setup](docs/continuation.md): current checkpoint, tested local mock mode, restart instructions.
- [AGENTS.md](AGENTS.md): durable working rules for ChatGPT, Copilot, and other coding agents.
- [MVP tracker #1 (closed)](https://github.com/fgolos/hibiki/issues/1), [UX feedback inbox #2](https://github.com/fgolos/hibiki/issues/2), [Japanese pronunciation and bilingual speech #33](https://github.com/fgolos/hibiki/issues/33), and [Production promotion plan #10](https://github.com/fgolos/hibiki/issues/10).

### Local UI modes

`npm run dev` remains the offline, read-only mock on loopback. The former unauthenticated, unencrypted LAN proxy was removed.

On Windows, `npm run dev:real` starts a separate HTTPS server using the existing ignored `.env.preview.local` DEV configuration. **It has no authentication: anyone who can reach its address can read the full DEV library and listen to its audio.** Use it only on a trusted network and stop it with Ctrl+C when finished. Its routes are read-only; the current web UI does not edit or delete episodes. The configured database and storage credentials may nevertheless have broader privileges. It refuses database and storage targets outside the configured DEV branch.

#### Start and use on iPhone

1. On Windows, connect to a trusted Wi-Fi network. Node.js 22+, Git for Windows and the existing ignored `.env.preview.local` DEV configuration are required. This file is machine-local and is not restored by cloning the repository; do not print or commit it. If it is missing, stop and arrange authorized DEV configuration without exposing credentials.
2. From the repository directory, run `npm run dev:real`. It automatically detects the active private Wi-Fi address, starts HTTPS and prints the URL and the path to its public `local-ca.crt`. Keep the terminal open. No password is required.
3. Connect the iPhone to the same Wi-Fi and open the printed HTTPS URL. When finished, stop the server with Ctrl+C. To use it again, repeat steps 1–3; the certificate is reused for the same address.

**First time on an iPhone:** the script creates a local certificate authority and server certificate in `%LOCALAPPDATA%\Hibiki\local-https\<Wi-Fi address>`. Securely transfer **only** the printed `local-ca.crt` to the phone and install the certificate profile. Then, separately, enable full trust for **Hibiki Local Development CA** under **Settings → General → About → Certificate Trust Settings** ([Apple instructions](https://support.apple.com/en-gw/102390)). Reopen the printed URL in Chrome. Installing the profile alone is not enough: the owner confirmed the security warning disappeared only after enabling full trust and confirmed iPhone audio playback.

Never transfer either `.key` file. A trusted root CA grants broad trust, so protect its private key and remove the certificate from device trust when no longer needed. The script does not automatically change Windows or iPhone trust settings; a desktop browser also needs the certificate trusted to verify the connection.

#### Troubleshooting

- **Still says “connection is not secure”:** check that full trust is enabled, that the installed certificate came from the path printed by the currently running server, and that Chrome uses the exact printed HTTPS address. Do not bypass the warning. A new Wi-Fi IP generates a different certificate that must be installed and trusted again. Certificates also expire (server: one year; CA: two years); the launcher does not automatically renew them. Investigate before replacing existing certificate files, and remove old device trust when no longer needed.
- **“Local access denied”:** use the exact printed URL. The owner saw this once on iPhone before it later opened; the cause was not established. After restarting the current server and retrying, the terminal reports the failed guard as `host`, `origin` or `fetch-site` without printing request headers or URLs. Use that information to investigate rather than disabling the checks.
- **No unique Wi-Fi address:** reconnect Wi-Fi and check for multiple active private addresses; the launcher stops instead of guessing. If the phone cannot reach the server, check the same Wi-Fi, device isolation and Windows firewall. HTTPS is encrypted but **does not authenticate visitors**; it does not make an untrusted network safe.
- **Testing scope:** this is the local UI against real DEV data and audio, not an offline mock. Automated local tests cannot replace iPhone playback and device checks. Real-data access and audio incur normal cloud usage, but there is no deployment or TTS render when opening the library.

The protected web DEV alias [hibiki-dev-fgolos.vercel.app](https://hibiki-dev-fgolos.vercel.app/) remains available through Vercel Authentication. In the 2026-12-15 iPhone UAT, the owner confirmed Safari playback, navigation and episode switching, seeking, speed, resume position, transcript navigation/highlighting, and lock-screen controls/artwork. Desktop and private-audio-URL expiry results were not reported. VoiceOver and authorization-expiry/privacy-cleanup checks are deferred, not passed, and are not blockers for the current personal-use milestone. Furigana on annotated content has owner acceptance; first-render player activation remains to be checked during a genuine first render. The original single-episode isolation criterion for [issue #23](https://github.com/fgolos/hibiki/issues/23) remains superseded.

The global player continues across library and lesson navigation. Selecting Play or a transcript line switches to that lesson; simply opening it does not interrupt the current audio. Playback positions are stored locally by episode and playable revision, and speed and furigana preferences stay on the device. Playback resumes only after an explicit action. Completing a lesson clears its saved position. If an existing protected request confirms sign-out, open tabs are notified locally, playback stops and saved positions are removed; speed and furigana preferences remain. Sign-out cannot be detected until at least one tab observes authentication loss. Network and generic server failures do not clear positions.

The isolated MCP DEV alias is `https://hibiki-mcp-fgolos.vercel.app/mcp`. An authenticated client with write access can call `render_episode` directly when the user requests audio; `prepare_render` is optional and does not authorize the job. Select `speech-sdk` for adaptive timing. Internal plan fingerprints protect job and audio integrity. Uncertain provider or workflow-start outcomes retain the global render lock for investigation, rather than risking a second synthesis. A successful render keeps the previous audio until the new WAV is stored and activated. Temporary fragments are removed after success when storage permits; `cleanup_pending` reports unfinished cleanup.

The maximum episode duration defaults to 2,700,000 ms (45 minutes). Set `HIBIKI_MAX_EPISODE_DURATION_MS` to a positive integer no greater than 2,700,000 to lower it; invalid values fail closed. Keep the setting unchanged while jobs are active, since it is part of their integrity-checked plan. The legacy synchronous path also retains its lower 900,000 ms cap.

The development-only migration `db/003_long_render.sql` is applied to Neon development branch `br-flat-hat-bgr0jn4f`, database `hibiki`. At the 2026-12-10 checkpoint, the isolated MCP Preview was deployment `dpl_G8WpHbukcbm5JLosSvxsBbhq6o5D`. Route isolation, authenticated read-only MCP access and ChatGPT tool discovery were confirmed. The owner-approved identical-script revision 2 rendered successfully in one batch, with revision 1 remaining active while it ran. The final read-only check confirmed revision 2 `ready` and active, 1/1 batches complete, duration 233,790 ms, no warnings, no cleanup pending and no error. The owner reports all iPhone playback/seek, management and privacy checks passed. Live title search and category listing returned the expected episode; `npm test` passed 61/61 at that checkpoint. Content/voice feedback moved to issue #2, and technical issue #1 is closed. Exact per-run Workflow usage remains unverified. `scripts/prepare-mcp-build.mjs` prepares a new staging directory outside the repository; do not deploy the combined repository root to the public MCP alias. Never apply the migration to Production.
