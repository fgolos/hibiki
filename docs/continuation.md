# Hibiki — project handoff

**Last updated: 2026-12-09.** Read this, README, AGENTS and Issues before continuing. This is a short source of current state; [voice research](voice-research.md) preserves the detailed historical experiment record.

## Current direction

Personal Japanese audio classroom for Fyodor. ChatGPT authors the lessons; Hibiki renders the approved script faithfully and provides a private library. No internal LLM, voice laboratory, multilingual mixed-voice request, automatic rewriting, or extra service.

- Selected Russian narration: `ru-RU-SvetlanaNeural`, original standard voice. Owner explicitly deferred Masha MAI due to repeated excessive provider silence on 2026-12-08.
- Selected Japanese voices: [Nanami Neural](https://hibiki-29wbahlhv-fgolos.vercel.app/#23937954-a96d-4b27-9572-349b365c9504) and [Keita Neural](https://hibiki-29wbahlhv-fgolos.vercel.app/#a4ae65bb-af95-47fb-803c-749da5c6e7e9), both owner-approved. Default speaker Nanami; `speaker-b` Keita. Use authored pace, normally 0.88 for the evaluated Japanese dialogue; Svetlana uses natural default pace.
- Write complete monolingual utterances; Japanese in Japanese, not Cyrillic. Separate examples from Russian explanations, rather than splitting a single sentence around a Japanese word. Pauses and spoken translations explicitly belong to the script. [Teaching protocol](teaching-protocol.md).

## Verified live state

- Dedicated Neon development branch/private object storage, protected Vercel Preview. Production is a protected empty placeholder without working data/credentials. Old app untouched. [Infrastructure](bootstrap.md).
- Protected [web library](https://hibiki-29wbahlhv-fgolos.vercel.app/); current separate MCP alias `hibiki-mcp-fgolos.vercel.app` maps to consolidated Preview `dpl_RDYWWW5PXCS2MhuTRHbpwXp8zc4p` after owner-authorized switch. Previous #3 deployment `dpl_67r9HWpv1P7b7jEsCGw9YdvGWYr1` is retained for rollback. Actual authenticated ChatGPT list/get/create succeeded on the consolidated MCP; existing token worked. Anonymous MCP 401, OAuth discovery 200, web/demo routes 404 verified on candidate before switch. New OAuth consent not repeated. Never reassign public alias to a general web deployment. Keep separate curated artifacts, see [bootstrap](bootstrap.md).
- First pilot [～んです — объясняем причину](https://hibiki-29wbahlhv-fgolos.vercel.app/#350f22e6-64f0-4879-9741-6c7d93c2ac28) 66.55s, ready and listened; deliberately short. Second [～んです — от понимания к разговору](https://hibiki-29wbahlhv-fgolos.vercel.app/#4aa97909-5c7a-4442-8d20-13f5af20a00d): active revision 1, 343.815s; latest revision 2 failed with HTTP 429 in the earlier 65-utterance experiment. Confirmed via live MCP list during review. Preserve revision 1. The later complete monolingual draft was approved for text only; it differs from the earlier 50-utterance local draft and revision 2. Recover/reconcile the exact approved text before any new revision or synthesis. Do not treat it as already saved or audio-approved.
- Audio research: an entire mixed-voice request yielded 517.340s with ~228s of long near-silence; several short mixed-language transitions sounded broken. These findings are in [voice research](voice-research.md); no more voice auditions are needed now.

## Consolidated MVP branch (draft PR, protected MCP candidate deployed)

Owner approved a single clean PR instead of draft PRs [#3](https://github.com/fgolos/hibiki/pull/3), [#4](https://github.com/fgolos/hibiki/pull/4), [#5](https://github.com/fgolos/hibiki/pull/5). Branch `feat/consolidated-mvp` starts from current main and carries the working MCP OAuth/catalog/revisions/UI from #3. Carries selected voice/style and teaching decisions, not #4's single-request experimental renderer or obsolete desktop plugin packaging. Historical research is archived; no source worktrees/branches or audio deleted.

- One voice per Azure request. Compatible adjacent utterances are grouped if no pause, speaker, locale or rate boundary and within 600 characters. No automatic translation, text rewrite, or speech of display metadata. Explicit pauses are exact local PCM silence, including between same-language utterances and at the end.
- One exact Preview-only grant: `HIBIKI_RENDER_EPISODE_ID`, `HIBIKI_RENDER_REVISION`, and `HIBIKI_RENDER_PROFILE=azure-svetlana-listen-v3`. Old sample grants and old profile-less grants cannot activate this renderer. Issue a fresh grant only after the owner approves the exact script and bounded run. Maximum 65 utterances, 3000 spoken UTF-16 code units including joins, 45 requests, 15 minutes of output, 225s processing deadline. These are trial safety bounds, not suggested pedagogical length or verified money ceilings.
- Sequential requests spaced at least 3.5s apart, no retries or fallback. F0 owner-reported; [Azure quota](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-services-quotas-and-limits) is 20 standard/custom TTS transactions per 60s. This paces a single render, not all activity on the resource; run only one approved job and no concurrent Studio TTS. HTTP 429 can still occur. No new queues, persistent fragment storage, or migrations.
- Verify each provider clip is valid 24kHz mono 16-bit PCM and not implausibly short or excessively silent before adding pauses/assembly. These conservative heuristics detect some obvious faults, not text fidelity or pronunciation; listening remains essential. Failed render must not upload or activate incomplete audio. Atomic queued-only claim, immutable versions, no paid retry on same failed revision. If interrupted/stuck running, investigate before a separately approved new revision.
- Local regression: fresh online `npm ci --ignore-scripts` succeeds; all 36 tests pass with Zod 4.6.7 (direct and SDK deduplicated). `npm audit --omit=dev --audit-level=high` reports 0 vulnerabilities. The authenticated request body/collection-size limits remain as defense in depth. Live excerpt trial attempted and safely failed (below).
- Removed obsolete Fish Audio/Realtime paths, demo endpoint and unused AI dependencies. Read-only local mock UI still available. Protected MCP candidate [deployment](https://hibiki-4lzggcf64-fgolos.vercel.app/) `dpl_RDYWWW5PXCS2MhuTRHbpwXp8zc4p`, code commit `a8902b20e1b059dbe3c89bb3dde4ae8908499dc9`, READY, target null, no alias. Anonymous request gets Vercel 302; authenticated Preview access without MCP bearer gets 401 on /mcp, 200 for both OAuth discovery endpoints (canonical issuer remains existing public alias), 404 for /api/library and /api/render-demo. Owner subsequently authorized switch and exactly one 7-request maximum excerpt render. Candidate now holds the existing alias; no Production or web change.

## Live excerpt trial (2026-12-08)

- Owner explicitly approved the exact staged script and MCP switch. Created [～んです — факт или объяснение?](https://hibiki-29wbahlhv-fgolos.vercel.app/#d4d8e68d-2a54-4953-ac9e-e809907065fc), ID `d4d8e68d-2a54-4953-ac9e-e809907065fc`, revision 1, and verified exact script equality on readback. Render-only Preview `dpl_HW2qFC5GJG8QLvafTyJBRXUWpA5g` authorized only that ID/revision/profile. One MCP render invocation returned `failed / audio_excess_silence`. No automatic retry, no audio published, no active revision. Provider clip failed the pre-assembly quality gate (4s continuous near-silence or >65% quiet windows); the exact offending fragment and measurements were not captured and runtime logs showed no entries. Actual number of Azure requests is unknown (at most 7). Do not assume the cause or waive the guard.
- Alias restored to normal consolidated candidate `dpl_RDYWWW5PXCS2MhuTRHbpwXp8zc4p`; project grant profile set to `disabled`, Preview only. The render deployment retains the immutable old grant but failed revision cannot be claimed again. Verified excerpt status failed and original full lesson still has playable revision 1, 343.815s. No Production changes.
- Staged safe numeric diagnostics for future clip failures (fragment ordinal stored with error code, returned duration/longest quiet span and its onset/quiet percent). No text/SSML/credentials logged, no threshold relaxation. 40 local tests pass; diagnostics not deployed. No further synthesis authorized.

## Silence investigation ([#7](https://github.com/fgolos/hibiki/issues/7), offline, 2026-12-08)

- The inspected pause assembly path cannot introduce the measured pre-assembly silence: the gate measures raw provider bytes before pauses are appended; parse errors surface as `audio_invalid`, not silence; `combineWav` only appends exact zero PCM for authored pauses; the current renderer sends no `<break>`. Offline tests reproduce the gate on real-shaped padding/sentence gaps (pass) and the exact 4s boundary; the same 20ms/1% measure matched what the owner heard in earlier tests.
- Historical evidence points to the provider: long near-silence (often followed by unintelligible speech) appeared only inside Masha MAI-Voice-2.1 clips, with and without breaks, in single and separate requests, (the same Masha text produced a ~14.9s gap once, but a ~7.5s gap in a different SSML configuration with the break moved to Nanami; this does not establish nondeterminism under identical inputs). Every localized onset followed a sentence that waits for something absent from that request: unfinished «…появляется конструкция» (4.30s, 4.60s), «Теперь попробуй сам.» (3.52s), and approximately u004 «Представь: … делишься планом:» (~14.5s, estimated). Plausible but unproven trigger; three of four excerpt Masha fragments contain such cues.
- The gate cannot detect unintelligible extra speech without a ≥4s gap; listening remains essential. One bounded diagnostic is proposed in #7, awaiting owner approval.
- Onset diagnostic patch from `fix/7-azure-silence-investigation` independently reviewed against the draft PR #6 base; all 40 local tests passed again. Integrated into draft PR #6; no main merge, deployment or new synthesis.

## Full lesson trial (2026-12-08)

- Owner chose a realistic longer lesson instead of repeating the short excerpt, approved saved revision 1 of [～んです — от понимания к естественному употреблению](https://hibiki-29wbahlhv-fgolos.vercel.app/#e8ee2672-d282-4eab-9288-77b578fd31ef) and one attempt, max 30 requests. 31 utterances, 2783 spoken UTF-16 units including joins, 30 planned fragments, 46.4s authored pauses; exact saved script verified on readback.
- Isolated MCP Preview `dpl_6PYU2SvwQSKqyh7ieoQZqyxvhN2Y` built from reviewed `fa76756`, verified READY, MCP 401 without bearer, OAuth discovery 200, /api/library and /api/render-demo 404. One exact grant, one render call. Returned `audio_excess_silence`, fragment 12 (u15, Masha, «Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.»), 20476ms clip, longest quiet span 5340ms starting at 1240ms, 52% quiet. No authored pause on this fragment. This onset is early in the clip; the cue-at-end hypothesis does not explain it by itself. No retry; no audio published. Alias restored to `dpl_RDYWWW5PXCS2MhuTRHbpwXp8zc4p`, Preview grant profile disabled. Production untouched.
- Recommend a practical alternative stable Russian narrator rather than weakening the gate or repeatedly rerendering Masha; owner decision required. No further synthesis authorized.

## Return to standard Russian voice (2026-12-08)

- Owner selected original Svetlana Neural instead of Masha MAI; no additional voice experiments. Changed only Russian voice and SSML (no expressive tag), introduced fresh exact-grant profile `azure-svetlana-standard-v2`; previous MAI and old Svetlana grants rejected. Japanese voices, pacing, pause assembly, quality checks and revision safety unchanged. All 40 offline tests passed. No synthesis authorized for the new revision yet.

## Svetlana full lesson trial (2026-12-08)

- Owner approved one attempt with unchanged full lesson, max 30 requests. Saved revision 2 and verified exact script equality. Isolated MCP Preview `dpl_7DFoarnxGLne1tXwLHZhhKT5srWC` from `c230f9c`, READY, 401/200/404/404 route checks passed; one run returned failed `audio_excess_silence` on fragment 13 (u16, Nanami at 0.88, `行きます。行く。行くんです。`). Duration 5299ms, longest quiet span 1120ms at 860ms, 68% quiet. Previous Masha-failing fragment 12 passed with Svetlana. No continuous >=4s pause; aggregate >65% threshold triggered. Possible false positive for short separated Japanese forms, not verified by listening; raw clip not retained. No retry or publication. Normal MCP alias restored to `dpl_RDYWWW5PXCS2MhuTRHbpwXp8zc4p`, grant profile disabled, Production untouched. Next: review aggregate quiet gate specifically for short form drills (or author separate utterances), retain long-pause check and active speech floor, no repeat paid render before owner approval.

## Listening-first quality policy (2026-12-08)

- Owner approved warning-only handling of suspicious silence and one unchanged full lesson attempt, max 30 requests. Keep hard errors for invalid format, implausibly short active speech and >=95% near-silence; retain duration, onset and percentage as numeric warnings returned on successful render. No automatic trimming, retries or voice changes. Fresh profile `azure-svetlana-listen-v3`. All 40 offline tests passed.

## Listening-first successful render (2026-12-08)

- Owner approved one unchanged full lesson attempt, max 30 requests. Saved revision 3 and verified exact script equality. Isolated MCP Preview `dpl_HHPjd5Cniv8zwAVXnivT7gZhRWd8` from `b4d7ce6`, READY, 401/200/404/404 checks passed. One render invocation returned ready, 305099ms, active revision 3 verified by MCP readback. Only warning: fragment 13 Nanami (5299ms total, 1120ms longest quiet span at 860ms, 68% quiet). No retry, trimming or voice changes. Owner listening acceptance pending. Normal alias restored and grant disabled; Production untouched. Stable episode link: https://hibiki-29wbahlhv-fgolos.vercel.app/#e8ee2672-d282-4eab-9288-77b578fd31ef .

## Owner feedback and merge preparation (2026-12-09)

- Owner listened to ready revision 3: audio broadly acceptable (one Russian stress error), but theoretical narration felt fragmented and robotic. No further voice experiments. Prioritize personalized practice over lectures: Active Recall first, then evaluate Dialogue Immersion, Shadowing and Mini Stories on ～んです.
- Fresh local npm ci --ignore-scripts, 40/40 tests, npm audit --omit=dev --audit-level=high: zero vulnerabilities. Vercel Git deployment context confirms Hibiki is not Git-linked; merge does not itself deploy to Production.
- Next: consolidate PR #6 into main after owner approval, then prepare one Active Recall script (14 situations, natural Japanese, 8–10s response pauses, 5–7 min target). Validate and obtain exact bounded render authorization; no new paid calls, automatic retries or architecture changes. Current public MCP alias still uses the older disabled candidate, so a separate approved Preview runtime update is needed before rendering. Keep MVP #1 open; iPhone acceptance remains outstanding.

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
