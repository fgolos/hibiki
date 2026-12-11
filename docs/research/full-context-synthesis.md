# Full-context Azure Speech synthesis: architectural research

Research and standalone experiments, 2026-12-11. The owner separately ran the documented local experiments; analysis used their existing artifacts only. No additional synthesis, deployment or database mutation was performed. This document authorizes no further synthesis.

## Recommendation

**Owner decision: use the successful C architecture as the primary direction for #18 and #21.** Keep Svetlana for Russian and Nanami/Keita for Japanese. Put each complete monolingual utterance in the appropriate voice element; group multiple voice elements in bounded multi-voice JavaScript Speech SDK requests to retain context and reduce calls. Use validated bookmarks for required timeline and assembly boundaries, then insert authored cues and adaptive silence locally after synthesis. Preserve provider PCM unchanged.

Provider bookmark times are alignment estimates; sample-counted positions for cues, inserted pauses and the final assembled timeline are exact arithmetic, not proof of phonetic speech onset. Validate required marker IDs for completeness, uniqueness, order and in-range offsets. On invalid or missing timing, fail the revision without retries, fallback, or invented timestamps; keep the previous playable revision active until matching audio and timeline are atomically activated.

MAI/Flash remains an experiment only: do not send it bookmarks or add MAI renderer/profile branching to this implementation. Forced alignment is deferred. #7 stays open for the MAI quality question but is non-blocking for #18/#19/#21. The existing renderer remains unchanged until implementation is separately approved.

## Current Hibiki pipeline

- [`azure-tts.mjs`](../../src/azure-tts.mjs) validates complete Russian/Japanese speech, uses `reading ?? text`, and never speaks `translation`. Svetlana is Russian at default rate; Nanami is default Japanese, Keita is `speaker-b`; Japanese rate becomes an SSML `<prosody>` percentage. XML is escaped. The deployed long-render plan uses `azure-svetlana-listen-v3`; the historical Masha profile is not the selected long-render profile.
- `planFragments` joins **adjacent** utterances with the same voice, locale, style and rate, only when the previous utterance has no pause and the joined text is at most 600 UTF-16 units. It inserts one space. Language, speaker, rate and an authored pause force a boundary. Grouping retains utterance IDs but loses their actual internal audio boundaries. A fragment's last utterance may have a pause/cue.
- `fragmentSSML` sends one voice per REST request, without `<p>`, `<s>`, bookmarks or pedagogical `<break>` tags. `renderAzureFragment` requests 24 kHz, 16-bit mono RIFF PCM, with a maximum 20-second request timeout. The pre-assembly gate rejects malformed/wrong-format, over-120-second, practically empty or implausibly short clips; 4-second quiet spans and >65% quiet are **warnings**, not proof of a fault or intelligibility.
- [`wav.mjs`](../../src/wav.mjs) appends untouched provider PCM, then an optional 56 ms, 932 Hz tapered cue, then exactly the authored zero-valued PCM pause. It does not remove Azure's natural leading/trailing silence. Thus the audible gap can exceed the explicit pause. A 30-second authored pause is allowed; Azure's single `<break>` is capped at 20 seconds, so replacing local silence with one break is not equivalent.
- [`long-render-plan.mjs`](../../src/long-render-plan.mjs) permits 200 utterances/requests, 30,000 spoken UTF-16 units and 45 minutes of final audio, batching 30 fragments. It fingerprints the script and plan, reports 3.5-second minimum start spacing, one concurrent request and zero provider retries. [`long-render-worker.mjs`](../../src/long-render-worker.mjs) updates progress after each clip, writes each assembled batch to private storage, then joins, uploads and activates the revision. The prior playable revision stays active until successful activation. Uncertain provider outcomes retain the render lock for investigation.
- [`long-render.mjs`](../../workflows/long-render.mjs) calls sequential Workflow steps; both batch and finalize specify `maxRetries=0`. A batch can still fail after some calls have been consumed. Completed batches are stored, but **automatic provider retry or resumption is not authorized**; an ambiguous outcome is not safe to repeat.

## What Azure documents

Microsoft supports multiple `<voice>` elements, including different languages, within one `<speak>`; `<lang>` selects a language where the chosen voice supports it. A voice per monolingual utterance preserves the current editorial contract; multilingual voice capability does not make an arbitrary Russian voice reliable in Japanese. SSML `<p>` and `<s>` express paragraph/sentence structure, otherwise Azure infers it. They may change prosody and must be compared, not assumed superior. See [voice and language](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-voice) and [structure, breaks, silence and bookmarks](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-structure).

`<break time>` accepts 0–20,000 ms and larger values are capped. Natural silence can surround it. `mstts:silence` has location-specific and `-exact` controls, but changing those can change natural padding; WordBoundary takes precedence over certain punctuation-silence settings. Neither is equivalent to Hibiki's locally appended, sample-counted silence plus cue. Azure supports pronunciation controls such as [`phoneme` and `sub`](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-pronunciation); Hibiki currently substitutes the author's complete Japanese `reading` as spoken text instead. Do not introduce phonetic conversions or lose the approved reading in a new builder.

An unspoken `<bookmark mark="..."/>` identifies a point in the text/tag sequence; the SDK's `BookmarkReached` reports its output-audio offset. `WordBoundary` reports audio offsets, duration, input text position and type; sentence boundary notifications are requested with `SpeechServiceResponse_RequestSentenceBoundary` and arrive through the WordBoundary event, not a separate assumed JS `SentenceBoundary` callback. These are service alignment metadata, **not a documented guarantee of sample-exact acoustic onset/end**. Events can arrive faster than playback. See [synthesis events](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-speech-synthesis#subscribe-to-synthesizer-events), [JS synthesizer](https://learn.microsoft.com/en-us/javascript/api/microsoft-cognitiveservices-speech-sdk/speechsynthesizer?view=azure-node-latest), [bookmark event](https://learn.microsoft.com/en-us/javascript/api/microsoft-cognitiveservices-speech-sdk/speechsynthesisbookmarkeventargs?view=azure-node-latest), and [word-boundary event](https://learn.microsoft.com/en-us/javascript/api/microsoft-cognitiveservices-speech-sdk/speechsynthesiswordboundaryeventargs?view=azure-node-latest). Japanese segmentation, offsets around voice transitions/readings, and bookmark completeness/accuracy for these particular voices are unverified.

### REST versus JavaScript SDK

