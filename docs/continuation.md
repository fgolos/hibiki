# Hibiki — project handoff

**Last updated: 2026-12-08.** This is a compact continuation checkpoint, not a duplicate of all design details. Check current code, Issues and deployment before making changes.

## What Hibiki is

Personal Japanese audio classroom for Fyodor. ChatGPT is the teacher and author; Hibiki is a faithful renderer, storage, and listener. Native Japanese and Russian explanation, naturally chosen examples, deliberate active recall, and explicit translations/pauses. Avoid overengineering. See [README](../README.md) and [MVP issue #1](https://github.com/fgolos/hibiki/issues/1).

## Verified state

- Dedicated Neon dev database and private Neon object storage; Vercel protected Preview can read/write and serve signed audio; anonymous access denied and HTTP byte range verified. [Infrastructure details](bootstrap.md).
- Production is a protected empty page without working credentials/data. Old app remains untouched. No automatic Git-to-Vercel deploy pipeline is configured; current Preview was deployed from source through Vercel.
- First original mini-lesson: [～んです — объясняем причину](https://hibiki-8w7eauajj-fgolos.vercel.app/#350f22e6-64f0-4879-9741-6c7d93c2ac28). Actual Azure Speech synthesis succeeded (66.55 seconds; validated 24 kHz mono WAV; ready status). Owner listened successfully, reported no audio issues. First exercise intentionally short; normal lessons should be long enough for their learning goal. Russian transcript translations were display-only; for real audio-first learning, put spoken translations into the ordered utterances when appropriate, and preserve pause-before-answer/repetition when pedagogically useful. Do not blindly voice every translation.
- Existing catalog create/get/list, stable IDs, validation, initial idempotency and WAV/SSML tests. MCP implementation is in [draft PR #3](https://github.com/fgolos/hibiki/pull/3) (`feat/private-mcp`): 8 SDK tools, owner OAuth with fixed ChatGPT callback and PKCE, read/write scopes, gated Azure rendering, immutable revisions. 19 offline tests pass, including SDK handshake/tool discovery, scope denial and render failure preservation. Dev Neon additive migration `002_mcp_oauth.sql` applied, original episode count still 1. [Protected MCP Preview](https://hibiki-a276fga8c-fgolos.vercel.app/) built READY; `/mcp` and discovery correctly return 503 without config, `/api/library` returns original ready episode. Production unchanged. No authenticated live MCP connection, full render/revision acceptance, manual library editing or iPhone acceptance proven yet.
- New local UI mode: `npm run dev` serves the same interface with a read-only fixture and six seconds of silence. Local smoke checks pass; no Neon or Azure access.

## MCP ingress (2026-12-08)

Owner explicitly authorized a separate HTTPS MCP ingress. [MCP endpoint](https://hibiki-mcp-fgolos.vercel.app/mcp) is mapped to isolated Preview `dpl_8LG94ttk7zVRLrucNVKQ1hrWJ5pf` (`hibiki-k0qsu7ijl-fgolos.vercel.app`) with an alias-specific protection override. Owner added Sensitive Preview-only `HIBIKI_MCP_KEY`; both public metadata endpoints return 200, anonymous GET and POST tools/list return 401, invalid callback and code return 400, valid PKCE authorize request returns 200 consent form. `/api/library` and `/api/render-demo` return 404 on the separate ingress; protected web Preview still returns 302 anonymously. Project-level SSO and Production unchanged. Browser OAuth fix: owner saw `Invalid origin` after submitting the key. Consent form previously used `Referrer-Policy: no-referrer`, which can cause Chrome to send `Origin: null`. Changed to `same-origin` for consent, retained exact origin and signed flow/cookie binding, set `no-referrer` on callback, allowed only registered ChatGPT callback in CSP. Local regression passed; public synthetic form GET 200, same-origin POST with deliberately wrong key reaches key check, foreign origin 403, missing nonce 400. Actual user consent still pending. Branch commit `63a2bc3b4f04c77921be8cc8925e8bd72a2f4507`. Only MCP/OAuth API, required src dependencies, package files, minimal static index and restricted rewrites are included. **Never repoint the public alias to a general web deployment.** `HIBIKI_MCP_ORIGIN` and `HIBIKI_WEB_ORIGIN` are Preview-only nonsecret variables. Rendering remains disabled.

Private standalone ZIP plugin [Hibiki](https://chatgpt.com/plugins/plugins_6b17c2e56398819194be30d679c7f472) created (v0.1.0, plugin ID `plugins_6b17c2e56398819194be30d679c7f472`), but owner reports Desktop-only. This is not the desired web ChatGPT MCP connection. Do not create more ZIP plugins as a workaround. Manifest and isolated routing versioned on PR #3, branch commit `255ba0cdaa4ecf48b6f6af3ce1f71935cb3ff3c8`. OAuth configuration and manifest read-back verified; no actual authenticated ChatGPT tool discovery yet.

## Next step

Owner registers the live MCP endpoint directly in ChatGPT web Plugins → + → Add custom MCP server, selecting OAuth, provided static client `hibiki-chatgpt`, no client secret, and requested `library.read library.write` scopes if offered. Create as a plugin (registered app ID should start `plugin_asdk_app`), install/connect and enter the personal key directly on Hibiki's OAuth consent page (never into chat). The previously uploaded standalone ZIP is not the web connection. See https://developers.openai.com/api/docs/guides/custom-mcp-server and https://developers.openai.com/plugins/build/plugins. Verify authenticated tools/list and list/get original pilot; then create a substantive original lesson once owner approves a bounded TTS budget (current renderer capped at 12 utterances/1500 characters, disabled by default). OAuth uses static client `hibiki-chatgpt`, fixed ChatGPT callback, PKCE S256, `library.read library.write`, no client secret; access tokens expire after seven days. Preserve protected Preview/Production isolation; no expansion of access or paid usage without owner approval. Use [#1](https://github.com/fgolos/hibiki/issues/1) for acceptance criteria.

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
