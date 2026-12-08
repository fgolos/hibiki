# Hibiki — project handoff

**Last updated: 2026-12-08.** This is a compact continuation checkpoint, not a duplicate of all design details. Check current code, Issues and deployment before making changes.

## What Hibiki is

Personal Japanese audio classroom for Fyodor. ChatGPT is the teacher and author; Hibiki is a faithful renderer, storage, and listener. Native Japanese and Russian explanation, naturally chosen examples, deliberate active recall, and explicit translations/pauses. Avoid overengineering. See [README](../README.md) and [MVP issue #1](https://github.com/fgolos/hibiki/issues/1).

## Verified state

- Dedicated Neon dev database and private Neon object storage; Vercel protected Preview can read/write and serve signed audio; anonymous access denied and HTTP byte range verified. [Infrastructure details](bootstrap.md).
- Production is a protected empty page without working credentials/data. Old app remains untouched. No automatic Git-to-Vercel deploy pipeline is configured; current Preview was deployed from source through Vercel.
- First original mini-lesson: [～んです — объясняем причину](https://hibiki-8w7eauajj-fgolos.vercel.app/#350f22e6-64f0-4879-9741-6c7d93c2ac28). Actual Azure Speech synthesis succeeded (66.55 seconds; validated 24 kHz mono WAV; ready status). Owner listened successfully, reported no audio issues. First exercise intentionally short; normal lessons should be long enough for their learning goal. Russian transcript translations were display-only; for real audio-first learning, put spoken translations into the ordered utterances when appropriate, and preserve pause-before-answer/repetition when pedagogically useful. Do not blindly voice every translation.
- Existing catalog create/get/list, stable IDs, validation, initial idempotency and WAV/SSML tests. MCP implementation is in [draft PR #3](https://github.com/fgolos/hibiki/pull/3) (`feat/private-mcp`): 8 SDK tools, owner OAuth with fixed ChatGPT callback and PKCE, read/write scopes, gated Azure rendering, immutable revisions. 18 offline tests pass, including SDK handshake/tool discovery, scope denial and render failure preservation. Dev Neon additive migration `002_mcp_oauth.sql` applied, original episode count still 1. [Protected MCP Preview](https://hibiki-a276fga8c-fgolos.vercel.app/) built READY; `/mcp` and discovery correctly return 503 without config, `/api/library` returns original ready episode. Production unchanged. No authenticated live MCP connection, full render/revision acceptance, manual library editing or iPhone acceptance proven yet.
- New local UI mode: `npm run dev` serves the same interface with a read-only fixture and six seconds of silence. Local smoke checks pass; no Neon or Azure access.

## MCP ingress (2026-12-08)

Owner explicitly authorized a separate HTTPS MCP ingress. [MCP endpoint](https://hibiki-mcp-fgolos.vercel.app/mcp) is mapped to the isolated Preview deployment `dpl_9G3JZXf16xoBgPswkjqJPL9mcWJe` (`hibiki-3waneg0b1-fgolos.vercel.app`) with an alias-specific protection override. Anonymous requests confirmed MCP 503 (no key configured), `/api/library` 404, `/api/render-demo` 404, whereas protected web Preview returns 302 for all three. Project-level SSO is unchanged. Only `api/mcp.mjs`, `api/oauth.mjs`, their `src` dependencies, package files, minimal static index and restricted rewrites are included. **Never repoint this public alias to a general web deployment.** `HIBIKI_MCP_ORIGIN` and `HIBIKI_WEB_ORIGIN` set as Preview-only nonsecret variables; no TTS permission enabled.

## Next step

Complete private MCP connection. Owner must add `HIBIKI_MCP_KEY` as Sensitive Preview-only directly in Vercel (minimum 32 random characters, retained privately), then deploy the isolated source bundle again, assign the alias only after confirming absence of web/library/demo routes, and reverify the alias-specific override and anonymous denial. Owner authorized this isolated ingress only, **not** opening the existing web app or production. Do not paste credentials into chat. Use the existing Preview development database and storage only. The OAuth client is `hibiki-chatgpt`, fixed ChatGPT callback, PKCE S256, `library.read library.write`, no client secret; access tokens expire after seven days. New ingress must not include unprotected UI, library API or demo render endpoint. Verify anonymous denial, OAuth discovery, connect private ChatGPT app, list/get real pilot, then create a substantive lesson with explicitly approved TTS budget (current renderer disabled by default and capped at 12 utterances/1500 characters). Preserve protected Preview/production isolation. No expansion of access or paid usage without owner approval. Use [#1](https://github.com/fgolos/hibiki/issues/1) for acceptance criteria. The owner asked to establish continuity/local editing/feedback before proceeding; these are now documented.

## Local development (Windows / macOS / Linux, VS Code)

Install Git and Node.js 24.x; authenticate GitHub using your normal credential manager (private repository). In the VS Code terminal:

```sh
git clone https://github.com/fgolos/hibiki.git
cd hibiki
npm ci
npm test
npm run dev
```

Open http://127.0.0.1:3000. The server binds to loopback and has no cloud integrations; the fixture title begins LOCAL MOCK. Edit `index.html` and refresh; restart if changing the fixture or dev server. The audio is deliberate synthetic silence, not the real podcast. Unit tests run without cloud credentials. Full integration is verified against protected Preview, not the local mock.

For a change use a branch, for example `git switch -c ux/player-controls`, test and commit, then push and open a PR. The repo is the common source for local and cloud work; pull the latest changes before starting. A push does not currently redeploy Vercel automatically. Request a new protected Preview when needed. Do not download or copy Production credentials; real integration from a laptop requires a separate explicitly approved dev-only setup. The local server has no mutating endpoints.

## UX feedback

[Issue #2 — UX feedback & improvements](https://github.com/fgolos/hibiki/issues/2) is the living inbox for impressions, screenshots, and wish lists (in Russian or English). Use comments for rough ideas; create a distinct issue for an independently actionable defect or feature after triage, with a link back to #2. Or tell ChatGPT and ask to capture the observation. Keep feedback separate from immediate implementation and track shipped issues/PRs.

## Restart in a new chat

Paste:

> Продолжим Hibiki: https://github.com/fgolos/hibiki. Прочитай AGENTS.md, README.md, docs/continuation.md и открытые Issues #1 и #2, проверь текущий код и статус Preview. Продолжай с фактически следующего шага, не трогай Production и старое приложение. Обнови checkpoint по завершении этапа.

No chat transcript or secret needs copying. Read current repository and actual issue status on each restart, and update this checkpoint at completed milestones.
