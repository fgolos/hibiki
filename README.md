# Hibiki · 響き

**Your personal Japanese audio classroom.**

Hibiki is a private, cloud-first audio lesson library. ChatGPT authors the lessons using the learner's actual study context; Hibiki stores the approved script, renders audio faithfully, and makes it easy to listen and organize. No LLM runs inside Hibiki.

## One daily workflow

1. Discuss Japanese in ChatGPT; request an audio lesson when useful.
2. ChatGPT authors complete original content: natural Japanese, context, readings, explanations, questions, pauses, voices and categories.
3. ChatGPT sends a structured script to Hibiki via authenticated MCP.
4. Hibiki renders that script, records job status, and returns a stable episode link. No manual transfer or developer involvement.
5. Owner listens in the private web app (iPhone first); edits title, categories, or deletes lessons.
6. ChatGPT can search the library and read scripts. Drafts may be edited; correcting a published lesson requires a new episode.

## MVP: one complete vertical slice

- One owner, private access to application, MCP, database and audio. Separate production/dev resources; deployed read/write/audio endpoints require authentication. Local development offers read-only MOCK, local-data LOCAL and DEV-only CLOUD over unauthenticated trusted-LAN HTTPS. These local exceptions bind only loopback and the selected private Wi-Fi address; never expose or port-forward them to the Internet.
- Vercel web app + server-side API/MCP; Neon Postgres is the source of truth. Private Neon Object Storage for audio, with expiring signed URLs and byte-range playback; no Vercel Blob or Supabase. Azure Speech TTS is verified for the initial Preview pilot. The consolidated candidate uses Svetlana, Nanami and Keita only. No LLM API.
- One concise validated scenario format; ordered utterances with stable IDs, locale, display text, optional translation and confirmed pronunciation override, voice, pace and pause after. Japanese `readingAnnotations` provide author-verified display ruby on explicit UTF-16 text ranges; they do not change canonical text or speech. Whole-utterance `reading` and span-level `ttsAnnotations` remain separate speech controls. See the [teaching protocol](docs/teaching-protocol.md) for the contract and listening caveats. Optional `expectedAnswerId` links a spoken recall cue to its expected answer utterance. When paired with `adaptiveDifficulty` and `learnerProficiency`, Hibiki can insert a deterministic pause from that answer's already-rendered, bookmark-bounded PCM span; an explicit `pauseAfterMs`, including zero, takes precedence. Adaptive timing adds no speech request and never authors or rewrites lesson content. Explicit repetitions stay in the ordered script.
- Minimal catalog: stable episode ID, title, description, timestamps, multiple categories, one script, at most one published audio artifact and its render job state. No raw conversation or textbook uploads.
- MCP: create from script, get including script and status, list/search, update metadata/script, retry rendering, manage categories, delete with owner intent. Use stable IDs, bounded inputs, idempotent create and retry. Tool availability and OAuth acceptance must be proven in actual ChatGPT.
- Generation: draft/queued/running/ready/failed episode state, authenticated direct rendering, sequential bounded speech requests and local exact pauses. A failed job requires an explicit retry; an unknown outcome requires investigation. Published educational content is immutable. No automatic rewriting or semantic assumptions.
- Private responsive library, search/categories, episode detail/shareable-to-owner link, native audio controls and seek; rename, recategorize, delete with confirmation. iPhone foreground/background/lock-screen Bluetooth checks on real device.
- End-to-end acceptance: ChatGPT creates a small real lesson -> MCP returns a job and stable link -> render succeeds -> owner opens link and plays/seeks on iPhone -> metadata can be edited without changing content -> a correction uses a new episode. Repeat without opening Copilot. Mock tests plus separately approved live DEV and real-device acceptance.
- The first pedagogical experiment is Minna no Nihongo II lesson 26, ～んです. Review naturalness, readings, pacing and active recall with the owner. Content quality is measured by what the owner learns, not by number of generated episodes.

## Non-goals

No automatic lesson authoring, LLM agents, prompt builder, recommender engine, textbook OCR, elaborate workflow UI, Windows app, public sharing, Spotify upload, marketplace, multi-user platform, or migration from Japanese Shadowing Generator in MVP. Do not touch the previous app or its data. Do not add paid resources without owner agreement.

## After the first useful lesson

Only based on actual learning feedback: synchronized transcript/ruby, listening progress and feedback, export/backup, optional private RSS and offline playback. Preserve the structured script and stable episode identity.

## Status