| | Current REST | Speech SDK for JavaScript |
|---|---|---|
| Output | SSML POST returns WAV bytes; simple existing integration and per-fragment validation. | `speakSsmlAsync`, in-memory output and synthesis events including bookmarks/word boundaries; adds a dependency and a different transport/lifecycle. |
| Alignment | REST reference returns audio, not the SDK event stream; no reliable per-utterance events for a grouped fragment. | Can collect IDs/offsets and completion/cancellation; validate missing, duplicate, reordered, out-of-range and final markers. Events alone do not prove faithful or complete speech. |
| Runtime | Existing fetch/timeout and sequential workflow are tested. | Microsoft supports [Node.js](https://github.com/microsoft/cognitive-services-speech-sdk-js#readme). Vercel [Workflow steps](https://vercel.com/docs/workflows/concepts) have Node/npm access; SDK work belongs inside a step, not replayed orchestration. Compatibility with this exact Nitro build, SDK version, outbound connection, output format and deployed Workflow is **not verified**. No SDK package is currently installed by Hibiki. |
| Failure | Existing hard fail/unknown lock and no retries. | Explicitly disable Workflow retries, close the synthesizer, handle callback errors/cancellation/timeouts and retain the unknown-outcome lock. Confirm SDK reconnect/retry behavior before paid use; do not assume disabling Workflow retries also disables transport behavior. |

Workflow steps may be retried by default; Hibiki explicitly disables that. A step is still bounded by [Vercel Function limits](https://vercel.com/docs/functions/limitations): Hobby maximum 300 seconds, while the current batch plan uses 190 seconds. Don't put entire WAV buffers in workflow event payloads; store authorized private parts and return small metadata. SDK events can support indeterminate activity or completed-marker progress, but cannot truthfully promise percent completion or durable partial recovery if the step dies.

## Options and timing design

| Approach | Benefits | Constraints / unresolved questions |
|---|---|---|
| Current fragmented REST | Known three voices, exact locally inserted cue/pause samples, validation per clip, bounded requests and fragment-level progress. | Many F0 transactions/latency; grouped utterances lack internal timing. A single REST response does not return the SDK bookmark stream. |
| Bounded multi-voice SDK requests (chosen) | Keep complete monolingual voice elements in context across Russian/Japanese transitions; bookmark boundaries can reduce many utterance requests to one or a few requests. Local cues/pauses remain exact sample-counted insertions. | Must enforce Azure request/audio/tag limits, Vercel Workflow wall-time budgets, SDK event validation and fail-closed publication. SDK/Workflow compatibility has not been validated in deployed Preview. Provider bookmark offsets are not acoustic ground truth. |
| Independently synthesized semantic blocks | Simple, measurable block PCM boundaries; fewer calls than current per-utterance REST if grouped. | Loses cross-request context; more request starts than one multi-voice request, and cannot provide internal utterance timing when several turns are grouped without an accepted alignment source. Reserve for hard limits or invalid context groups, planned before approval. |
| Full episode in one request | The fewest request starts and largest shared context. | Use only if the entire episode is below all Azure and Vercel bounds. Long single-request failure window, less progress and truncation risk. Must still wait for returned audio before deriving adaptive pauses. |

For #18, use an explicit contract such as `start <= speechEnd <= cueEnd <= end`, with positions in integer PCM frames at 24 kHz, bound to episode, revision and immutable audio identity. `speechEnd` must be defined: a provider clip/marker boundary includes or excludes natural padding according to the chosen contract, not necessarily the last audible phoneme. `cueEnd - speechEnd` is exactly 1,344 frames if a cue is present, otherwise zero; authored pause adds `24 * pauseAfterMs` frames. Batch offsets must sum actual PCM frames, not rounded milliseconds. Revision/timeline/audio must activate atomically; reject missing/invalid data and keep the old playable revision.

For a multi-voice SDK request, put unique start/end bookmarks around every utterance whose boundary is required. Collect the corresponding audio-relative offsets and convert 100-ns ticks to PCM frames with a specified rounding rule (`round(ticks * 24000 / 10000000)`). Validate exact expected IDs, uniqueness, callback order, monotonic offsets, bounds within completed provider PCM and a final completed result. Retain the original provider PCM byte-for-byte; at approved end markers insert the response cue, then authored/adaptive silence, and adjust later final-timeline positions by the inserted sample counts. The provider location remains an estimate; insertion location and final timeline sample indices are exact arithmetic from that estimate. Acoustic boundary validity still requires separately approved owner listening/acceptance. On any incomplete, duplicate, reordered, invalid or out-of-range event, fail the revision; do not infer a timestamp or silently switch transport/split strategy.

For #21, link each recall cue to an explicit answer ID and fingerprint task complexity, proficiency, calibration and answer measurement. Synthesize the answer once; after the SDK returns complete PCM and its validated answer bookmarks, derive answer duration from that already-synthesized audio span, then calculate the bounded deterministic pause before final assembly. The timing input is based on provider bookmark estimates, not an exact phoneme alignment. The inserted pause's frame count and resulting timeline positions are exact. No duplicate synthesis is needed because assembly happens after request completion. If answer markers are absent or invalid, fail rather than estimate from text or use a silent fallback. Preserve cue order and authored pauses; distinguish policy-generated pauses from fixed author-specified ones in the eventual contract. There is no implemented adaptive policy or calibrated coefficient here.

## Historical silence: facts versus hypotheses

See [voice research](../voice-research.md) and [#7](https://github.com/fgolos/hibiki/issues/7). A single mixed Masha/Nanami/Keita SSML render had ~14.86 seconds of near-silence with a 7-second requested break, heard between Russian sentences. Moving the break produced ~7.52 seconds in a differently configured request. A 65-utterance mixed full request yielded 517.340 seconds with ~228.34 seconds in 19 near-silent spans of at least four seconds. A no-break mixed request also had ~15.58 seconds near-silence. These establish problematic output, not why it happened.

Crucially, a **separate Masha-only response** for an unfinished Russian clause had a 4.88-second quiet span; the companion Nanami-only clip did not. The owner heard unclear speech. Later, a complete monolingual Masha fragment had a 5.34-second quiet span starting 1.24 seconds into its 20.476-second provider clip. In a separate 33-request monolingual lesson, six long-gap warnings were all Masha clips; the owner heard ~16 seconds of unintended provider silence inside one Russian utterance. This locates those specific gaps in provider output, before local pauses, and demonstrates that mixed voices and explicit breaks are **not necessary** for the problem.

The evidence implicates Masha/MAI in those observed runs, but it is not a controlled identical-input comparison proving a voice defect, nor proof that mixed-voice architecture never contributes. The configurations differ and clips/full requests were not all retained. An unfinished cue inviting a continuation is a plausible hypothesis, weakened by the early gap in a complete monolingual fragment. Do not claim identical-input nondeterminism, assert an Azure root cause, auto-trim audio, or attribute every quiet passage to Masha. A Nanami drill had 68% aggregate quiet but only a 1.12-second maximum quiet span; it triggered the old hard threshold and is now warning-only. Svetlana passed the former Masha-failing fragment, not a controlled proof of universal reliability. Owner selected Svetlana, Nanami and Keita; no new voice auditions are proposed.

## Limits, costs and representative episodes

Azure's [real-time quotas](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-services-quotas-and-limits) list F0 **20 standard/custom voice transactions per 60 seconds**, maximum 10 minutes audio per request, maximum 50 distinct `<voice>`/`<audio>` tags, and 64 KB SSML per WebSocket turn. Wording says *distinct* tags; until the provider's interpretation is verified, conservatively count **all** voice/audio elements rather than relying on only three distinct names. The 64 KB figure is for WebSocket, not a documented REST body limit. Audio Content Creation's separate 3,000-character F0 file limit is not a REST/SDK per-request limit. F0 tier is owner-reported; resource allowance, remaining balance and pricing are not independently verified. Microsoft states [REST audio over 10 minutes is truncated](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech#request-body); the real-time SDK has the same documented audio-length maximum, but its exact failure/truncation signal needs verification. A valid HTTP 200/WAV, a shorter-than-limit duration, or a terminal bookmark alone does not prove intelligible, complete speech.

| Existing lesson | Measured baseline | C-direction estimate and implications |
|---|---|---|
| Active Recall — Глава 26, 22 utterances | Existing successful render plan/result: 22 sequential requests, one batch; 1,827 spoken / 4,949 SSML UTF-16 units, 57.910 s authored pauses, 7 cues, 233.790 s assembled audio. A request-start interval of 3.5 s gives a 77 s minimum pacing allowance across the batch (including its end wait), before provider/Workflow overhead. | **Estimated target: 1 SDK request** with 22 monolingual voice elements and 44 start/end bookmarks, if the exact SSML, measured request time, and audio fit all Azure/Vercel bounds. The known assembled output is 233.790 s; conservatively subtracting authored pauses and seven 56 ms cues gives about 175.488 s provider audio. This is below Azure's 600 s audio maximum, but the original script/SSML is not committed here, so size and marker budget must be calculated in `prepare_render`. If a single workflow step does not fit its 190 s processing budget, pre-plan multiple requests at natural boundaries; no automatic split-and-retry. The C pilot measured 4.126 s for 56.928 s raw speech; a purely linear extrapolation would put 175.488 s at ~12.7 s, but that is a one-sample illustration, not a runtime prediction. The measurable benefit is removing up to 73.5 s of inter-start waiting (77 s including end wait versus one call's 3.5 s floor); actual generation speedup is unmeasured. |
| Vocabulary in Context, 156 utterances | Historical plan/run record: 156 sequential requests (90 Russian, 66 Japanese), 6,972 spoken UTF-16 units, 168.3 s authored pauses; revision 2 added 14 cues (0.784 s) and reached 1,035.598 s assembled audio. That implies approximately 866.514 s provider audio by subtraction; no source fixture or exact SSML is committed here. Existing request-start pacing is at least 546 s for 156 calls across the recorded batch plan, before provider and Workflow overhead. | **Estimated target: about 4 requests** using one voice element per utterance and conservatively limiting each request to 50 voice elements (156/50 rounds up to 4). Average output would be ~217 s/provider request if evenly divided, below Azure's 600 s audio ceiling; actual voice transitions, full SSML size, and per-step processing must determine boundaries. Four requests reduce provider transactions by ~97% and the 3.5 s pacing floor to ~14 s including the end wait, a calculated ~532 s less paced waiting. More requests may be required if the exact plan exceeds the 64 KB SSML or conservative voice-element cap, approaches the Vercel step budget, or has uneven output. No automatic retry or fallback split. The single C sample's 13.8× raw-audio/request-time ratio would linearly imply ~62.8 s for 866.514 s provider audio; this is only an extrapolation from one short request and not a reliable latency estimate. Exact generation time is unknown. |

These are planning estimates, **not recreated fixtures or guaranteed outcomes**: the exact 22- and 156-utterance scripts are not stored in the repository. The exact plan must calculate payload bytes, all voice/audio elements, bookmarks, expected output length and batch/request boundaries from the approved immutable script before authorization.

`3.5 s` is a minimum **start** interval, not 3.5 seconds added to each provider latency: sequential start spacing is at least `max(3.5 s, previous request + per-fragment work)`; each current batch also waits after its final start. Shorter and longer real latencies, storage, workflow scheduling and throttling are unknown. Smaller request counts reduce transaction pressure and repeated markup but don't guarantee faster synthesis or cheaper bills. 429 can occur from regional capacity even under quota. PCM is 48,000 bytes/s plus headers: 600 s is ~28.8 MB, 45 min ~129.6 MB, excluding copies; function memory, payload/step duration and private storage need measurement. Vercel Hobby Workflow event/data consumption per real run remains unmeasured.

Azure [billing](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/text-to-speech#billable-characters) counts Unicode code points, text and applicable markup, with kanji counted twice; SSML `<speak>` and `<voice>` tags are excluded. Hibiki's UTF-16 counts, UTF-8 bytes and Azure billable characters are different measures. Failed/unknown requests can still have uncertain service/billing outcomes. Never assume a monetary cap, free balance, or that shorter output implies a completed request. Batch synthesis supports longer audio but is not available on F0 according to the quotas page and would be a different service/architecture, not an authorized workaround.

## Final #18 implementation scope (no renderer changes in this research task)

1. **Plan and bound requests.** Bind the exact script/revision/profile and ordered request payloads to one plan fingerprint. Build SSML with complete Russian utterances in `ru-RU-SvetlanaNeural` and complete Japanese utterances in their selected Nanami/Keita elements; never ask the Russian voice to speak Japanese. Group multiple selected voice elements in each JavaScript Speech SDK request. Conservatively bound each request by <=50 `<voice>`/`<audio>` elements, <=600 seconds planned provider audio, <=64 KiB SSML, and the actual Vercel Workflow step processing budget (currently 190 seconds in Hibiki; Vercel Hobby functions cap at 300 seconds). If any bound is exceeded or uncertain, prepare smaller semantic blocks **before** owner approval; never silently split and submit a second plan.
2. **Bookmark contract.** Add deterministic unique start/end markers for each utterance requiring timeline, cue or answer-duration boundaries. In each SDK step allow one SSML submission, sequentially, with no synthesis resubmission or fallback and no Workflow retry. The pinned SDK may re-establish a connection only if it does not re-send SSML; its offline transport tests observed that behavior. If the outcome is uncertain, fail and do not resynthesize. Retain the completed provider PCM and all events before validation. Require every planned marker exactly once, in expected callback order, with monotonic/in-range offsets and successful synthesis completion. Validate request output length, SSML size, and Azure's request/audio limits. A failed, cancelled, timed-out, truncated, incomplete or invalid result fails the revision and consumes the authorization; report a safe explicit state and do not invent boundaries.
3. **Assembly and timeline.** Preserve every provider PCM sample in its original order. Convert bookmark ticks to frame offsets with one documented rounding rule. At validated insertion markers append the existing 56 ms response cue when authored, then the authored or approved adaptive pause. Record provider bookmark ticks/estimated offsets separately from exact integer sample positions in the assembled audio; subsequent final positions include inserted frames. Store stable utterance IDs, timeline, audio identity and revision together. Keep the existing playable revision active until new audio and its matching timeline are durably stored and atomically activated.
4. **Adaptive timing and failure safety.** Link each recall cue to an explicit spoken answer. After all relevant SDK output is complete, use that answer's already synthesized bookmarked audio span as the duration input; calculate the deterministic bounded pause before assembly. Do not duplicate synthesis. Preserve authored pauses and define policy precedence explicitly. Missing answer markers, audio/timeline mismatch, any request failure, or uncertain storage/activation outcome must not publish partial data, retry, or replace the last playable revision.
5. **Workflow and progress.** Execute SDK calls only in bounded Node.js Workflow steps, keep audio bytes in existing private intermediate storage rather than Workflow event payloads, and keep `maxRetries=0`. Record request start/completion and reliable completed-work progress only; no fabricated percentage based on event arrival. Confirm the exact SDK version/transport works under the deployed Nitro/Vercel Node runtime and is bounded within its timeout before any Preview render. Do not change deployments or database during this research task.
6. **Offline acceptance.** Use synthetic PCM and fake SDK events to test unchanged provider-sample order, multi-voice Russian/Japanese SSML, 22 utterances in one request, limit-driven partition planning, request fingerprint/count, SDK one-submission guard, missing/duplicate/out-of-order/negative/out-of-range markers, offset rounding, cue and authored/adaptive pause placement, answer across request/batch boundaries, timing provenance, cancellation/timeout/unknown failure, and atomic preservation of the active revision. Verify the default renderer and existing REST behavior remain unchanged outside the approved refactor.

**Dependencies:** #18 does not depend on #7. Keep #7 open but explicitly non-blocking; continue the unresolved MAI investigation separately. #19 (interactive transcript) and #21 (adaptive recall timing) depend on the #18 timeline contract; #19 also depends on #15. No renderer implementation, database operation, deployment or new live synthesis is authorized by this research decision.

## A/B/C experiment

The local-only harness is in [`experiments/full-context-synthesis`](../../experiments/full-context-synthesis). It has its own pinned SDK and lockfile, fixture and audio assembly; its runtime does not import the deployed app, database, storage or renderer. An offline parity test checks that A's fixture and SSML match the current renderer. One local run was completed; results are below. This compares current fragmentation against one multi-voice request, and B against C's transport with **byte-identical SSML**; it does not test intermediate semantic blocks or new voices.

The standalone fixture copies [`ndesu-preview-excerpt.json`](../../examples/ndesu-preview-excerpt.json) unchanged except that `task` adds `responseCueBeforePause: true` to its existing 6,000 ms pause. All arms use the same seven spoken utterances, Svetlana/Nanami/Keita, and Japanese rate 0.88. There are no reading overrides in this particular excerpt. Spoken text is 644 UTF-16 units / 644 Unicode code points, 14 of them Han; its concatenated UTF-8 SHA-256 is `6a01c4702aed0bfa7a843fbc5ab4e01fb25bf03eca1ff045fb8cf8b3a80b1409`.

| Arm | Requests | SSML UTF-16 units / Unicode code points | UTF-8 bytes | Conservative character budget |
|---|---:|---:|---:|---:|
| A: fragmented REST | 7 | 1,660 | 2,229 | 1,674 |
| B: one multi-voice REST request | 1 | 1,540 | 2,109 | 1,554 |
| C: one multi-voice JavaScript SDK request | 1 | 1,540 | 2,109 | 1,554 |
| **Total** | **9** | **4,740** | **6,447** | **4,782** |

Budgets count every SSML code point including normally excluded tags, plus one extra per Han character, as a conservative planning proxy; they are not an invoice, guaranteed cap, or verified remaining F0 allowance. There are 1,932 spoken code points across all arms. The exact ordered A request SHA-256 values are:

1. `a1cbaffb651aa7f425d39999e12886b3c084ac94e2ec3b771d48c8d291f808bf`
2. `4aab47c8d5b21fc9c1fd473823be75bfdbf139c5bc19c2bb0aea0ebb454a9e39`
3. `1852828e3f247c1eeea94a28dae4f3a24e07a3876bf43fa508a5268148d419f3`
4. `8b1c6808f2061575c4b5eac048b590a6a594fa5e4f9bdbdba31e31e97fc906dc`
5. `1bf8ab5d4c5545b5bdb6a3e701b53759aa4ec98aea603675d6b15b63ac661145`
6. `bc3111c972b02430eeb090f26e8604357211b1de870e6de8a278e5aa9a446e7c`
7. `8b35539494dc5f6cdca1137498a91c1ee4eb0c38effea30a5e12800458ad3ce2`

B and C each send exactly the same UTF-8 body, SHA-256 `9fe94401ae3423b45f989ce0e5bacd79b5850c7e365af417c49663a12ea057fe`: seven `<voice>` elements and 14 unique `{id}_start`/`{id}_end` bookmarks, no `<break>`. Each opening voice contains its start marker, the original text/prosody, and its end marker immediately before `</voice>`. REST B does not expose bookmark offsets; placing the unspoken tags in B holds SSML constant rather than pretending they provide REST timing. The `plan` command independently prints all counts and hashes. The compact plan includes the payload hashes, ordered cue/pause settings and cue waveform, format, SDK version, pacing and retry policy; its SHA-256 is `c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77`. The harness checks it before any call. This fingerprint is not proof of human consent.

The standalone A arm matches the renderer's request bodies, pacing and local assembly, but validates WAV format rather than reproducing every current clip-quality gate. No saved result is automatically accepted as complete or intelligible.

### Pause and cue comparability

All arms request 24 kHz mono 16-bit PCM; none sends pedagogical pauses to Azure. The same 56 ms / 1,344-frame local cue precedes `task`'s 144,000-frame silence, and the other three authored pauses each add 19,200 zero frames. All provider PCM is preserved. These explicit additions total 8,400 ms plus the cue; Azure's natural padding remains extra and may differ by arm.

The unavoidable splice distinction is important: A uses the **ends of its seven returned clips**, like current Hibiki; B has no provider alignment and uses independently hand-annotated utterance-end frames; C uses the SDK's end bookmarks. Raw samples are available for blind listening and rating immediately, without annotations or added pauses. A's raw sample joins separate provider clips; B and C are each one continuous provider result. This raw comparison deliberately excludes authored cues and pauses, and is not equivalent to listening to the assembled lesson.

The separate assembly step requires independent annotation of **all** raw start/end positions before assembling B/C. It refuses to assemble if any C bookmark differs from the annotation by over 100 ms, is missing/out of order/out of range, or if the annotation is invalid; invalid bookmarks do not prevent raw listening. The threshold is an exploratory screen, not proof that a splice is safe: the annotator must also inspect/listen for cut phonemes or provider tail audio. A and C timing errors are saved in frames; B has no provider-derived timing and must not be reported as if it did. Manual placement for B adds subjectivity and prevents a perfectly controlled comparison of assembly.

### SDK retry and transport evidence

The isolated harness pins `microsoft-cognitiveservices-speech-sdk` **1.53.0**. Inspection of the [versioned synthesis adapter](https://unpkg.com/microsoft-cognitiveservices-speech-sdk@1.53.0/distrib/lib/src/common.speech/SynthesisAdapterBase.js) shows that `Speak` sends SSML via `sendSsmlMessage` once on its normal path; `connectImpl`/`fetchConnection` can reconnect or reconfigure a disconnected/rejected connection, and there is a 403 authorization-refresh branch. The [versioned WebSocket adapter](https://unpkg.com/microsoft-cognitiveservices-speech-sdk@1.53.0/distrib/lib/src/common.browser/WebsocketMessageAdapter.js) permits redirects in its Node `ws` branch. Thus **one API invocation is not evidence of exactly one connection attempt**. Connection handshakes/redirects and a synthesis SSML submission are different events. The inspected synthesis adapter's receive-error catch can also leave completion unresolved, so the harness imposes a timeout and treats it as an unknown outcome.

For this exact pinned version only, the harness checks the installed adapter's SHA-256 (`c18d276c8e99fff26f34154551a3d79774d549da6f3dc8bcee8acb798b7d305b`) and wraps its internal `sendSsmlMessage` to allow exactly one unchanged approved body and reject a second attempt. This uses an **unsupported SDK internal**, so it must be re-reviewed if the package or code changes. Offline tests exercised the actual pinned SDK with a fake connection failing before send and after SSML send, plus a direct second-send guard test. These are bounded fault-injection observations, not proof of every possible network/service behavior; no live SDK, Azure billing, redirects or regional endpoint were tested. REST uses a fresh Node HTTPS request without automatic redirect/retry. All arms stop on failure or uncertainty; no automatic retry, fallback or resume.

The offline transport tests also inject a fake WebSocket drop after one SSML frame; this test does not contact Azure.

### Results of one local run (2026-12-11)

The owner completed blind listening before the mapping was revealed: no substantial audible difference or meaningful quality preference; intonation was appropriate, stress correct, and Svetlana sounded somewhat dry as usual. This is a qualitative assessment, not numerical ratings. Raw samples do not include the authored cue and pauses.

| Arm / sample | Provider request durations (s) | Arm elapsed (s) | Speedup vs A elapsed | Raw audio (s) |
|---|---|---:|---:|---:|
| A fragmented REST / sample-1 | 3.413, 0.749, 2.431, 1.072, 2.724, 1.036, 1.958 | 23.038 | 1x | 57.299 |
| B single REST / sample-2 | 4.980 | 6.529 | 3.53x | 57.299 |
| C single SDK / sample-3 | 4.091 | 4.126 | 5.58x | 56.928 |

Arm elapsed includes enforced pacing and local overhead, including any wait after the preceding arm; it is not pure provider processing time. A's provider calls sum to 13.383 seconds; B and C are respectively 2.69x and 3.27x faster by this request-only comparison. These are one sequential run, not repeatable latency guarantees. Nine attempt records and the matching plan fingerprint are present; provider billing and independent backend request counts are not verified.

The existing 20 ms window/<1% peak detector found **no quiet span of at least four seconds** in any raw sample. This is not proof that shorter unwanted gaps or missing speech are absent. SDK C returned all 14 expected start/end bookmarks, in order and in range, with no validation error. Provider audio-relative offsets, in seconds:

| Utterance | Start | End |
|---|---:|---:|
| intro | 0.0500 | 11.3125 |
| question | 12.1125 | 15.7063 |
| task | 15.7567 | 26.3692 |
| answer | 27.1692 | 30.3510 |
| contrast | 30.4013 | 35.5263 |
| fact | 36.3263 | 39.4655 |
| debrief | 39.5159 | 56.0784 |

Offsets are provider estimates; acoustic accuracy, cue placement and pause assembly have not been independently annotated or evaluated. The results are exploratory N=1 and do not establish completeness, truncation absence, or safe behavior on longer lessons.

For #18, proceed with a revision-bound timeline contract and offline sample-indexed assembly, keeping grouped-utterance timing unsupported until bookmark accuracy and cue/pause insertion are validated against independent annotation. This short test supports further SDK research, not a decision to replace the renderer. For #21, design deterministic adaptive pauses from measured answer audio after synthesis, without a second synthesis; defer calibration and integration until #18 supplies reliable timing. The existing samples can be independently annotated and assembled later, with no new TTS.

### Exploratory SDK bookmark assembly (2026-12-11)

The existing SDK raw sample was assembled locally at its recorded end bookmarks, with 8.4 seconds of authored silence and the 56 ms response cue; no provider samples were removed. The original PCM was compared byte-for-byte after removing the inserted segments. The separate output is 65.384 seconds; no original artifact was overwritten. The local `sdk-exploratory` directory alongside the experiment contains `sdk-exploratory.wav` and a readable `timeline.md` with adjusted bookmark, cue and pause positions. The local-only generator is [`explore-assembly.mjs`](../../experiments/full-context-synthesis/explore-assembly.mjs).

Exploratory 20 ms windows immediately before and after the four insertion points found no peaks at or above the 1% full-scale warning threshold. At `task`, however, measurable activity remains below that threshold (0.79% peak before and 0.35% after); the other windows were zero. This heuristic does not determine whether a phoneme is interrupted or guarantee safe placement. All bookmark boundaries remain acoustically unvalidated, provider padding remains in the audio, and owner listening is pending. No new synthesis or cloud access was used.

### Issue #7: Masha-vs-Svetlana SDK comparison (failed; do not retry)

The standalone harness prepares one controlled Masha encouraging comparison against the existing SDK C sample. It uses the same seven utterances and spoken text (644 Unicode code points / UTF-16 units, 14 Han), all 14 bookmark IDs, Japanese Nanami/Keita voices, Japanese rate 0.88, 24 kHz mono 16-bit PCM, and local cue/pause assembly. Only four Russian voice blocks change from Svetlana to `ru-RU-Masha:MAI-Voice-2.1` with `mstts:express-as style="encouraging"`; the SSML transform has an offline regression proving that restoring those four wrappers yields byte-identical baseline C SSML. No renderer or deployed application code changes.

| Request plan | SSML SHA-256 | UTF-16 / code points | UTF-8 bytes | Conservative character budget |
|---|---|---:|---:|---:|
| One Masha encouraging SDK request | `3e7cef84fccc5ff15c1ee7096d38bf8c001472a8dd556b6922f932d2ef2743ef` | 1,831 / 1,831 | 2,400 | 1,845 |

The budget follows this harness's conservative SSML-code-points-plus-Han rule; it is not a billing quote. The new exact experiment fingerprint is `747b471b45349675730d4f8971f5a59740b867074f1b0e40920d91c1a70a15cf`. It binds the request/profile/format/pauses and hashes of the existing baseline raw WAV, raw PCM, bookmark file and assembled WAV. The previous A/B/C fingerprint and consumed marker remain untouched.

The approved plan allowed one SDK submission maximum, pinned SDK 1.53.0, adapter hash check, one exact body, zero retries, zero fallback, and a separately fingerprinted consumed marker under `%USERPROFILE%\.hibiki\full-context-synthesis\masha-voice`. The marker is written and flushed before the SDK call; any error/unknown outcome consumes it. Baseline artifacts were verified and copied locally into `C:\Users\Fyodor.Golos\hibiki-masha-voice-experiment`. The plan included Masha raw/assembled WAV, baseline copies, bookmark timeline and measurements; the failed run retained only the raw Masha WAV and two baseline WAVs. All audio stays local.

The planned analysis required all 14 marker IDs/order/range, request duration and waveform summary, 20 ms activity windows around the four pause insertion bookmarks, and byte-for-byte preservation of original Masha PCM after cue/pause insertion. Bookmark validation failed before Masha assembly, so those assembly and event checks could not be completed. Waveform heuristics do not prove bookmark alignment or spoken completeness; this is a single sample, not a reliability result.

Offline verification before the attempt: `npm test --prefix experiments\full-context-synthesis` passed 19/19, including the Masha payload diff, exact hash/budget, single-request mocked assembly and separate one-shot reuse rejection. The whole repository suite passed 101/101.

For approval review only, the plan command is:

```powershell
node experiments\full-context-synthesis\harness.mjs plan-masha
```

The following command is historical evidence of the prepared invocation, not permission to repeat it:

```powershell
$output = Join-Path $env:USERPROFILE 'hibiki-masha-voice-experiment'
$secureKey = Read-Host 'Speech key from the verified DEV resource' -AsSecureString
$bstr = [IntPtr]::Zero
try {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
  $env:AZURE_SPEECH_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  node experiments\full-context-synthesis\harness.mjs run-masha $output 747b471b45349675730d4f8971f5a59740b867074f1b0e40920d91c1a70a15cf I-ATTEST-MASHA-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN
} finally {
  Remove-Item Env:\AZURE_SPEECH_KEY -ErrorAction SilentlyContinue
  if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $secureKey.Dispose()
}
```

The owner subsequently reported running the experiment; its separate grant is consumed. Do not retry or choose another output directory to bypass it.

### Failed Masha run: local investigation (2026-12-11)

**Evidence.** The owner reports long unexpected silences, unintelligible or unrelated speech at the ends of utterances, and an English-sounding phrase resembling “debrief end” near the end. This is the owner's listening assessment, not an independently verified transcript. The saved raw Masha WAV is 94.352 seconds, SHA-256 `e104d341ad192026aad77d4dc16a4a635155bd520bcdda4c1381353eca4d1a4c`; copied baseline C is 56.928 seconds, SHA-256 `bd4995c9b4644ff449894f29cbf7bcedbcd90fefff142ebf3ec260859295a5d8`. Using 20 ms windows with peak below 1% full scale, Masha contains two continuous quiet spans >=4 seconds: **27.94–37.08 s (9.14 s)** and **52.10–70.86 s (18.76 s)**; overall quiet-window share is 54.81%. Svetlana has no >=4 s span and 29.74% quiet-window share. Masha and Svetlana use the same fixture but differ in voice and expressive markup; one sample per condition cannot isolate cause or establish reliability. These are raw provider WAVs, before local cue/pause assembly; waveform quiet is not necessarily complete silence or unintelligibility.

**SSML and events.** The exact submitted SSML was not saved; the present local generator reconstructs the approved payload with SHA-256 `3e7cef84fccc5ff15c1ee7096d38bf8c001472a8dd556b6922f932d2ef2743ef`, matching the pre-run plan. The harness verifies this hash before calling the SDK, but no retained wire trace independently proves provider receipt. Each Masha block is `<voice name="ru-RU-Masha:MAI-Voice-2.1"><bookmark mark="..._start"/><mstts:express-as style="encouraging">speech</mstts:express-as><bookmark mark="..._end"/></voice>`; Japanese uses the same structure with `prosody rate="-12%"` in place of `express-as`. Thus `debrief_end` is the final bookmark, immediately after the final Russian styled text and before `</voice>`. The expected sequence is `intro_start`, `intro_end`, `question_start`, `question_end`, `task_start`, `task_end`, `answer_start`, `answer_end`, `contrast_start`, `contrast_end`, `fact_start`, `fact_end`, `debrief_start`, `debrief_end`.

The reported `Missing or duplicate bookmarks` is thrown by the **length check** before any ID/order validation: it establishes only that the returned event count was not 14. It does not distinguish missing from extra/duplicate events. In that run, the Masha path wrote the raw WAV and then validated events without saving them first; on failure the event array, offsets and request timing were lost. The actual IDs, count, duplicates, order and offsets therefore cannot be recovered from the saved evidence. The successful Svetlana baseline retained all 14 ordered, in-range bookmarks, but they cannot be transferred to the longer Masha audio.

**Hypothesis, not finding.** The owner's reported phrase sounds like the final `debrief_end` marker and the marker's planned location is consistent with the end of the final voice block. This is a plausible markup-vocalization hypothesis, not proof: no Masha event offset or independently time-aligned transcript survives, and model-generated unrelated speech is an alternative. We cannot correlate a specific audio timestamp with that bookmark or establish that the exact words were spoken from these artifacts alone.

**External and historical context.** Microsoft states [bookmarks are not spoken](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-structure#bookmark-element) and allows bookmarks directly in a `voice` element; its general structure does not list bookmarks as children of `mstts:express-as`, consistent with this placement. The [MAI documentation](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-voices) documents `express-as` and identifies MAI-Voice-2.1 as public preview, but does not establish support for this exact bookmark/voice combination. The general SSML documentation warns that not every voice supports all tags. We found no confirmed MAI-Voice-2.1 report of spoken bookmark names; an older, unrelated [Speech SDK issue](https://github.com/microsoft/cognitive-services-speech-sdk-js/issues/828) reported corrupted bookmark event text for a different multilingual voice and was closed as an old issue without confirmation of a fix. It does not establish vocalization or this run's cause.

Prior Masha-only provider clips already had long gaps and owner-reported unclear speech, without mixed voices or authored pauses. The documented monolingual renderer SSML contained no bookmarks, so bookmarks are not necessary for those earlier failures. Conversely, the owner considered the separate monolingual Masha encouraging sample J ideal; one positive result does not establish reliability. This new failure could involve MAI instability, bookmark handling, style/voice interactions, transport, or a combination; the evidence does not distinguish them. Keep Svetlana as the existing renderer's selected voice, leave #7 open, do not trim/replace speech or silently fall back. Preserve the failed WAV and consumed marker; the later offline harness repair cannot reconstruct events that this run did not retain.

### Focused MAI SSML compatibility matrix (original plan; M1–M3 executed)

The owner subsequently executed M1–M3; the results are recorded below. The earlier failed Masha run and its consumed authorization remain untouched. The standalone harness retains, before validation, the exact SSML body passed to the SDK, request duration, enabled SDK lifecycle/bookmark/boundary events actually received, response WAV, and per-event synthesis audio chunks. A failed transport with no final result retains each received chunk as a separate local WAV plus its SHA-256 and event metadata. Offline regressions cover provider failure and bookmark-validation failure. This does not restore the prior run's missing event array or add evidence to its artifacts.

#### Documentation comparison and what it does not prove

- Microsoft's [MAI-Voice documentation](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-voices) identifies both `MAI-Voice-2.1` and `MAI-Voice-2.1-Flash` as public-preview models and lists `ru-RU-Masha` for both. Its Masha voice table lists `encouraging` among the available styles. Both model examples place `<mstts:express-as style="...">` inside a voice element. This verifies documented voice/style names, not reliability of this text, exact region/resource behavior, bookmarks, or the absence of service-generated extraneous speech.
- The MAI examples use the same `http://www.w3.org/2001/10/synthesis` default namespace and `http://www.w3.org/2001/mstts` namespace as the experiment payloads. The general [SSML structure reference](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-structure) requires the root `xml:lang` and canonical synthesis namespace; it shows an inconsistent `https` mstts URI in one generic syntax block, while current MAI examples use `http`. The existing Masha payload's `http` URI is therefore retained rather than made another experimental variable.
- The failed payload root is Russian (`xml:lang="ru-RU"`); Masha voice names also carry `ru-RU`. The Japanese block in M4 uses `ja-JP-NanamiNeural`; there is no separate per-voice `xml:lang` or `<lang>` tag. Generic Azure documentation permits multiple voice elements, including different languages, and requires text to be enclosed by the selected voice. Voice-name locale is held constant as the M4 language choice; the matrix does not test a second explicit-language variant.
- Text punctuation is kept intact; the SSML uses no `<p>` or `<s>` elements, and no new whitespace, `<break>` or `mstts:silence` is introduced. Azure says it handles punctuation pauses automatically. Each compatibility stage uses one compact paragraph-like text sequence, not a new SSML sentence-structure experiment.
- General Azure SSML docs say a bookmark is not spoken and permit it as a child of `<voice>`. The documented `mstts:express-as` content model does not list `<bookmark>`, so M3 puts start/end markers as direct voice children, outside the expressive wrapper. This is general structural guidance, **not explicit MAI bookmark-support confirmation**. The HD reference explicitly excludes bookmarks for DragonHD/Dragon HD Omni; those model-specific restrictions do not establish that MAI supports or rejects bookmarks.

The owner's "debrief end" listening report is consistent with the final marker's identifier/location but is not evidence that a marker was spoken: it has no retained offset/transcript correlation, and the documentation says bookmarks are unspoken. The Masha audio's 94.352-second duration and long quiet spans establish unexpected output, not whether the cause was SSML, voice/model behavior, service instability, or a combination.

#### External reports and event alternatives

- [Azure-Samples/cognitive-services-speech-sdk#2988](https://github.com/Azure-Samples/cognitive-services-speech-sdk/issues/2988) reports intermittent unrelated speech from `en-GB-Ada:DragonHDLatestNeural` in West Europe with JavaScript SDK; later comments report Japanese DragonHD examples too. It was labelled service-side, then closed after the reporter did not respond to a request for updates. No fix is documented there, and it is not MAI evidence.
- [microsoft/cognitive-services-speech-sdk-js#828](https://github.com/microsoft/cognitive-services-speech-sdk-js/issues/828) reports corrupted **bookmark event text** for a Chinese multilingual voice, not bookmark markup spoken in audio and not MAI. It demonstrates that event payloads can be voice-dependent; it cannot explain the Masha speech.
- [Azure-Samples/cognitive-services-speech-sdk#2157](https://github.com/Azure-Samples/cognitive-services-speech-sdk/issues/2157) and [#3033](https://github.com/Azure-Samples/cognitive-services-speech-sdk/issues/3033) document that requesting WordBoundary can take precedence over punctuation-specific `*-exact` silence. These reports involve other conditions/voices. The planned requests use no such silence markup, but the interaction is a reason to keep the event configuration identical across stages and to distinguish provider punctuation pauses from Hibiki's later local pauses.
- The Speech SDK's JavaScript `wordBoundary` callback reports `boundaryType` values including `WordBoundary`, `PunctuationBoundary`, and `SentenceBoundary`; SentenceBoundary is a value delivered on that same callback, not a separate callback property. In SDK 1.53.0, assigning `wordBoundary` enables word/punctuation metadata. Sentence metadata additionally requires setting `SpeechServiceResponse_RequestSentenceBoundary` to `"true"` on the synthesizer properties. The harness implements both as opt-in event capture and the planned matrix enables both for every stage. This is SDK configuration evidence only; MAI returning useful boundaries is unverified.

The history supports more than one hypothesis: Masha-only clips had long quiet spans without mixed voices, bookmark markup or authored pauses, so neither bookmarks nor mixed-voice architecture is necessary to explain those earlier gaps. A prior encouraging Masha sample was owner-rated ideal, so the results do not prove all Masha output is unstable. The failed multi-voice/bookmark sample cannot isolate a factor. No reviewed public report establishes Masha bookmark vocalization or the root cause of this particular silence.

#### Exact staged plan

The same Russian diagnostic text is used byte-for-byte in M1, M2, M3 and M5:

> Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.

It is 162 Unicode code points / UTF-16 units. M4 appends one Nanami sentence, `明日、日本へ行くんです。`, for 174 total spoken code points. All stages use `ru-RU-Masha`, 24 kHz mono 16-bit RIFF PCM, SDK 1.53.0, one sequential request per stage, no SSML breaks, and the same WordBoundary + SentenceBoundary event configuration. Only M3 includes bookmarks. The individual stages are separate comparisons, not five repetitions of one identical request.

| Stage | Controlled change from prior/base | Requests | SSML code points / UTF-8 bytes | Conservative character budget | SSML SHA-256 | Stage fingerprint |
|---|---|---:|---:|---:|---|---|
| M1 | Minimal monolingual Masha content; no expressive wrapper or bookmarks (shared root namespaces retained). | 1 | 343 / 480 | 343 | `4ecc4c9f981e652482fb3e742590b548a14613f5d979d2d95a9728cbc6352158` | `42969ca6d9fe7790d8089be4147e9102bdebc6a09a17626a2137d47d2c0aaf12` |
| M2 | Add only `mstts:express-as style="encouraging"` around the M1 speech. | 1 | 400 / 537 | 400 | `7a11ddf4060e05366bb9276a8d8a58054fa73c9df3956486f00159139f3488bb` | `d56e192f1f39af4861294caca8a2c260f3ad4bda812dbf23055a93747ee0a387` |
| M3 | Add `m3_start`/`m3_end` bookmarks outside the same M2 expressive wrapper. | 1 | 452 / 589 | 452 | `f46ee8cdb283b2396b86bc30032005c96a96e24e8bc9b57372f46000eebf5cf3` | `13c104c86488cab593188f8f67a3f064a45f10e28052ad2e2bbdf52d6db168c8` |
| M4 | Add a second, Japanese Nanami voice block to M2; bookmarks omitted. Compare the Russian portion to M2 and the Japanese addition separately. | 1 | 453 / 614 | 458 | `f1adc3e076f84247192db8ff67afda17708be4c0a8a10cc0b9674ce78290ee3d` | `2962b1a44dacb6ad42a85114cbebecb053c39f69c6096e898bf9cf661fad68b6` |
| M5 | Change only M2's model suffix to `MAI-Voice-2.1-Flash`. | 1 | 406 / 543 | 406 | `c958f76047a17a01011e27c4e7b3b48fe325b0ee8a3c3b79f7715fa56f7acf37` | `65546f572417a6f2ac2533367e277a416c0f7fdcbef6a7db23dc6f3a126b6a25` |
| **Maximum** | Stop the sequence on any failed/ambiguous stage; do not skip, retry, or fall back. | **5** | **2,054 / 2,763 bytes** | **2,059** | — | **Matrix: `595bb1511a8562292e04d7eb00373e67db79ffc76c1e15feacf16a3663e1f396`** |

Budgets use the harness's conservative SSML-code-points-plus-Han rule and are not an Azure billing quote. The matrix fingerprint binds ordered stage fingerprints, transport, SDK, resource ID, output format, maximum request count and no-retry policy. Each stage fingerprint also binds the exact SSML and event settings. After explicit owner approval, the safest execution design is a **fresh separate one-shot authorization per stage**, consumed before its request, plus a matrix-level five-request ceiling; any stage failure consumes its grant and stops the remaining sequence. The prior Masha grant cannot authorize any of these stages.

The offline-only command that prints the plan is:

```powershell
node experiments\full-context-synthesis\harness.mjs plan-masha-compat
```

The staged runner is implemented, but this approval to prepare it is **not authorization to synthesize**. Each stage requires a separate explicit owner invocation. The runner pins the matrix fingerprint and verified resource ID, requires the exact stage fingerprint and a stage-specific attestation inside `run()`, checks the Speech SDK adapter and local output paths, and atomically consumes a separate stage marker before making one request. It permits at most one synthesis submission per stage, no retry or fallback, and requires every earlier stage to have validated successfully. A failure or ambiguous outcome consumes that stage and blocks all later stages. It does not modify the existing renderer or deployed authorization rules.

The following is the historical M1 command syntax, not permission to rerun it:

```powershell
$plan = node experiments\full-context-synthesis\harness.mjs plan-masha-compat | ConvertFrom-Json
$stage = $plan.stages | Where-Object { $_.stage -eq 'M1' }
node experiments\full-context-synthesis\harness.mjs run-masha-compat-stage $matrixDirectory $stage.stage $stage.fingerprint I-ATTEST-MASHA-COMPAT-M1-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST
```

The runner stores consumed markers under `%USERPROFILE%\.hibiki\full-context-synthesis\masha-compatibility\<matrix fingerprint>`; never delete or reset these markers. M1 and M2 passed structural validation, but M3 failed; the runner consequently blocks M4 and M5. No stage is authorized for another submission. The plan command itself is offline and does not check the credential or authorize a request.

#### Capture, evaluation and approval boundary

The updated `run-masha` harness writes `private\masha-request.ssml` before the SDK call; `private\masha-provider-evidence.json` records request start/time, attempt/retry counts, enabled events, hashes and paths for each received streaming-audio WAV chunk, final-response audio hash, and whether a complete response arrived. `listening\masha-raw.wav` is the final SDK result when returned. If transport fails after streaming audio but before a final result, the raw chunks remain separately playable in `private`; they are not mislabeled as a complete synthesis. `private\masha-validation.json` is written on success or failure. Offline tests cover both provider failure with a streamed chunk and bookmark validation failure after a complete response. This only repairs future authorized runs; the prior consumed-grant artifact remains as-is.

For each approved stage, preserve raw audio, exact SSML/hash, SDK event stream, bookmark/word/sentence offsets, request duration and waveform summary before validating. Blind listening is separate from bookmark accuracy/assembly: first listen to all stage raw WAVs without timestamp annotation, judge completeness/naturalness/intelligibility/unwanted speech and silence qualitatively, then reveal mapping. Only afterward assess boundary order/completeness/offsets and test authored cue/pause assembly locally; do not use waveform energy as invented phoneme alignment. Word/SentenceBoundary timing and bookmarks are competing metadata sources, not ground truth. If any response or event set is incomplete, retain all evidence and stop.

No new Masha sample is assumed to resolve long silence: the matrix focuses on separating SSML structure/style/bookmark/voice/model variables. It contains at most five requests (one per planned stage), with no provider retry or fallback; any subsequent request requires a new plan fingerprint and explicit authorization. There is no live synthesis authorization in this research note.

### M1–M3 results and independent follow-up (2026-12-11)

The owner reports M1 had slightly unnatural sentence pauses but no excessive silence or hallucination; M2 had two excessively long sentence pauses; M3 repeated its first sentence after a long pause and ended with unintelligible English-like speech, including a word sounding like "end". These are qualitative listening reports, not a time-aligned transcript. Three separate one-request outputs are not proof of causal effects or repeatability.

The exact SSML bodies below were saved immediately before the SDK call; their hashes match the respective original plan. They establish what was passed to the SDK, not an independently captured wire trace.

M1:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.</voice></speak>
```

M2:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1"><mstts:express-as style="encouraging">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.</mstts:express-as></voice></speak>
```

M3:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1"><bookmark mark="m3_start"/><mstts:express-as style="encouraging">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.</mstts:express-as><bookmark mark="m3_end"/></voice></speak>
```

| Stage | SSML SHA-256 | SDK request time | Raw WAV duration | Quiet spans >=1 s |
|---|---|---:|---:|---|
| M1 | `4ecc4c9f981e652482fb3e742590b548a14613f5d979d2d95a9728cbc6352158` | 3.282 s | 18.092 s | 1.28–3.10 (1.82 s), 6.40–8.18 (1.78 s), 10.94–12.44 (1.50 s) |
| M2 | `7a11ddf4060e05366bb9276a8d8a58054fa73c9df3956486f00159139f3488bb` | 3.742 s | 24.652 s | 1.54–4.48 (2.94 s), 7.46–14.58 (7.12 s), 17.62–19.34 (1.72 s) |
| M3 | `f46ee8cdb283b2396b86bc30032005c96a96e24e8bc9b57372f46000eebf5cf3` | 3.822 s | 35.130 s | 1.36–17.66 (16.30 s), 18.94–20.64 (1.70 s), 33.50–34.62 (1.12 s) |

Quiet spans use 20 ms windows with peak below 1% of full scale; they are an amplitude heuristic, not verified speech boundaries. M1 had one sample at full scale, M2 and M3 had none. SDK elapsed time is provider-call measurement, not audio length.

**All retained bookmark and boundary events:** M1 and M2 each have zero bookmarks (not requested) and zero WordBoundary/SentenceBoundary callbacks. M3 requested both bookmarks and boundary callbacks but returned **zero bookmark events and zero word, punctuation or sentence boundary events** in its retained event list. Expected `m3_start` and `m3_end` are both missing; neither has an offset, and there are no observed duplicate IDs or ordering to evaluate. M1/M2/M3 respectively have one `synthesisStarted`, 172/241/340 `synthesizing`, and one `synthesisCompleted` event. M3 received complete raw audio but failed the bookmark-count check; its consumed grant has no success marker. The missing events could reflect service/model behavior or capture/configuration; these artifacts do not isolate the cause. The samples contain no event offsets supporting or refuting the suspected vocalization. The owner heard "end" near the end, and `m3_end` is the final SSML bookmark, but location/name resemblance and waveform alone do not prove the markup was spoken.

The original runner is stopped at M3. M4 and M5 remain unexecuted and blocked; do not reset or bypass its guard. Rather than proceed with styled mixed voices first, prepare these **independent** diagnostics against the saved baselines. M6 reuses the exact `m3_start`/`m3_end` identifiers and placement so that removing the style from M3 yields M6 exactly. M7 removes the style from M4 and adds its same Japanese sentence to M1. M8's payload is **byte-identical to the unexecuted M5**, not an additional M5 request; do not run both as separate equivalents.

| Stage | Comparison | Requests | SSML code points / UTF-8 bytes | Conservative budget | SSML SHA-256 | Independent stage fingerprint |
|---|---|---:|---:|---:|---|---|
| M6 | M1 + two bookmarks; M3 without style | 1 | 395 / 532 | 395 | `2a12e0d501da159447eecd243267bcce695bc0906a4d92d7120b8006a70ca2cb` | `772319f34d1585bd54ca1245d249da6039dcf6ca8a6c968d3f93174ea4f9576d` |
| M7 | M1 + Nanami Japanese block; no bookmarks or style | 1 | 396 / 557 | 401 | `6c953ce4ec494c1066dcd6f8d5bf31a34d7622a71c4a142e2e731fe87566c0bc` | `53768c2fca52fbdda038eb73d2989a65c2d16c51076ef317fb4dc4878d62dd80` |
| M8 | M2 with Flash model only; identical to original M5 | 1 | 406 / 543 | 406 | `c958f76047a17a01011e27c4e7b3b48fe325b0ee8a3c3b79f7715fa56f7acf37` | `36b46b429f4b6d990ebe272f30a135127242300d50fd15fbcdf5babe6545f81c` |
| Maximum | Separately authorized stages, no retries | **3** | **1,197 / 1,632** | **1,202** | — | Plan: `f3e77efa848db0ea9dbbd8815cfa630f8a97a1f231f17ed7884cf65bd0fa3855` |

Character budgets use the original conservative code-point-plus-Han method, not an Azure billing quote. Each proposed stage uses the same resource identity, 24 kHz mono PCM, SDK 1.53.0, text, punctuation, namespaces, rate defaults and boundary-event settings as its baseline. M6 requests bookmarks; M7/M8 do not. M7 adds the same 12-code-point Japanese sentence as M4. Plan fingerprints bind the original baseline and each exact independent payload; they are not owner consent.

Offline plan: `node experiments\full-context-synthesis\harness.mjs plan-masha-independent`. The owner approved the separate runner and subsequently ran M6–M8; those grants are now consumed. The commands below are historical, **not permission to rerun them**. Each stage required separate explicit owner authorization. A single invocation performed at most one request, then stopped for review; M6's failed validation did not block M7/M8. No retry or fallback was permitted. Independent meant no dependency on M3's success, not permission to bypass its consumed marker or failure guard.

The runner enforces the pinned plan, exact payload and resource ID, one local one-shot marker per stage, and an exclusive `active.lock` for the independent stages. It saves exact SSML before submission, final WAV when available, SDK events, request duration and waveform measurements before bookmark validation. Failed/partial runs retain the received audio chunks, per-chunk waveform or explicit parse error, events and timing; partial chunks are not presented as a complete response. Missing boundary events remain observations, not proof of unsupported metadata. Offline testing with the real pinned SDK and a fake connection captured its actual `synthesis.context`: bookmark metadata was enabled when requested, and word, punctuation and sentence boundary metadata were all set to `true`. This establishes request configuration, not service delivery or acoustic correctness.

M8 atomically reserves M5's original consumed-marker filename before its request, in addition to its own distinct marker. Thus an already-consumed M5 blocks M8, and an M8 reservation blocks M5; a failure after reservation still blocks both. No existing marker is deleted or overwritten. These protections are local to the same user profile and machine, are not tamper-proof, and do not control other applications using the Speech resource. A crash may leave `active.lock` behind: stop and investigate rather than removing it to retry. Check fixed-drive and Windows ACL protection and ensure the output is not cloud-synced; the fixed-drive test alone cannot establish that.

Historical command syntax, retained for audit only; **do not rerun M6–M8**. The helper asked for the verified resource's key privately and removed it from the process environment afterward. The owner attests key origin; the regional endpoint cannot independently prove it.

```powershell
function Invoke-HibikiDiagnostic {
  param([string]$Stage, [string]$Fingerprint)
  if (Test-Path Env:\AZURE_SPEECH_KEY) { throw 'Remove the existing process Speech key before continuing.' }
  $output = Join-Path $env:USERPROFILE "hibiki-masha-independent-$Stage"
  $secureKey = Read-Host 'Speech key from the verified DEV resource' -AsSecureString
  $bstr = [IntPtr]::Zero
  try {
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
    $env:AZURE_SPEECH_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $attestation = "I-ATTEST-MASHA-INDEPENDENT-$Stage-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST"
    node experiments\full-context-synthesis\harness.mjs run-masha-independent-stage $output $Stage $Fingerprint $attestation
    if ($LASTEXITCODE -ne 0) { throw "Stage $Stage stopped; inspect its local evidence. Do not retry." }
  } finally {
    Remove-Item Env:\AZURE_SPEECH_KEY -ErrorAction SilentlyContinue
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    $secureKey.Dispose()
  }
}
```

These invocations have already been used:

```powershell
Invoke-HibikiDiagnostic M6 772319f34d1585bd54ca1245d249da6039dcf6ca8a6c968d3f93174ea4f9576d
```

```powershell
Invoke-HibikiDiagnostic M7 53768c2fca52fbdda038eb73d2989a65c2d16c51076ef317fb4dc4878d62dd80
```

```powershell
Invoke-HibikiDiagnostic M8 36b46b429f4b6d990ebe272f30a135127242300d50fd15fbcdf5babe6545f81c
```

Preserve all consumed markers and artifacts; do not retry these stages.

### Six-run MAI comparison and proposed Flash diagnostics (2026-12-11)

The owner heard M6 as less cheerful, with excessive pauses and English-like speech resembling "end"; M7 had no hallucination, a natural Russian/Japanese transition and somewhat unnatural pauses; M8 retained pleasant emotional intonation, with no hallucinations or repetition but slightly long pauses that seemed related to commas and full stops. These are owner listening assessments, not independently aligned transcripts.

All rows are single samples. Quiet spans are contiguous 20 ms windows with peak below 1% full scale, showing **all spans >=1 s**; quiet is not necessarily total silence and is not speech alignment. The request time includes SDK request/response overhead, not playback duration.

| Stage | Configuration | Request time | Audio duration | Quiet spans start–end (duration), seconds | Bookmark / word / punctuation / sentence events |
|---|---|---:|---:|---|---|
| M1 | Regular, plain | 3.282 s | 18.092 s | 1.28–3.10 (1.82), 6.40–8.18 (1.78), 10.94–12.44 (1.50) | 0* / 0 / 0 / 0 |
| M2 | Regular, encouraging | 3.742 s | 24.652 s | 1.54–4.48 (2.94), 7.46–14.58 (7.12), 17.62–19.34 (1.72) | 0* / 0 / 0 / 0 |
| M3 | Regular, encouraging + bookmarks | 3.822 s | 35.130 s | 1.36–17.66 (16.30), 18.94–20.64 (1.70), 33.50–34.62 (1.12) | 0 / 0 / 0 / 0 |
| M6 | Regular, plain + bookmarks | 5.556 s | 22.602 s | 1.26–5.32 (4.06), 8.12–10.06 (1.94), 11.04–12.62 (1.58), 14.14–15.88 (1.74) | 0 / 0 / 0 / 0 |
| M7 | Regular, plain + Nanami | 14.146 s | 22.730 s | 1.16–3.12 (1.96), 5.92–9.04 (3.12), 11.86–13.16 (1.30), 14.68–15.76 (1.08), 16.82–17.98 (1.16) | 0* / 6 / 2 / 1 |
| M8 | Flash, encouraging | 2.685 s | 22.572 s | 1.28–3.44 (2.16), 6.70–9.36 (2.66), 12.32–14.12 (1.80), 15.64–17.08 (1.44), 18.16–20.80 (2.64) | 0* / 0 / 0 / 0 |

`*` Bookmark callbacks were not requested; absence is not a test of bookmark support. M3 and M6 both requested `m3_start` and `m3_end`; each received **zero**, with both IDs missing, no duplicates and no offsets. Their validation failed, but raw responses were saved. All six stage grants are consumed; M8 also reserved the equivalent original M5 grant. Do not reset or bypass any markers.

M7's **nine** boundary callbacks all correspond to its Nanami Japanese text, not the Russian Masha segment. They include six words, two punctuation events and one sentence event; the sentence event has offset 20.030 s and 2.700 s duration and was delivered after several word events with later offsets, so callback order is not a sorted timeline. The Japanese first word `明日` starts at 20.0675 s; the remaining word/punctuation offsets span 20.5675–21.9300 s. This shows the capture path can deliver metadata for Nanami in the same request, not that it can deliver it for MAI. Flash M8 returned **no** timing metadata; it did not improve on regular Masha in this sample. The offline SDK context test verifies that metadata was requested, not whether the service emitted it. Missing MAI events are observations, not proof of model-wide lack of support.

M8's five >=1 s quiet spans and the owner's listening support investigating punctuation-related pacing, but no Russian word/sentence events or independent time-aligned transcript establish which spans align with which punctuation. Microsoft [says punctuation is automatically interpreted for pauses](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-structure), but that general rule and one sample do not prove causation. Flash vs regular and bookmark vs no-bookmark comparisons remain exploratory; service variability and single-sample effects are possible. Owner-reported English-like "end" in M3/M6 is suggestive of their final bookmark but unconfirmed without a matching event offset or aligned transcript.

#### MAI pause-control documentation and M11 choice

Microsoft's [MAI model page](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-voices) documents Flash's `mstts:express-as` style control, but does **not** establish support or behavior for `break`, `mstts:silence`, sentence tags or bookmarks on Masha Flash. The [general SSML reference](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-structure#add-a-break) describes `<break>` and exact sentence/comma silence types, and explicitly warns that WordBoundary takes precedence over punctuation-related `*-exact` silence. General support is not MAI-specific support. `<s>` and `<p>` also imply sentence/paragraph structure and are not listed as children of `mstts:express-as` in the same reference.

M11 instead changes **only one character** from M8: remove the comma in `вежливая форма, затем`, retaining all words, order, periods, spaces, style and event configuration. This deliberately nonstandard Russian punctuation is a diagnostic input, not a recommended lesson transcript. It tests that comma only, not full stops; it might change intonation or be ignored and does not guarantee a shorter pause. Do not infer the result from the source text.

#### M9–M11 implementation status: exact requests, subsequently executed

M9 uses the same `m3_start` and `m3_end` identifiers and outside-wrapper placement as M3/M6. M10 appends the exact Nanami block used in M7. M11 is the one-comma variant above. All use M8's Russian words, Flash Masha `encouraging`, 24 kHz mono 16-bit RIFF PCM, JavaScript SDK 1.53.0, identical resource, default rate, root namespaces and WordBoundary/SentenceBoundary request configuration. M9 alone requests bookmarks. M10 adds Japanese words, as requested. The runner reuses the M6–M8 independent-stage executor. The owner subsequently ran all three stages; their grants are consumed. These commands are historical and do not authorize any retry.

| Stage | SSML code points / UTF-16 units / UTF-8 bytes | Conservative budget | SSML SHA-256 | Proposed stage fingerprint |
|---|---:|---:|---|---|
| M9 | 458 / 458 / 595 | 458 | `2c16d661fa1fff46c7486ae5f0a4aee25d515e5189d450dcdf1114a1fdfb434e` | `0b09032e5c3a76c803e9b943bf133989b13d7b0e833084bb6cc0067046c61690` |
| M10 | 459 / 459 / 620 | 464 | `ae9ea653977166f5a26bdbe14a101be0da2bf29dec1863e0752c5c8542a732af` | `950c359c2dda94a9d7132029fdc24e781f5f0517c660e9a3f678528b7b613c39` |
| M11 | 405 / 405 / 542 | 405 | `a574991c11ab84a2b4fa3a22e17c92d2e3d6c47f0e6911a291ed1f494654cbfd` | `cd18db2b8b4233e74f75e8f3913b20beaff45424053a465847045400eb67c211` |
| Maximum: **3 requests** | **1,322 / 1,322 / 1,757** | **1,327** | — | Plan: `4845cbafb433aa9b2596cd21c6c08701757fe15e620c8559e16e0571ced93be3` |

The budget is code points plus one extra for each Han character, as in previous experiments, not a billing quote. Hashes are SHA-256 of exact UTF-8 SSML, without a trailing newline. Proposed SSML:

M9:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1-Flash"><bookmark mark="m3_start"/><mstts:express-as style="encouraging">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.</mstts:express-as><bookmark mark="m3_end"/></voice></speak>
```

M10:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1-Flash"><mstts:express-as style="encouraging">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.</mstts:express-as></voice><voice name="ja-JP-NanamiNeural">明日、日本へ行くんです。</voice></speak>
```

M11:

```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="ru-RU-Masha:MAI-Voice-2.1-Flash"><mstts:express-as style="encouraging">Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма затем простая и наконец объясняющая.</mstts:express-as></voice></speak>
```

Fingerprint construction is SHA-256 of UTF-8 JavaScript `JSON.stringify()` with the following keys **in the order shown**, no whitespace or trailing newline. Stage objects use `version:1`, `experiment:"issue-7-flash-diagnostics"`, `stage`, `baselineStageFingerprint:"36b46b429f4b6d990ebe272f30a135127242300d50fd15fbcdf5babe6545f81c"`, `resourceId:"/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts"`, `transport:"JavaScript Speech SDK"`, `sdkVersion:"1.53.0"`, `outputFormat:"riff-24khz-16bit-mono-pcm"`, `requests:1`, `retries:0`, `maxConcurrent:1`, `bookmarkEvents` (true only for M9), `wordBoundaryEvents:true`, `sentenceBoundaryEvents:true`, `ssmlSha256`, `ssmlCodePoints`, `ssmlUtf16`, `ssmlUtf8Bytes`, `conservativeCharacterBudget`, `authorization:"separate fresh one-shot grant; consume before submission"`, and `failurePolicy:"no retry or fallback; retain evidence; stop and review"`. Numeric/hash values come from the table. The plan object has ordered keys `version`, `experiment`, `baselineStageFingerprint`, `resourceId`, `totalMaximumRequests:3`, `requestPolicy:"independent authorization per stage; sequential; zero retries; stop and review on failure"`, and `stageFingerprints` (M9, M10, M11 order), with the same shared values. The implemented plan command and offline tests pin these exact hashes and budgets; fingerprints are not owner consent.

The offline plan command is:

```powershell
node experiments\full-context-synthesis\harness.mjs plan-masha-flash-diagnostics
```

The following is historical syntax, **not permission to execute again**. The helper validates the stage/fingerprint pair and asked for the key as a secure prompt. The environment value was cleared in `finally`.

```powershell
function Invoke-HibikiFlashDiagnostic {
  param([string]$Stage, [string]$Fingerprint)
  $approved = @{
    M9 = '0b09032e5c3a76c803e9b943bf133989b13d7b0e833084bb6cc0067046c61690'
    M10 = '950c359c2dda94a9d7132029fdc24e781f5f0517c660e9a3f678528b7b613c39'
    M11 = 'cd18db2b8b4233e74f75e8f3913b20beaff45424053a465847045400eb67c211'
  }
  if (-not $approved.ContainsKey($Stage) -or $Fingerprint -cne $approved[$Stage]) {
    throw 'Stage and fingerprint do not match the reviewed M9-M11 plan.'
  }
  if (Test-Path Env:\AZURE_SPEECH_KEY) {
    throw 'Remove the existing process Speech key before continuing.'
  }
  $output = Join-Path $env:USERPROFILE "hibiki-masha-flash-$Stage"
  if (Test-Path -LiteralPath $output) {
    throw "Output directory already exists; preserve evidence and do not retry: $output"
  }
  $secureKey = Read-Host 'Speech key from the verified DEV resource' -AsSecureString
  $bstr = [IntPtr]::Zero
  try {
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
    $env:AZURE_SPEECH_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $attestation = "I-ATTEST-MASHA-FLASH-$Stage-KEY-ORIGIN-AND-AUTHORIZE-ONE-REQUEST"
    node experiments\full-context-synthesis\harness.mjs run-masha-flash-diagnostic-stage $output $Stage $Fingerprint $attestation
    if ($LASTEXITCODE -ne 0) {
      throw "Stage $Stage stopped; inspect local evidence. Do not retry."
    }
  } finally {
    Remove-Item Env:\AZURE_SPEECH_KEY -ErrorAction SilentlyContinue
    if ($bstr -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
    $secureKey.Dispose()
  }
}
```

These invocations were used; do not repeat:

```powershell
Invoke-HibikiFlashDiagnostic M9 0b09032e5c3a76c803e9b943bf133989b13d7b0e833084bb6cc0067046c61690
```

```powershell
Invoke-HibikiFlashDiagnostic M10 950c359c2dda94a9d7132029fdc24e781f5f0517c660e9a3f678528b7b613c39
```

```powershell
Invoke-HibikiFlashDiagnostic M11 cd18db2b8b4233e74f75e8f3913b20beaff45424053a465847045400eb67c211
```

Each invocation uses its own stage marker and output directory, but all independent M6–M11 runner invocations share an exclusive local active lock. Do not run these alongside other Speech synthesis. A crash can leave the lock file; investigate rather than removing it to retry. Verify the output parent is protected by Windows ACLs and not cloud-synced. The grant is local to this user profile/machine, not tamper-proof and not a lock on Azure. Any error or unknown outcome consumes the one-shot stage; keep all evidence and do not rerun it. These commands do not execute during documentation or tests.

### Final nine-run results and architecture recommendation (2026-12-11)

**Measured evidence.** Each row is one provider request. Audio duration is the PCM frame count / 24,000; elapsed time is the saved SDK request duration. Quiet spans are contiguous 20 ms windows with peak <1% full scale, all spans >=1 s. They are low-amplitude waveform regions, not proven silence or phonetic alignment. Event counts are bookmark / word / punctuation / sentence. `—` means bookmark collection was not requested. No Masha word, punctuation or sentence event was received in these nine runs.

| Run | Variant | Audio s | Request s | Quiet spans start–end (duration), s | Events B/W/P/S |
|---|---|---:|---:|---|---|
| M1 | Regular, plain | 18.092 | 3.282 | 1.28–3.10 (1.82), 6.40–8.18 (1.78), 10.94–12.44 (1.50) | —/0/0/0 |
| M2 | Regular, encouraging | 24.652 | 3.742 | 1.54–4.48 (2.94), 7.46–14.58 (7.12), 17.62–19.34 (1.72) | —/0/0/0 |
| M3 | Regular, encouraging + bookmarks | 35.130 | 3.822 | 1.36–17.66 (16.30), 18.94–20.64 (1.70), 33.50–34.62 (1.12) | 0/0/0/0 |
| M6 | Regular, plain + bookmarks | 22.602 | 5.556 | 1.26–5.32 (4.06), 8.12–10.06 (1.94), 11.04–12.62 (1.58), 14.14–15.88 (1.74) | 0/0/0/0 |
| M7 | Regular, plain + Nanami | 22.730 | 14.146 | 1.16–3.12 (1.96), 5.92–9.04 (3.12), 11.86–13.16 (1.30), 14.68–15.76 (1.08), 16.82–17.98 (1.16) | —/6/2/1 |
| M8 | Flash, encouraging | 22.572 | 2.685 | 1.28–3.44 (2.16), 6.70–9.36 (2.66), 12.32–14.12 (1.80), 15.64–17.08 (1.44), 18.16–20.80 (2.64) | —/0/0/0 |
| M9 | Flash, encouraging + bookmarks | 19.962 | 2.446 | 1.36–5.32 (3.96), 11.46–12.48 (1.02) | 0/0/0/0 |
| M10 | Flash, encouraging + Nanami | 19.770 | 6.696 | 4.60–6.50 (1.90), 7.46–8.90 (1.44), 10.22–12.14 (1.92) | —/6/2/1 |
| M11 | Flash, encouraging; one comma removed | 18.876 | 3.080 | 1.24–5.46 (4.22), 8.38–9.68 (1.30), 12.68–13.86 (1.18) | —/0/0/0 |

M9's saved exact SSML SHA-256 is `2c16d661fa1fff46c7486ae5f0a4aee25d515e5189d450dcdf1114a1fdfb434e`, M10's `ae9ea653977166f5a26bdbe14a101be0da2bf29dec1863e0752c5c8542a732af`, M11's `a574991c11ab84a2b4fa3a22e17c92d2e3d6c47f0e6911a291ed1f494654cbfd`; each matches its exact saved SSML reproduced above and its pinned plan. Hashes describe bodies saved before SDK invocation, not an independently captured wire trace. Each received a complete WAV; structural validation passed for M10/M11. M9 failed bookmark-count validation: both expected `m3_start` and `m3_end` were absent, no IDs duplicated, and no offsets/order exist. M3/M6 had the same missing IDs. All nine grants are consumed; M5 remains reserved by M8. Do not reset or retry.

**All M10 boundary events** are from Nanami's Japanese block; there are no Masha boundaries or bookmarks. Offsets and durations are in seconds, converted from retained 100 ns ticks. Callback order is shown, not sorted by offset:

| Type | Text | Offset | Duration | SSML text offset / length |
|---|---|---:|---:|---:|
| Word | 明日 | 17.1075 | 0.4250 | 431 / 2 |
| Punctuation | 、 | 17.6075 | 0.1375 | 433 / 1 |
| Word | 日本 | 17.7450 | 0.3000 | 434 / 2 |
| Word | へ | 18.0575 | 0.1500 | 436 / 1 |
| Word | 行く | 18.2200 | 0.2750 | 437 / 2 |
| Word | ん | 18.5075 | 0.0750 | 439 / 1 |
| Sentence | 明日、日本へ行くんです。 | 17.0700 | 2.7000 | 431 / 12 |
| Word | です | 18.5950 | 0.3625 | 440 / 2 |
| Punctuation | 。 | 18.9700 | 0.1000 | 442 / 1 |

M9/M10/M11 respectively retained one started, 217/152/194 synthesizing and one completed event; only M10 had the nine boundary callbacks listed. M7's nine callbacks likewise all refer to the identical Nanami block; see the preceding six-run section. Offline real-SDK mocked-connection testing confirms boundary metadata was requested; neither this nor missing callbacks proves general MAI support or absence.

**Owner listening, not waveform conclusions.** M1 had slightly unnatural sentence pauses but no excessive silence or hallucinations. M2 had two long pauses. M3 repeated the first sentence after a long pause and ended with English-like speech resembling "end". M6 had excessive pauses, less cheerful tone and an English-like "end". M7 had no hallucination, a natural Japanese transition and somewhat unnatural pauses. M8 retained pleasant emotional intonation, no hallucination or repetition and somewhat long pauses. M9 had reasonably natural pauses, good emotional intonation and audible speech resembling "m3" and "end". M10 had slightly excessive punctuation-associated pauses, too little space before Japanese, flatter Masha emotion than M8, excellent Nanami pronunciation and no hallucination. M11 had a good pause after `вежливая форма`, a rather long but not anomalous first-sentence pause, emotion comparable to or slightly better than M8, and no hallucinations.

**Interpretation and uncertainty.** Across three bookmark-bearing MAI samples, all requested markers were absent and the owner heard English-like marker-name-like sounds. The correlation is strong enough to recommend *not sending bookmark markup to MAI*, regardless of style/model, until separate evidence and approval justify reconsideration. It does not prove that the tags were spoken: no marker event, independent aligned transcript or provider-side explanation exists. M11 removes one comma and was liked, but it is one stochastic sample, does not test periods, and must not trigger automatic punctuation rewriting. The nonstandard punctuation is diagnostic, not an approved lesson convention. Waveform spans alone cannot establish the spoken words, identify punctuation boundaries, or prove that M11's change caused the difference.

Masha Flash + `encouraging`, without bookmarks, is a **candidate for a separately approved future profile**, not a selected or production-ready voice. M8/M11 were liked but M10 sounded flatter; M9 showed a bad bookmark-bearing outcome, and regular MAI had historical failures even without bookmarks. Longer lessons, fidelity, interruptions, voice/rate transitions, repeated runs, availability, clipping and punctuation sensitivity remain unvalidated. Keep Svetlana/Nanami/Keita as the current deployed selection and keep #7 open.

#### Compare timeline strategies for #18 and #21

| Strategy | Context, requests and boundaries | Suitability and risks |
|---|---|---|
| SDK bookmarks on compatible conventional voices | Potentially one call per large compatible block rather than per utterance; retain context within the request. Marker offsets are service estimates converted to frames, not sample-exact phoneme boundaries. | A short pilot returned all 14 ordered markers for Svetlana/Nanami/Keita; their acoustic placement, long input and Workflow deployment remain unverified. Only opt in after per-voice/format validation and exact ID/order/range checks. Never use MAI bookmarks; on missing/invalid metadata fail or mark timing unsupported, never automatically resynthesize. |
| Independently synthesized semantic blocks | One call per block: select the largest complete, natural single-voice span that does not cross a required utterance/navigation boundary, cue, linked answer or controlled transition. PCM frame counts make **clip and inserted-silence boundaries** exact; provider padding remains in the clip and is not an acoustic speech-end measurement. | Recommended baseline for both conventional and MAI voices. Per-utterance navigation and linked-answer timing may require one request per utterance, unlike current fragment grouping which can merge several IDs. More starts, quota/latency, storage and less cross-block prosody; inspect the exact script plan and seek approval for its changed request count before rendering. |
| Hybrid multi-voice request | A single Azure request can include several voice blocks and potentially preserve shared context; fewer calls. Controlled gaps or per-turn navigation require trustworthy cross-voice insertion offsets. | M10 sounded too close at the transition and gave Nanami events only; MAI internal offsets are unavailable. Do not splice a mixed block at a guessed voice boundary. A safe initial hybrid is **assembly of separately synthesized voice blocks**, not one multi-voice provider request. A future single mixed request is opt-in only after both voice boundaries and acoustic insertion safety are validated. |
| Post-synthesis forced alignment | One longer synthesis plus an additional inference stage might retain context and estimate word/utterance times without provider bookmarks. It adds compute/model startup, latency, dependencies, monitoring and a separate failure/accuracy surface; cloud processing could add per-minute charges and privacy exposure, while local execution has hardware and maintenance costs. No Hibiki-specific runtime or cost is measured. | Defer as optional research, not a required hidden fallback. [MFA alignment](https://montreal-forced-aligner.readthedocs.io/en/latest/user_guide/workflows/alignment.html) requires an acoustic model and pronunciation dictionary; published [Russian](https://mfa-models.readthedocs.io/en/latest/acoustic/Russian/Russian%20MFA%20acoustic%20model%20v3_1_0.html) and [Japanese](https://github.com/MontrealCorpusTools/mfa-models/blob/main/acoustic/japanese/mfa/v3.0.0/README.md) models exist, but their own in-sample WER is **not** held-out alignment accuracy. Japanese tokenization/readings, Cyrillic stress/OOVs, names, mixed-language switches and natural provider padding need explicit validation. Transcript-constrained aligners can force-fit repeats, omissions or hallucinations; timestamps are estimates, not proof of faithful speech. [WhisperX](https://github.com/m-bain/whisperX) uses language-specific alignment models and also needs model selection and independent accuracy checks. No Japanese/Russian timing-error or latency claim is justified without a representative, manually annotated held-out Hibiki corpus. |

**Practical proposed flow:** (1) Before a render, construct and fingerprint an explicit split/voice/profile/transport plan including grouping decisions, exact request count and limits; split at each ID that must support exact per-utterance navigation and each linked answer. Preserve text, readings, voice/rate, and authored cues/pauses; do not silently rewrite punctuation. (2) Synthesize planned blocks once, sequentially within the authorized quota, store validated raw PCM and block IDs across batches. Separate requests naturally mark voice changes; add only authored or separately approved transition silence, never guess or trim provider audio. (3) Resolve #21's explicit cue-to-answer links from the already-synthesized answer PCM frame count, including across batch boundaries; provider padding is included and must be considered in calibration. If a grouped answer's duration is unavailable, fail explicitly or obtain a newly approved split plan before synthesis, never synthesize an answer twice. Compute bounded deterministic pause frames from fingerprinted policy, proficiency and task-complexity inputs; distinguish fixed authored pauses from generated ones and define precedence through owner-approved policy.

(4) Assemble untouched PCM, cue and pause frames in script order. Publish stable utterance IDs and `start <= speechEnd <= cueEnd <= end` as integer sample positions: define `speechEnd` as the **provider block end including padding**, not last audible speech; record alignment granularity/provenance and revision/audio identity. Batch offsets are exact frame sums. A grouped block can truthfully carry block-level timing only; never assign its internal utterance IDs guessed positions. (5) Store audio and timeline together for one immutable revision and atomically activate only after all blocks, links and metadata pass; on failure or unknown outcome retain the previous playable revision, stop without retry, and expose the issue. This design supports conventional and MAI voices without requiring metadata, while still allowing a later separately validated bookmark optimization.

**Validation before adoption:** synthetic 24 kHz PCM tests must cover grouped IDs and unsupported timing, batch offsets, cue placement, adaptive answer links and deterministic calculations across batches, absent inputs, revision/audio mismatch and atomic failure; compare planned request counts/limits against current fragments. Assess sound and transitions using independently annotated samples and separately authorized Preview renders; verify real long-lesson reliability, SDK Workflow compatibility if used, and owner listening. Do not auto-rerender old episodes or deploy/promote as a consequence of this research.

### Execution and review protocol (historical; do not repeat)

1. The following is the original pre-run procedure, retained for context, not permission to repeat the experiment. A further attempt requires fresh exact authorization. The owner approved the local exception to the episode-bound rule. The fingerprint is not proof of consent. Do not create a custom domain: Microsoft states that enabling one is [irreversible](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-services-private-link#create-a-custom-domain-name).
2. Offline preflight: `npm ci --prefix experiments\full-context-synthesis --ignore-scripts`, `npm test --prefix experiments\full-context-synthesis`, then `node experiments\full-context-synthesis\harness.mjs plan`. Compare the nine request hashes, character budgets and overall fingerprint above. A changed fixture, SDK adapter or payload needs a fresh review and authorization.
3. After separate explicit authorization only, use the PowerShell commands below. The offline simulation checks sequential A→B→C, unchanged ordered payload hashes and request starts at least 3.5 seconds apart. Nine starts imply at least 28 seconds from first to last start, plus last-request and other overhead. The fixed local consumed marker blocks reuse from a different output directory on the same user profile, including after a failure. It is not a global lock across accounts, machines or the deployed renderer. Abort on any error, unexpected SDK submission, timeout or unknown outcome; investigate rather than repeat.
4. The harness writes randomized `sample-1`/`sample-2`/`sample-3` raw WAVs and annotation/rating templates under `listening`; the arm mapping and raw per-request timings are separate under `private`. Keep `private` unopened until blinded ratings are complete. Directory permissions are requested but Windows ACLs must be checked by the owner; choose a protected local location outside the repository. No provider text, SSML, credentials or signed URLs are logged.
5. Listen to the three `*-raw.wav` files immediately, blind, before any timestamp work. Rate naturalness, intelligibility, pronunciation, speaker/rate fidelity and transitions from 1–5; record completeness and notes on missing/extra speech and unwanted silence in a copy of `ratings.template.json`. Run `node experiments\full-context-synthesis\harness.mjs rate <directory> <ratings.json>`. Keep the mapping hidden for any subsequent blind assessment. The blinded `waveform.json` gives duration, peak, RMS, clipped-frame count and raw-provider quiet spans of at least four seconds using 20 ms windows and <1% peak. These are preliminary warnings, not evidence of speech boundaries, completeness or intelligibility.
6. Separately, independently annotate each raw sample's seven audible starts and ends in integer 24 kHz frames, using the template's utterance IDs. Do not consult SDK markers; record uncertainty. Run `node experiments\full-context-synthesis\harness.mjs finalize <directory> <annotations.json>`. This creates blinded `*-ready.wav` samples with local cues/pauses at the arm-specific boundaries above. Listen separately for pause and cue placement, cut phonemes and provider tails. If a marker fails the threshold, the harness stops instead of guessing; review the raw sample and markers after blind evaluation, and do not rerender. Then inspect the private mapping, `measurements.json` and `timing.json`. Provider-call and arm elapsed times are recorded, as are A's clip boundaries and C's bookmark-derived duration estimates; bookmark offsets are not acoustic ground truth. Compare the saved per-boundary errors with annotation uncertainty and report maxima/median. Naturalness, completeness and intelligibility remain listening judgments.
7. N=1 per arm is exploratory, not proof of repeatability; random labels don't eliminate order effects during synthesis. A differs in request boundaries as intended; B and C differ in transport and timing availability, with manual versus SDK splice points. Another run, more voices, broader blocks or changed payloads requires a new exact authorization.

### Standalone authorization and PowerShell command (historical; do not repeat)

The owner approved an exception exclusively for this standalone experiment: do not create or reuse an episode, revision or render grant. Use the `azure-svetlana-listen-v3` voice configuration and keep all audio local. The deployed application's existing authorization and renderer are unchanged.

`run()` checks the exact plan fingerprint and explicit key-origin attestation, checks the pinned SDK adapter, and atomically creates and flushes a fixed marker in `%USERPROFILE%\.hibiki\full-context-synthesis` before any provider call. The marker contains the fixed resource ID, fingerprint, voice profile, nine-request budget and zero-retry policy, not the credential. The request loop also validates each approved body and enforces a maximum of nine sequential starts. An existing marker blocks reuse after failure, including with another output directory. Both the marker directory and output parent must resolve to Windows fixed drives; the harness checks drive type before consuming the marker. Verify Windows ACLs and ensure neither location is cloud-synced. The marker is not tamper-proof: deleting it, using a different user profile/machine, restoring an old profile or changing the code could bypass it. Never remove/reset it or attempt a second run without new authorization. `fsync` flushes the file, but sudden power loss and Windows filesystem guarantees are not proven.

The resource identity must be bound to the actual credential, not merely asserted in the grant. `.env.preview.local` contains no Speech key, region, resource-ID or Speech endpoint variables; it is for the local read-only database/storage preview, not evidence of the Speech target. No credential values were displayed. Regional endpoints accept resource keys but do not by themselves establish which resource issued the supplied key.

On 2026-12-11 the owner reported verifying resource JSON in Azure Portal: `/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts`, `westeurope`, `SpeechServices`, F0, provisioning `Succeeded`, public network enabled. Both reported endpoints are regional; no custom subdomain appears in the JSON. The owner reports the resource was historically connected to Preview, but its current Preview credential binding remains unverified. Azure CLI is unavailable here; this is owner-reported Portal evidence, not an independent tool check, and does not authorize synthesis.

The owner accepted **attestation**, not independent proof, of credential origin. Immediately before a separately authorized run, obtain the key directly from the verified resource's Azure Portal **Keys and Endpoint** page and enter it privately in the prompt below. Both REST and SDK use that same in-memory key with the fixed West Europe regional endpoint. A wrong key from another West Europe resource could pass authentication; Portal metadata alone does not verify the key or Preview binding. Microsoft documents [regional Speech key authentication](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech#authentication); its [Entra setup](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-configure-azure-ad-auth#configure-the-speech-resource-for-microsoft-entra-authentication) calls for a custom domain and role assignment.

**Historical command; this authorization was consumed. Do not run it again.** The original instructions specified an interactive PowerShell window with input recording disabled and a new output directory:

```powershell
$output = Join-Path $env:USERPROFILE 'hibiki-full-context-experiment'
$secureKey = Read-Host 'Speech key from the verified DEV resource' -AsSecureString
$bstr = [IntPtr]::Zero
try {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
  $env:AZURE_SPEECH_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  node experiments\full-context-synthesis\harness.mjs run $output c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77 I-ATTEST-KEY-ORIGIN-AND-AUTHORIZE-ONE-RUN
} finally {
  Remove-Item Env:\AZURE_SPEECH_KEY -ErrorAction SilentlyContinue
  if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $secureKey.Dispose()
}
```

The key is not written by the harness or placed in command arguments; it is temporarily present in the PowerShell and Node process environments/memory and may be accessible to privileged local processes. The console prompt hides typing, but cannot protect against screen capture, clipboard history or a compromised machine. `$output` must be a new directory on a fixed local drive, with an existing parent. Failures after marker creation consume the grant even if no provider request was sent. Local consumption cannot lock the deployed Preview renderer or other machines. Billing remains unverified.

## Decision and open questions

1. Owner review: approve, amend or reject the proposed #18 timing contract and decide whether its implementation should wait for the experiment. #19 depends on reliable revision-bound timing; #21 additionally needs measured answer duration.
2. Before any further experiment, verify quota visibility, private-file ACLs and resource idleness; obtain separate explicit authorization. SDK bookmarks appeared in this local run; their acoustic accuracy and deployed Workflow compatibility remain unverified.
3. If markers or multi-voice behavior fail, retain REST fragmentation and either provide only truthful fragment-level timing or separately authorize a plan with more requests. Do not pretend grouped boundaries are exact.
