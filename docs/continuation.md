# Hibiki — project handoff

**Last updated: 2026-12-08.** Read this, README, AGENTS and Issues before continuing. This is a short source of current state; [voice research](voice-research.md) preserves the detailed historical experiment record.

## Current direction

Personal Japanese audio classroom for Fyodor. ChatGPT authors the lessons; Hibiki renders the approved script faithfully and provides a private library. No internal LLM, voice laboratory, multilingual mixed-voice request, automatic rewriting, or extra service.

- Selected Russian narration: Masha MAI-Voice 2.1 with style `encouraging` (owner called [sample J](https://hibiki-29wbahlhv-fgolos.vercel.app/#ecc39bc4-44d8-4546-8c7b-e8701bb55c51) ideal).
- Selected Japanese voices: [Nanami Neural](https://hibiki-29wbahlhv-fgolos.vercel.app/#23937954-a96d-4b27-9572-349b365c9504) and [Keita Neural](https://hibiki-29wbahlhv-fgolos.vercel.app/#a4ae65bb-af95-47fb-803c-749da5c6e7e9), both owner-approved. Default speaker Nanami; `speaker-b` Keita. Use authored pace, normally 0.88 for the evaluated Japanese dialogue; Masha uses natural default pace.
- Write complete monolingual utterances; Japanese in Japanese, not Cyrillic. Separate examples from Russian explanations, rather than splitting a single sentence around a Japanese word. Pauses and spoken translations explicitly belong to the script. [Teaching protocol](teaching-protocol.md).

## Verified live state (unchanged by consolidation)

- Dedicated Neon development branch/private object storage, protected Vercel Preview. Production is a protected empty placeholder without working data/credentials. Old app untouched. [Infrastructure](bootstrap.md).
- Protected [web library](https://hibiki-29wbahlhv-fgolos.vercel.app/); current separate MCP alias `hibiki-mcp-fgolos.vercel.app` maps to isolated Preview `dpl_67r9HWpv1P7b7jEsCGw9YdvGWYr1` from the original #3 branch. Actual OAuth consent and ChatGPT read/write/render were verified on that earlier code; anonymous MCP 401, OAuth discovery 200, web/demo routes on the public MCP alias 404. Never reassign public alias to a general web deployment. Keep separate curated artifacts, see [bootstrap](bootstrap.md).
- First pilot [～んです — объясняем причину](https://hibiki-29wbahlhv-fgolos.vercel.app/#350f22e6-64f0-4879-9741-6c7d93c2ac28) 66.55s, ready and listened; deliberately short. Second [～んです — от понимания к разговору](https://hibiki-29wbahlhv-fgolos.vercel.app/#4aa97909-5c7a-4442-8d20-13f5af20a00d): active revision 1, 343.815s; latest revision 2 failed with HTTP 429 in the earlier 65-utterance experiment. Confirmed via live MCP list during review. Preserve revision 1. The later complete monolingual draft was approved for text only; it differs from the earlier 50-utterance local draft and revision 2. Recover/reconcile the exact approved text before any new revision or synthesis. Do not treat it as already saved or audio-approved.
- Audio research: an entire mixed-voice request yielded 517.340s with ~228s of long near-silence; several short mixed-language transitions sounded broken. These findings are in [voice research](voice-research.md); no more voice auditions are needed now.

## Consolidated MVP branch (review, not deployed)

Owner approved a single clean PR instead of draft PRs [#3](https://github.com/fgolos/hibiki/pull/3), [#4](https://github.com/fgolos/hibiki/pull/4), [#5](https://github.com/fgolos/hibiki/pull/5). Branch `feat/consolidated-mvp` starts from current main and carries the working MCP OAuth/catalog/revisions/UI from #3. Carries selected voice/style and teaching decisions, not #4's single-request experimental renderer or obsolete desktop plugin packaging. Historical research is archived; no source worktrees/branches or audio deleted.

- One voice per Azure request. Compatible adjacent utterances are grouped if no pause, speaker, locale or rate boundary and within 600 characters. No automatic translation, text rewrite, or speech of display metadata. Explicit pauses are exact local PCM silence, including between same-language utterances and at the end.
- One exact Preview-only grant: `HIBIKI_RENDER_EPISODE_ID`, `HIBIKI_RENDER_REVISION`, and `HIBIKI_RENDER_PROFILE=azure-masha-mai-encouraging`. Old sample grants and old profile-less grants cannot activate this renderer. Issue a fresh grant only after the owner approves the exact script and bounded run. Maximum 65 utterances, 3000 spoken UTF-16 code units including joins, 45 requests, 15 minutes of output, 225s processing deadline. These are trial safety bounds, not suggested pedagogical length or verified money ceilings.
- Sequential requests spaced at least 3.5s apart, no retries or fallback. F0 owner-reported; [Azure quota](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-services-quotas-and-limits) is 20 standard/custom TTS transactions per 60s. This paces a single render, not all activity on the resource; run only one approved job and no concurrent Studio TTS. HTTP 429 can still occur. No new queues, persistent fragment storage, or migrations.
- Verify each provider clip is valid 24kHz mono 16-bit PCM and not implausibly short or excessively silent before adding pauses/assembly. These conservative heuristics detect some obvious faults, not text fidelity or pronunciation; listening remains essential. Failed render must not upload or activate incomplete audio. Atomic queued-only claim, immutable versions, no paid retry on same failed revision. If interrupted/stuck running, investigate before a separately approved new revision.
- Local regression: 36 tests pass on installed dependencies whose versions match the proposed lockfile. Full fresh `npm ci --offline` could not run because cached tarballs are missing. Zod 3.25.76 remains affected by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). Added authenticated request body/collection-size limits before SDK validation; this is defense in depth, not a patch. Upgrade to a compatible patched Zod and verify clean install/audit/MCP tests before deployment. No live calls for this PR.
- Removed obsolete Fish Audio/Realtime paths, demo endpoint and unused AI dependencies. Read-only local mock UI still available. No deployment, data, credentials, aliases or Production changed.

## Next action

1. Review the single consolidated draft PR; resolve Zod dependency and clean-install/CI checks. No production promotion.
2. Prepare and verify a protected Preview candidate only when approved; maintain public MCP alias and existing working previews unchanged until negative auth/isolation checks pass.
3. Recover approved lesson text and prepare a short actual teaching excerpt (Masha/Nanami/Keita, complete utterances and explicit pause). Inspect render plan and obtain separate bounded owner authorization before one live Azure test. Listen for natural delivery and accuracy; no more voice-shopping.
4. If accepted, generate next revision of ～んです with old audio preserved until ready; verify actual ChatGPT workflow and iPhone playback. Then implement manual library management and UX improvements. Keep [MVP issue #1](https://github.com/fgolos/hibiki/issues/1) open until acceptance.

## Local development and chat continuity

```sh
git clone https://github.com/fgolos/hibiki.git
cd hibiki
git switch feat/consolidated-mvp
npm ci
npm test
npm run dev
```

Open http://127.0.0.1:3000. Local mock is read-only, six seconds of intentional silence, no cloud or billable calls. Use the current PR branch until merged, then main. Do not use production credentials; project-scoped Neon MCP is not branch restricted: verify the development branch and explicitly pass its ID and database hibiki; don't rely on client tool allowlists or default branch.

For UX feedback use [Issue #2](https://github.com/fgolos/hibiki/issues/2). In a new chat: «Продолжим Hibiki: https://github.com/fgolos/hibiki. Прочитай AGENTS.md, README, docs/continuation.md и открытые Issues. Проверь текущую ветку, PR и Preview. Продолжай со следующего проверенного шага». Update checkpoint after each meaningful implementation milestone.
