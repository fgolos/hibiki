# Hibiki — project handoff

**Last updated: 2026-12-08.** This is a compact continuation checkpoint, not a duplicate of all design details. Check current code, Issues and deployment before making changes.

## What Hibiki is

Personal Japanese audio classroom for Fyodor. ChatGPT is the teacher and author; Hibiki is a faithful renderer, storage, and listener. Native Japanese and Russian explanation, naturally chosen examples, deliberate active recall, and explicit translations/pauses. Avoid overengineering. See [README](../README.md) and [MVP issue #1](https://github.com/fgolos/hibiki/issues/1).

## Verified state

- Dedicated Neon dev database and private Neon object storage; Vercel protected Preview can read/write and serve signed audio; anonymous access denied and HTTP byte range verified. [Infrastructure details](bootstrap.md).
- Production is a protected empty page without working credentials/data. Old app remains untouched. No automatic Git-to-Vercel deploy pipeline is configured; current Preview was deployed from source through Vercel.
- First original mini-lesson: [～んです — объясняем причину](https://hibiki-8w7eauajj-fgolos.vercel.app/#350f22e6-64f0-4879-9741-6c7d93c2ac28). Actual Azure Speech synthesis succeeded (66.55 seconds; validated 24 kHz mono WAV; ready status). Owner listened successfully, reported no audio issues. First exercise intentionally short; normal lessons should be long enough for their learning goal. Russian transcript translations were display-only; for real audio-first learning, put spoken translations into the ordered utterances when appropriate, and preserve pause-before-answer/repetition when pedagogically useful. Do not blindly voice every translation.
- Existing catalog create/get/list, stable IDs, validation, initial idempotency and WAV/SSML tests. MCP implementation is in [draft PR #3](https://github.com/fgolos/hibiki/pull/3) (`feat/private-mcp`): 8 SDK tools, owner OAuth with fixed ChatGPT callback and PKCE, read/write scopes, gated Azure rendering, immutable revisions. 20 offline tests pass, including SDK handshake/tool discovery, scope denial and render failure preservation. Dev Neon additive migration `002_mcp_oauth.sql` applied, original episode count still 1. [Protected MCP Preview](https://hibiki-a276fga8c-fgolos.vercel.app/) built READY; `/mcp` and discovery correctly return 503 without config, `/api/library` returns original ready episode. Production unchanged. Authenticated live ChatGPT MCP read access verified on 2026-12-08: 8 tools available; list_episodes, list_categories and get_episode succeeded against the actual original mini-lesson (ready revision 1, 66.55 seconds, 8 utterances). Live write and render are now verified below; revision replacement acceptance, manual library editing and iPhone acceptance remain pending.
- New local UI mode: `npm run dev` serves the same interface with a read-only fixture and six seconds of silence. Local smoke checks pass; no Neon or Azure access.

## MCP ingress (2026-12-08)

Owner explicitly authorized a separate HTTPS MCP ingress. [MCP endpoint](https://hibiki-mcp-fgolos.vercel.app/mcp) is mapped to isolated Preview `dpl_8LG94ttk7zVRLrucNVKQ1hrWJ5pf` (`hibiki-k0qsu7ijl-fgolos.vercel.app`) with an alias-specific protection override. Owner added Sensitive Preview-only `HIBIKI_MCP_KEY`; both public metadata endpoints return 200, anonymous GET and POST tools/list return 401, invalid callback and code return 400, valid PKCE authorize request returns 200 consent form. `/api/library` and `/api/render-demo` return 404 on the separate ingress; protected web Preview still returns 302 anonymously. Project-level SSO and Production unchanged. Browser OAuth fix: owner saw `Invalid origin` after submitting the key. Consent form previously used `Referrer-Policy: no-referrer`, which can cause Chrome to send `Origin: null`. Changed to `same-origin` for consent, retained exact origin and signed flow/cookie binding, set `no-referrer` on callback, allowed only registered ChatGPT callback in CSP. Local regression passed; public synthetic form GET 200, same-origin POST with deliberately wrong key reaches key check, foreign origin 403, missing nonce 400. Owner successfully completed OAuth consent, and authenticated ChatGPT MCP reads succeeded. Branch commit `63a2bc3b4f04c77921be8cc8925e8bd72a2f4507`. Only MCP/OAuth API, required src dependencies, package files, minimal static index and restricted rewrites are included. **Never repoint the public alias to a general web deployment.** `HIBIKI_MCP_ORIGIN` and `HIBIKI_WEB_ORIGIN` are Preview-only nonsecret variables. The old deployment is superseded by the isolated Preview below; its alias no longer points to the old deployment.

Private standalone ZIP plugin [Hibiki](https://chatgpt.com/plugins/plugins_6b17c2e56398819194be30d679c7f472) created (v0.1.0, plugin ID `plugins_6b17c2e56398819194be30d679c7f472`), but owner reports Desktop-only. This is not the desired web ChatGPT MCP connection. Do not create more ZIP plugins as a workaround. Manifest and isolated routing versioned on PR #3, branch commit `255ba0cdaa4ecf48b6f6af3ce1f71935cb3ff3c8`. OAuth configuration and manifest read-back verified; The separate correctly registered web connector is now connected: all 8 tool schemas available and live reads succeeded.

## Live ChatGPT → MCP → ready audio (2026-12-08)

Owner approved one Azure Speech Preview render, up to 30 utterances / 3000 spoken characters. ChatGPT authored an original lesson and called actual MCP create_episode, get_episode (exact stored script structurally verified), then render_episode once. 29 utterances, 2724 text characters, 88.3s explicit pauses, separate spoken Russian translations and active recall. Azure completed: 343.815s, ready revision 1 / active revision 1. Actual MCP get/list confirms both original and new lesson are ready; protected web detail API HTTP 200 with audio URL. Owner listening and speech quality have not yet been verified for the new lesson. [Protected library](https://hibiki-a276fga8c-fgolos.vercel.app/).

PR #3 branch commit `594a5ea54d89fb25ab6f3079eec970b0c434deb2`: exact Preview-only episode/revision grant via `HIBIKI_RENDER_EPISODE_ID` and `HIBIKI_RENDER_REVISION`; atomic queued-only claim; ready/running/failed calls never synthesize again; no fallback/retry. 30/3000 bound and 225s speech deadline; original pilot adapter defaults retained. 20 tests pass. Isolated ingress now maps to `dpl_G4uVsDtXTnStwPtEsyZqtsoBS2AB` (`hibiki-rjn625nce-fgolos.vercel.app`), verified candidate 401 MCP, 200 discovery, 404 library and render-demo; authenticated real MCP calls worked through alias. The grant is consumed; no additional speech rendering authorized. No protected web or Production changes.

## Editorial and voice audition (2026-12-08)

Owner feedback on the second lesson: disjointed explanation, insufficient contrast, repetitive transcript translations, Cyrillic Japanese, Russian stress error and mechanical narration; library should display generation date/time and duration. [Teaching protocol](teaching-protocol.md) is now canonical and linked from AGENTS.md: author a coherent lesson in ChatGPT, with natural contextual examples, explicit listening/retrieval design, Japanese native-language utterances and deliberate translation and pause placement. No server authoring or rigid pedagogy engine.

PR #3 commit `266fef1ac7c9e1b736ca10756cf52f253ad182f1`: list/detail show last playable audio generation datetime (browser local timezone) and duration, merge only adjacent redundant transcript translation/explanation presentation, use the active script when a new draft or failed revision exists. 26 offline tests pass. New protected [web Preview](https://hibiki-29wbahlhv-fgolos.vercel.app/) `dpl_3QwYj8VcHZ9zCpa1vzsFqMavxpGg` READY, authenticated root, JS module and library 200; MCP and demo routes 404. Full browser/mobile acceptance not yet verified. The new isolated MCP Preview `dpl_9GLHxqaANUqyhKCNvAG3FfFXgA4z` is READY and now serves the existing OAuth alias; pre-alias checks 401 MCP, 200 discovery, 404 library/demo. Live authenticated reads and four render requests succeeded in reaching the service; original two lessons remain ready unchanged. Production unchanged.

Owner authorized exactly four single-utterance Russian voice samples, max 45s each, and configured Sensitive OpenAI key Preview-only. One-shot exact episode/revision grants (four IDs, <=400 chars each, no retry), native Azure Russian voices and OpenAI gpt-4o-mini-tts with tutor style instructions. Samples A and C ready (27.450s, 27.525s); B and D failed provider HTTP 403. No retry, no extra speech requests. Actual library verifies both successful and both failed samples. Category “Тест голосов”. OpenAI cause not established; check project key endpoint write permissions, model availability and regional restrictions if relevant. Never request the key in chat.

**Next action:** owner can listen to A and C, and check OpenAI API project permissions. Obtain separate approval for any additional sample renders (failed grants are consumed), and choose narrator voice before revising the existing second lesson. Preserve original audio until new revision ready. Full episode render requires a new explicit bounded approval. Manual editing, safe repeatable generation approval, iPhone listening remain open.

## OpenAI troubleshooting (2026-12-08)

Owner reports the two playable Azure narration samples were too dry/serious, with only a slight improvement from the second listened voice. Aim for engaged, natural, warm individual-tutor delivery rather than an announcer. Owner confirmed API key Permissions = All and a $15 monthly hard limit. Vercel metadata confirms Sensitive, Preview only. Earlier runtime logs contained no error details. A read-only model lookup from an isolated protected Preview using the existing key returned HTTP 404 (model_unavailable) for gpt-4o-mini-tts and 200 for gpt-realtime-2.1-mini. The old TTS models are officially deprecated, scheduled shutdown 2027-01-06 (https://developers.openai.com/api/docs/deprecations). No audio generation or paid inference was requested in this diagnostic. The 403 speech response body was not captured; model unavailability is verified, exact provider reason for the old 403 is not known.

PR #3 branch commit `1e918df658f31536da2df969b34757d16df7806d` replaces the obsolete OpenAI Speech endpoint with the supported Realtime WebSocket model, one response, token/time/PCM length limits, no retry, fixed approved voice, unchanged original text and final transcript sanity check before publishing. 30 offline tests pass; isolated protected MCP candidate dpl_6zMffBHE4XsZQhFkhfDGBb6MgHeJ (hibiki-rifeoiu89-fgolos.vercel.app) READY, anonymous MCP 401, OAuth discovery 200, library/demo/diagnostic 404 via authenticated Vercel fetch. Existing alias not changed yet. Live Realtime synthesis remains unverified. Do not unlock additional audio renders until owner approves two new samples. Failed original B/D revision 1 remains preserved. Next: use unchanged sample scripts as revision 2 of B/D, grant only those revisions, deploy isolated protected MCP candidate, verify 401/200/404 boundaries and reassign existing MCP alias only after checks; render those two once, verify ready/audio, ask owner to compare. No Production or catalog change from diagnostic. Diagnostic Preview `dpl_HGV27frmEvFeCS9s69mcaod2nR5y` is protected/unaliased, has only fixed read-only model access checks returning safe classification (no raw errors or credentials); deployment deletion is not exposed by connector.

## Live OpenAI Realtime audition (2026-12-08)

Owner supplied project Limits screenshot: **allowed models are only gpt-realtime-2.1 and gpt-realtime-2.1-mini**; this explains prior model access failure (key All does not override project allowlist). Owner approved exactly two new OpenAI attempts, each ≤45 seconds. No key, model allowlist, budget, or Production changes.

Both failed original sample scripts were saved as revision 2 unchanged; Preview-only grants restricted to B/Marin and D/Cedar revision 2. New isolated MCP deployment `dpl_DD9pp81X1RcKht79abr17Qec3c7M` (`hibiki-r81cj811g-fgolos.vercel.app`) from commit `1e918df658f31536da2df969b34757d16df7806d` READY, route checks MCP 401 unauthenticated, OAuth discovery 200, library/demo/diagnostic 404. Existing OAuth alias reassigned and authenticated MCP read verified. Exactly two render calls, no retries. B (Marin) ready 25.250s, active revision 2, protected detail HTTP 200 and signed audio URL present. D (Cedar) failed realtime_transcript_mismatch: generated response transcript differed from original normalized text; audio not published, no active revision. The exact mismatch was not retained; cannot infer if word or transcription variation. Both original lessons and both Azure audition clips remain ready unchanged. **OpenAI Realtime generation and storage work end-to-end for B; owner listening acceptance still pending.** Both grants consumed. Next: ask owner to compare B against A/C; determine whether a separately approved Cedar retry is worthwhile, and only then revise lesson with selected narrator. No automatic retry or full lesson render without separate bounded authorization.

## Next step

Follow the latest live OpenAI Realtime audition checkpoint above. Then implement smallest safe repeatable approval workflow and verify revision replacement and manual library management. OAuth uses static client `hibiki-chatgpt`, fixed ChatGPT callback, PKCE S256, `library.read library.write`, no client secret; access tokens expire after seven days. Preserve protected Preview/Production isolation; no expansion of access or paid usage without owner approval. Use [#1](https://github.com/fgolos/hibiki/issues/1) for acceptance criteria.

## Local development (Windows / macOS / Linux, VS Code)

Install Git and Node.js 24.x; authenticate GitHub using your normal credential manager (do not put private lessons or credentials in Git). In the VS Code terminal:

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