Development is paused until January 2027; ordinary LOCAL lesson use may continue. LOCAL MP3 is owner-accepted, Neon Object Storage is retained, and cloud MP3 verification/migration remains deferred in [#66](https://github.com/fgolos/hibiki/issues/66). Production remains a protected empty placeholder, unconnected to working data or credentials.

For development, use the concise [current-state checkpoint](docs/continuation.md) and [roadmap #54](https://github.com/fgolos/hibiki/issues/54) for status, deployment references, blockers and next steps. Historical evidence remains in Git, Issues and PRs; infrastructure procedures are in [bootstrap](docs/bootstrap.md).

## Work on Hibiki

Use Node.js 22 or newer for local development and deployment; the pinned Speech SDK dependency requires it.

- [Development checkpoint](docs/continuation.md): current state and LOCAL preservation precautions; read/update for development or material project-state changes, replacing outdated state rather than appending history.
- [Teaching protocol and mandatory JSON contract](docs/teaching-protocol.md): use for lesson authoring and JSON preparation. Ordinary lesson authoring, JSON preparation, LOCAL imports and rendering do not require reading or updating the development checkpoint; all security and authorization rules still apply. Launch/import instructions are below.
- [AGENTS.md](AGENTS.md): durable working rules and UI consistency guidance for contributors and coding agents.
- [MVP tracker #1 (closed)](https://github.com/fgolos/hibiki/issues/1), [UX feedback inbox #2](https://github.com/fgolos/hibiki/issues/2), [Japanese pronunciation and bilingual speech #33](https://github.com/fgolos/hibiki/issues/33), and [Production promotion plan #10](https://github.com/fgolos/hibiki/issues/10).

### Local UI modes

Choose the mode deliberately. On Windows, all three commands use the same local HTTPS setup and bind loopback plus the one detected private Wi-Fi IPv4 address. They require no extra flags or login. The UI shows the active mode as **MOCK**, **LOCAL** or **CLOUD**. The server keeps Host and Origin checks, blocks cross-site writes and iframes, and allows ordinary top-level links. Anyone on the trusted LAN can use the mode's permissions, so stop the server with Ctrl+C when finished and never expose or port-forward it publicly.

- `npm run dev` (**MOCK**) is a fully offline, read-only fixture with silent sample audio. It needs no database, cloud credentials or Azure configuration.
- `npm run dev:local` (**LOCAL**) uses only the local PostgreSQL working copy and local audio storage. It never loads `.env.preview.local`, Neon or Vercel credentials. Use the existing verified local snapshot; `local:refresh` is a separate cloud-transfer operation, not a LOCAL startup requirement. Real rendering uses Azure Speech when `AZURE_SPEECH_KEY` and `AZURE_SPEECH_REGION` are configured in ignored `.env.local.local`. Without Azure settings, browsing, editing and playback of existing episodes still work, and rendering reports the missing service instead of substituting simulated audio.
- `npm run dev:real` (**CLOUD**) uses the DEV Neon branch/database and DEV object-storage bucket. It supports the same create, JSON import, edit, render, playback and delete lifecycle as LOCAL. It requires the existing ignored `.env.preview.local`; startup fails closed unless the target is exactly the configured DEV database, branch and bucket, and rejects Production configuration. This mode is **unauthenticated and writable**: anyone who can reach the trusted-LAN address can read DEV data, create/edit/delete DEV episodes, and request Azure rendering. Use only on a trusted network.

LOCAL and CLOUD share the same backend, UI, lifecycle rules and Azure Speech SDK rendering queue; ordinary scripts use the SDK bookmark timeline so transcript synchronization, authored pauses and voice selection are retained. The shared local lock serializes Azure use between those modes. Existing Preview/MCP callers remain Preview-gated. MOCK cannot create or change data. `dev:local` and `dev:real` automatically reload open pages when `index.html`, `ui.mjs`, or the artwork changes; reloading interrupts playback and does not restart it automatically. Restart the server after changing server modules.

Newly published episode audio is encoded after the assembled PCM, authored pauses, adaptive timing and bookmark timeline are complete. The selected output is 64 kb/s CBR, mono, 24 kHz MP3 with Xing metadata; existing WAV playback remains supported. Encoding and decoded-frame validation require FFmpeg with `libmp3lame`, available as `ffmpeg` on `PATH` or through `HIBIKI_FFMPEG_PATH`. Missing or failed encoding prevents publication. Local snapshot verification also decodes MP3 assets with FFmpeg. Vercel function packaging and runtime availability have not been verified; do not assume deployed rendering supports MP3 until a compatible FFmpeg binary is deliberately packaged and tested.

#### Import and edit a lesson

In LOCAL or CLOUD, select **+ Добавить урок** in the header from the library or an episode page. In the dialog, choose a `.json` script file or paste the JSON object into **Сценарий JSON**, then select **Создать урок**. Escape asks for confirmation if the import contains unsaved input; closing retains it until the page reloads. The server validates the script, creates a draft and opens it. MOCK remains read-only. For example, a minimal version-1 JSON script is:

```json
{
  "version": 1,
  "title": "今日はいい天気ですね",
  "categories": ["Practice"],
  "utterances": [
    { "id": "line-1", "locale": "ja-JP", "text": "今日はいい天気ですね。" }
  ]
}
```

Open an episode's menu and select **Изменить** to edit its title, description and categories in one dialog. Draft and failed episodes also show the JSON script field; it is hidden for other statuses. In LOCAL or CLOUD, use **Озвучить** or **Повторить озвучивание** beside the episode menu to start rendering. Escape asks for confirmation before closing with unsaved changes; confirmed closure retains them until the episode or page refreshes. Cancel asks before discarding changes. A completed render waits for an open editor to close before refreshing the episode. Metadata and script are saved separately: if the script save fails after metadata succeeds, the dialog reports the partial save and retains the script for retry. A ready/published lesson's script remains immutable; make a new episode for a correction. Metadata editing and permanent deletion use the existing optimistic-concurrency and deletion safeguards. LOCAL/CLOUD rendering uses the Azure Speech SDK with bookmark-based audio timelines; if Azure Speech is unavailable, the UI shows the error and the episode is not silently given fake audio.

#### Refresh and reset the offline library

`npm run local:refresh` is a distinct, read-only DEV transfer operation: it requires the ignored `.env.preview.local`, a direct (non-pooled) `HIBIKI_READONLY_DATABASE_URL` for `hibiki_copilot_reader`, and downloads any audio not already present in the checksummed cache. It verifies the DEV branch/database, role, read-only transaction, audio hashes/durations and source manifest before activation. Run it only when remote access and transfer allowance are available; ordinary LOCAL use does not call Neon or Vercel. An unchanged refresh reuses checksummed audio. No refresh or live Neon access was performed for the current development-mode work.

Stop `dev:local` before refresh or reset; its operation lock prevents concurrent changes. Both commands now block if the working database contains episode IDs not present in the verified snapshot, protecting locally authored episodes from accidental loss. Back up or explicitly delete those episodes before continuing. Other disposable edits to snapshot episodes can still be replaced. A failed refresh leaves the previous working copy active. Reset restores both database and audio from the last verified snapshot and does not require `.env.preview.local` or cloud access.

On 2026-12-16, the first refresh downloaded 34 audio assets (about 248.7 MiB including the database dump); an unchanged refresh downloaded none and reused all 34 (about 62.7 KiB for the dump). Offline reset restored 37 episodes and all 34 verified audio assets with cloud variables removed.

PostgreSQL 18.7 must be installed at `%LOCALAPPDATA%\Programs\PostgreSQL\18.7-edb-binaries\pgsql\bin` (or set `HIBIKI_PG_BIN`). Its data directory is `%LOCALAPPDATA%\Hibiki\local-dev\database`; the local database listens on `127.0.0.1:55439` only. Snapshots, checksummed audio cache, mutable working audio, staging data and state are stored separately under `%LOCALAPPDATA%\Hibiki\local-dev`. Treat this as a disposable development copy, **not a backup**. If PostgreSQL reports an incomplete cluster or refresh/reset reports a failed activation, stop and inspect the operation log and local state; do not delete the last snapshot or manually switch `state.json`.

The local UI binds to the detected private Wi-Fi address on HTTPS port 3443 by default. It has **no login**. LOCAL permits full local episode create/edit/delete; CLOUD permits the same operations against DEV. PostgreSQL remains loopback-only. For another port, set `HIBIKI_LOCAL_PORT` before starting the server.

#### Start and use on iPhone

On Windows, connect to trusted Wi-Fi and run one of `npm run dev`, `npm run dev:local` or `npm run dev:real`. LOCAL needs a verified working snapshot; do not run `local:refresh` unless its remote access and transfer are approved. CLOUD requires `.env.preview.local`. Each mode prints the loopback URL, the trusted-LAN Safari URL, and the path to the public `local-ca.crt`. Keep the terminal open.

Connect the iPhone to the same trusted Wi-Fi network and open the URL printed for the chosen mode. Stop the server with Ctrl+C when finished. The certificate is reused for the same address.

**First time on an iPhone:** the script creates a local certificate authority and server certificate in `%LOCALAPPDATA%\Hibiki\local-https\<Wi-Fi address>`. Securely transfer **only** the printed `local-ca.crt` to the phone and install the certificate profile. Then, separately, enable full trust for **Hibiki Local Development CA** under **Settings → General → About → Certificate Trust Settings** ([Apple instructions](https://support.apple.com/en-gw/102390)). Reopen the printed URL in Safari. Installing the profile alone is not enough; enable full trust before use. The owner reported offline local iPhone UAT passed on 2026-12-16.

#### Owner UAT checklist

1. Confirm MOCK shows its badge, plays the fixture and rejects writes.
2. Owner LOCAL UAT passed on 2026-12-17: JSON import (including a furigana-bearing script), episode creation, Azure rendering, Russian and Japanese speech, practice pauses, transcript synchronization and iPhone playback. Check the new import dialog and episode menu on desktop and iPhone.
3. Confirm a locally authored episode blocks `local:refresh` and `local:reset` until it is backed up or explicitly deleted.
4. After the transfer allowance resets, start CLOUD and confirm its badge and DEV-only create/edit/delete behavior; keep the test episode unrendered unless separately needed.
5. On iPhone Safari over the same trusted Wi-Fi, open each mode's printed URL and verify HTTPS trust, playback and external-link navigation; stop each server afterward.

Never transfer either `.key` file. A trusted root CA grants broad trust, so protect its private key and remove the certificate from device trust when no longer needed. The script does not automatically change Windows or iPhone trust settings; a desktop browser also needs the certificate trusted to verify the connection.

#### Troubleshooting

- **Still says “connection is not secure”:** check that full trust is enabled, that the installed certificate came from the path printed by the currently running server, and that Chrome uses the exact printed HTTPS address. Do not bypass the warning. A new Wi-Fi IP generates a different certificate that must be installed and trusted again. Certificates also expire (server: one year; CA: two years); the launcher does not automatically renew them. Investigate before replacing existing certificate files, and remove old device trust when no longer needed.
- **“Local access denied”:** use the exact printed URL. The owner saw this once on iPhone before it later opened; the cause was not established. After restarting the current server and retrying, the terminal reports the failed guard as `host`, `origin` or `fetch-site` without printing request headers or URLs. Use that information to investigate rather than disabling the checks.
- **No unique Wi-Fi address:** reconnect Wi-Fi and check for multiple active private addresses; the launcher stops instead of guessing. If the phone cannot reach the server, check the same Wi-Fi, device isolation and Windows firewall. HTTPS is encrypted but **does not authenticate visitors**; it does not make an untrusted network safe.
- **Testing scope:** MOCK and LOCAL browsing/editing/playback work without cloud access. LOCAL/CLOUD real rendering calls Azure Speech and is serialized by a shared tokenized lock directory; stale lock cleanup cannot remove a replacement owner, and invalid lock state fails closed for inspection. CLOUD reads/writes DEV and incurs cloud usage. Automated tests use simulated TTS only.

The protected web DEV alias [hibiki-dev-fgolos.vercel.app](https://hibiki-dev-fgolos.vercel.app/) remains available through Vercel Authentication. In the 2026-12-15 iPhone UAT, the owner confirmed Safari playback, navigation and episode switching, seeking, speed, resume position, transcript navigation/highlighting, and lock-screen controls/artwork. The owner reported all 10/10 iPhone UAT checks passed on 2026-12-16; the checklist is recorded in [roadmap #54](https://github.com/fgolos/hibiki/issues/54). VoiceOver and authorization-expiry manual checks were explicitly deferred; they were not performed or passed and are not blockers for #52. Furigana on annotated content has owner acceptance; first-render player activation remains to be checked during a genuine first render. The original single-episode isolation criterion for [issue #23](https://github.com/fgolos/hibiki/issues/23) remains superseded.

The player belongs to the viewed lesson: opening a playable episode prepares its bottom player paused at the saved position; leaving for another episode or the library stops audio and saves progress. Switching apps or locking the phone does not intentionally stop playback. Each playable library row has a separate play/resume button that opens the lesson and requests playback; the rest of the row opens it paused. Browser playback restrictions are reported in the player and may require another tap. Partial episodes show a thin progress line. In the #52 target, positions are stored by episode ID; the old active-playable position is copied without removing historical entries. Completing a lesson clears its saved position. Speed and furigana preferences also stay on the device. If an existing protected request confirms sign-out, open tabs are notified locally, playback stops and saved positions are removed; speed and furigana preferences remain. Sign-out cannot be detected until at least one tab observes authentication loss. Network and generic server failures do not clear positions. The owner reported 10/10 iPhone UAT checks passed on 2026-12-16 for the deployed version, not the undeployed #52 changes.

The UX rework in [#51](https://github.com/fgolos/hibiki/issues/51) places the lesson player in a bottom dock with a seek bar, play/pause and 15-second skips, including before playback. The separate "Слушать этот урок" button is removed. Its menu contains playback speed and, for an annotated viewed lesson, the furigana switch. In an episode, the matching auto-scroll switch follows its audio; manually scrolling turns it off, and turning it on returns to the current phrase. Space toggles playback and the left/right arrows skip when focus is outside controls. Playback errors clear once audio actually starts; storage warnings remain separate. The library now searches episode titles and descriptions. This iteration is deployed to protected web Preview; the owner reported all 10/10 iPhone UAT checks passed on 2026-12-16. VoiceOver and authorization-expiry manual checks were deferred, not passed, and are not blockers for #52.

The library shows each playable episode's generation date and local time alongside its duration; if no generation date exists, it uses the episode creation date. Non-ready status appears on the same metadata line. The category selector combines with title/description search and sorting by creation date (newest or oldest first) or title. Both Preview and local modes load 50 matches initially, with "Показать ещё" for subsequent batches; search, category and sorting apply before pagination. Loading failures preserve existing rows and allow retry. Changing filters or returning from a lesson loads the first batch again; search, category and sort selections stay in place. The × in the search field clears only the search; "Все категории" clears only the category filter; "Сбросить" (↺ on narrow screens) clears both filters and restores newest first. On narrow screens, a dot marks an active category and its name is shown inside the category menu. Category choices remain available even when no episodes match. Restart the local server after changes to its server modules; UI auto-reload does not load server changes.

The light and dark themes use warm neutrals, soft blue controls and highlight, and muted-teal furigana. The owner accepted the transcript spacing and paired highlight locally. The active marker sits outside the text alignment with an 8px highlight-colored gap. Panels have compact bottom clearance, preserving room for the dock and mobile safe area. The lock-screen artwork remains unchanged. The deployed queued-state fix hides the decorative fill while progress is indeterminate, preserving the existing status and animated track. The owner reported 10/10 iPhone UAT checks passed. VoiceOver and authorization-expiry manual checks were deferred, not passed, and are not blockers for #52.

The isolated MCP DEV alias is `https://hibiki-mcp-fgolos.vercel.app/mcp`. An authenticated client with write access can call `render_episode` directly when the user requests audio; `prepare_render` is optional and does not authorize the job. Select `speech-sdk` for adaptive timing. Internal plan fingerprints protect job and audio integrity. Uncertain provider or workflow-start outcomes retain the global render lock for investigation, rather than risking a second synthesis. In the #52 target, an artifact is published only after validation; published lessons cannot be re-rendered. Temporary fragments are removed after success when storage permits; `cleanup_pending` reports unfinished cleanup.

The maximum episode duration defaults to 2,700,000 ms (45 minutes). Set `HIBIKI_MAX_EPISODE_DURATION_MS` to a positive integer no greater than 2,700,000 to lower it; invalid values fail closed. Keep the setting unchanged while jobs are active, since it is part of their integrity-checked plan. The legacy synchronous path also retains its lower 900,000 ms cap.

The development-only migration `db/003_long_render.sql` is applied to Neon development branch `br-flat-hat-bgr0jn4f`, database `hibiki`. At the 2026-12-10 checkpoint, the isolated MCP Preview was deployment `dpl_G8WpHbukcbm5JLosSvxsBbhq6o5D`. Route isolation, authenticated read-only MCP access and ChatGPT tool discovery were confirmed. The owner-approved identical-script revision 2 rendered successfully in one batch, with revision 1 remaining active while it ran. The final read-only check confirmed revision 2 `ready` and active, 1/1 batches complete, duration 233,790 ms, no warnings, no cleanup pending and no error. The owner reported iPhone playback/seek and management checks passed at that checkpoint; it did not verify VoiceOver or authorization-expiry behavior. Live title search and category listing returned the expected episode; `npm test` passed 61/61 at that checkpoint. Content/voice feedback moved to issue #2, and technical issue #1 is closed. Exact per-run Workflow usage remains unverified. `scripts/prepare-mcp-build.mjs` prepares a new staging directory outside the repository; do not deploy the combined repository root to the public MCP alias. Never apply the migration to Production.
