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
- One concise validated scenario format; ordered utterances with stable IDs, locale, display text, optional translation and confirmed pronunciation override, voice, pace and pause after. Explicit repetitions via the ordered script, not a pedagogical algorithm.
- Minimal catalog: episode stable ID, title, description, timestamps, multiple categories, script, current playable revision and render job state. No raw conversation or textbook uploads.
- MCP: create from script, get including script and status, list/search, update metadata/script, retry rendering, manage categories, delete with owner intent. Use stable IDs, bounded inputs, idempotent create and retry. Tool availability and OAuth acceptance must be proven in actual ChatGPT.
- Generation: queued/running/ready/failed revision state, bounded one-shot approval, sequential speech fragments and local exact pauses. No persistent fragment workflow unless real use requires it. Preserve last playable revision until new audio is valid. No automatic rewriting or semantic assumptions.
- Private responsive library, search/categories, episode detail/shareable-to-owner link, native audio controls and seek; rename, recategorize, delete with confirmation. iPhone foreground/background/lock-screen Bluetooth checks on real device.
- End-to-end acceptance: ChatGPT creates a small real lesson -> MCP returns job and stable link -> render succeeds -> owner opens link and plays/seeks on iPhone -> ChatGPT reads and revises an existing episode -> old version remains available during render -> updated episode plays. Repeat without opening Copilot. Mock tests plus explicit live TTS budget and real-device acceptance.
- The first pedagogical experiment is Minna no Nihongo II lesson 26, ～んです. Review naturalness, readings, pacing and active recall with the owner. Content quality is measured by what the owner learns, not by number of generated episodes.

## Non-goals

No automatic lesson authoring, LLM agents, prompt builder, recommender engine, textbook OCR, elaborate workflow UI, Windows app, public sharing, Spotify upload, marketplace, multi-user platform, or migration from Japanese Shadowing Generator in MVP. Do not touch the previous app or its data. Do not add paid resources without owner agreement.

## After the first useful lesson

Only based on actual learning feedback: synchronized transcript/ruby, individual utterance re-rendering, listening progress and feedback, export/backup, optional private RSS and offline playback. Preserve the structured script and revision identity now so these are possible without rebuilding the system.

## Status

Protected empty Production remains unconnected to working data. Protected web Preview and separate isolated MCP Preview are live. The owner accepted [Active Recall with Svetlana and response cues](https://hibiki-29wbahlhv-fgolos.vercel.app/#63f81334-7a7d-4845-9291-a4f41fdc3efe); [Vocabulary in Context](https://hibiki-29wbahlhv-fgolos.vercel.app/#20621013-470d-415b-987d-4fd883f65423) was rendered locally and awaits listening. Cue support has not been deployed to the MCP Preview. A read-only Copilot SDK MCP call succeeded; ChatGPT's current end-to-end rendering remains unverified. See [current handoff](docs/continuation.md) for status and next action.

## Work on Hibiki

- [Project handoff / local VS Code setup](docs/continuation.md): current checkpoint, tested local mock mode, restart instructions.
- [AGENTS.md](AGENTS.md): durable working rules for ChatGPT, Copilot, and other coding agents.
- [MVP tracker #1](https://github.com/fgolos/hibiki/issues/1) and [UX feedback inbox #2](https://github.com/fgolos/hibiki/issues/2).

The long-render candidate is local only. It prepares a revision-specific plan before the assistant asks the owner to approve one attempt, then processes bounded batches sequentially. The plan fingerprint binds the request to that plan; it is not independent proof of human consent. Uncertain provider or workflow-start outcomes retain the global render lock for investigation, rather than risking a second synthesis. A successful render keeps the previous audio until the new WAV is stored and activated. Temporary fragments are removed after success when storage permits; `cleanup_pending` reports unfinished cleanup.

The candidate needs development-only migration `db/003_long_render.sql`, an isolated MCP-only Workflow deployment, and actual Preview/ChatGPT validation before use. `scripts/prepare-mcp-build.mjs` prepares a new staging directory outside the repository; do not deploy the combined repository root to the public MCP alias. Never apply the migration to Production.
