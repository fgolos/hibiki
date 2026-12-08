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
- Vercel web app + server-side API/MCP; Neon Postgres is the source of truth. Private Neon Object Storage for audio, with expiring signed URLs and byte-range playback; no Vercel Blob or Supabase. Azure Speech TTS is verified for the initial Preview pilot. The consolidated candidate uses Masha encouraging, Nanami and Keita only. No LLM API.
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

Protected empty Production remains unconnected to working data. Protected web Preview and separate isolated MCP Preview are live; actual ChatGPT OAuth/read/write/render was verified on the original #3 code. The consolidated MCP-only Preview is now on the existing MCP alias; authenticated read/create verified. The first authorized excerpt render failed a pre-publication silence check, and no faulty audio was published. Selected voices and historical experiments are recorded in [voice research](docs/voice-research.md); see [current handoff](docs/continuation.md) for verified status, remaining integration/quality checks and next action.

## Work on Hibiki

- [Project handoff / local VS Code setup](docs/continuation.md): current checkpoint, tested local mock mode, restart instructions.
- [AGENTS.md](AGENTS.md): durable working rules for ChatGPT, Copilot, and other coding agents.
- [MVP tracker #1](https://github.com/fgolos/hibiki/issues/1) and [UX feedback inbox #2](https://github.com/fgolos/hibiki/issues/2).
