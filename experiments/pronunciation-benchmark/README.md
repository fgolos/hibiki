# Japanese pronunciation benchmark

Historical benchmark record: the owner completed the one-request listening evaluation. See [findings](../../docs/voice-research.md#issue-33-pronunciation-benchmark-and-owner-listening-2026-12-14). The following describes the benchmark at the time it was prepared, not the current renderer contract. No further isolated pronunciation benchmark is planned; the next listening test is a real DEV lesson using the normal rendering workflow.

This experiment for Issue #33 prepares an offline benchmark and a separately authorized one-shot DEV runner. It compares original Japanese kanji (A), whole-utterance `reading` overrides (B), and exact-span TTS `<sub>` aliases (C), plus paired Russian/Japanese and Russian-narration insertion examples. It does not change the persisted episode schema, production renderer, utterance IDs, bookmarks, adaptive recall timing, or existing plan fingerprints.

## Reproduce the plan

From the repository root, run:

```powershell
node experiments\pronunciation-benchmark\benchmark.mjs --live
```

The command serializes the 16 selected samples deterministically as one planned Speech SDK request. The live slice contains 22 voice elements, 32 bookmarks, 331 spoken UTF-16 code units, 3,430 SSML bytes, and an estimated 79.440 seconds of provider audio. This is a conservative planning estimate, not measured duration or an authorization to call the provider. The fixture and compiler enforce the SDK element, SSML-byte, and estimated-audio limits; the plan fingerprint and SSML SHA-256 are regenerated from the exact output.

The fixture pairs A/B/C for the same Japanese sentences: `間に合います` versus `駅と学校の間`, `人気があります` versus `人気がない場所`, particles は/へ/を, counters and dates. It also covers verbs and fixed expressions. The bilingual samples have matched Russian narration and the same Japanese vocabulary or particle within each separate/inline pair. No Cyrillic transliteration is used for Japanese speech.

## Interpreting the comparison

- `expectedReadings` are editorial listening targets only. They are not inferred by the compiler and are not evidence of what a voice actually said.
- `writtenParticles` records the Japanese orthographic forms. The C-arm `ttsAlias` values `わ`, `え`, and `お` are experimental spoken aliases for は, へ, and を; they do not replace the written text.
- `ttsAnnotations` are experiment-only SSML overrides, distinct from furigana/readings for display. Each annotation uses half-open UTF-16 offsets into the exact `text`, an exact `surface`, and a kana-only `ttsAlias`. Validation rejects stale surfaces, overlaps, invalid bounds, surrogate-pair splits, and unsafe aliases; serialization XML-escapes the surface and alias.
- No production annotation schema is proposed here. If pursued, the reading/display contract must be designed separately with Issue #20. Any persisted TTS range data must be revision-bound and checked against the exact source text so stale offsets fail closed. The effective annotation set must be included in the final plan fingerprint. A changed annotation or source text requires a newly prepared plan; it must not silently alter an existing revision.

## One-shot DEV run and listening artifacts

The isolated runner is [run-live.mjs](./run-live.mjs). It uses the approved benchmark identity pinned in code, `createSdkRequest()`, and the existing `renderSdkRequests()`/bookmark validation path. It does not call the episode renderer, change the episode schema, or access the database.

Read-only Azure Resource JSON for the fixed DEV Speech resource (management API `2024-10-01`) shows `westeurope`, a regional endpoint, and no `customSubDomainName`. The previously assumed custom hostname is not established by that metadata. The runner uses the existing SDK `fromSubscription()` regional path and obtains Key1 directly from Azure's management plane for the hardcoded DEV subscription, resource group and account. It requires exactly one available Azure PowerShell `AzureCloud` context for the pinned subscription and tenant; an environment-supplied key is ignored. A failed lookup, invalid result, wrong target or expired grant stops before synthesis. A local output directory may remain if key lookup fails.

The management lookup uses installed Windows PowerShell, `Az.Accounts` and `Az.CognitiveServices`, and requires an authenticated context visible to the child process plus permission to list keys on that resource. Portal sign-in alone does not establish a PowerShell context; process-only contexts in another shell are not inherited. Neither authentication nor permissions have been verified for this runner. Obtain separate owner approval before accessing the DEV key; do not enable context autosave or change permissions without approval. The key is passed through a local process pipe and held in memory, not deliberately logged or written to disk; privileged local users, diagnostic tools or crash dumps may still expose it. This verifies the key's management-plane source, not whether the existing Preview secret has the same value. The local process and its installed modules must be trusted.

Set `AZURE_SPEECH_RESOURCE_ID` to the fixed DEV resource ID and `AZURE_SPEECH_REGION` to `westeurope`; these values are consistency checks, not credential provenance. Never place keys in command history, files, source, or logs. See Microsoft's [regional endpoint guidance](https://learn.microsoft.com/en-us/azure/ai-services/cognitive-services-custom-subdomains) and [list keys API](https://learn.microsoft.com/en-us/rest/api/microsoftfoundry/accountmanagement/accounts/list-keys?view=rest-microsoftfoundry-accountmanagement-2025-06-01).

The local grant and phrase are accidental-execution safeguards only. They are not authenticated owner identity, a security boundary, or evidence of consent. Before running, obtain separate, current explicit owner approval in chat for DEV key access and for this exact fingerprint, SSML hash, profile, DEV resource/region, and one-request attempt. The `run` command asks for an additional exact phrase bound to those values before key lookup and consuming the local grant; typing it does not replace chat approval.

1. `node experiments\pronunciation-benchmark\run-live.mjs authorize` displays the sample count, profile, estimated duration, fingerprint, SSML hash and pinned DEV resource/region. It sends no request. Type the full displayed phrase to create a local grant bound to the exact fingerprint, SSML hash, profile, DEV resource/region, one request, zero retries and 32 bookmarks. The grant expires after 15 minutes.
2. After receiving both separate approvals, run `node experiments\pronunciation-benchmark\run-live.mjs run` and enter its exact run phrase. The runner looks up the DEV key, rechecks the grant, and consumes it and a local benchmark attempt marker before calling `renderSdkRequests([request], ...)`. Renderer errors are reported without provider details to avoid exposing credentials. It does not retry. Uncertain outcomes require stopping and owner review; another authorization is not proof of permission to retry.

The CLI uses a fixed local state root at `%USERPROFILE%\AppData\Local\Hibiki\pronunciation-benchmark\`; it does not accept a path override. Existing symlinks/junctions in state and output paths are rejected. The marker is only a local safeguard: deleting local state, using a different Windows profile, or restoring an older copy can permit another attempt. It does not provide global exactly-once enforcement.

On success, artifacts are written only under `%USERPROFILE%\AppData\Local\Hibiki\pronunciation-benchmark\listening\<timestamp>-<fingerprint>\`:

- `complete.wav`: the single validated request WAV.
- `samples\<sample-id>.wav`: 16 individual WAVs sliced from the matching validated bookmark-bounded PCM frames; no additional synthesis.
- `manifest.json`: exact plan identity, expected readings, sample labels and frame/tick boundaries.
- `index.html`: offline A/B/C comparison groups, original text, expected readings, individual players and listening-note fields. The page uses relative WAV paths for local opening and can download tab-separated listening notes as a local text file.

The historical preparation state above was superseded by the completed owner-approved DEV run and listening evaluation. The artifacts remain local; do not upload them, persist them to an episode, deploy, or regenerate existing episodes.

## Offline validation

Run the focused checks with:

```powershell
node --test test\pronunciation-benchmark.test.mjs
node --test test\pronunciation-benchmark-runner.test.mjs
```

The tests cover contextual readings, paired bilingual semantics, metadata isolation, deterministic one-request planning, bookmark mapping, SDK limits, exact UTF-16 spans, Unicode boundaries, XML escaping, authorization scope/expiry/consumption, mocked one-submission synthesis, validated sample extraction and local listening-page output. They make no network call. The fixture is a test asset, not a lesson or production episode.
