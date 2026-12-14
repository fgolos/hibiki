# Japanese pronunciation benchmark

This is an offline-only experiment for Issue #33. It compares original Japanese kanji (A), whole-utterance `reading` overrides (B), and exact-span TTS `<sub>` aliases (C), plus paired Russian/Japanese and Russian-narration insertion examples. It does not change the persisted episode schema, production renderer, utterance IDs, bookmarks, adaptive recall timing, or existing plan fingerprints.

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

The isolated runner is [run-live.mjs](./run-live.mjs). It uses the approved benchmark identity pinned in code, `createSdkRequest()`, and the existing `renderSdkRequests()`/bookmark validation path. It does not call the episode renderer, change the episode schema, access the database, or load credentials from files. The SDK key must already be in the local process environment; the runner never prints or writes it.

The runner pins both the Speech SDK endpoint (`https://fg-speech-service-hypertts.cognitiveservices.azure.com/`) and the expected DEV resource ID/West Europe region. It uses `SpeechConfig.fromEndpoint()` with that resource-specific host, not the region-only `fromSubscription()` endpoint; a key for another Speech resource must not authenticate against the pinned DEV host. The owner has not verified the host against the live Azure resource metadata, so this binding is not live-validated. If the custom subdomain is unavailable or the key is not for that resource, the SDK call must fail; the attempt is still consumed and must not be retried. The `AZURE_SPEECH_RESOURCE_ID` and region environment values are consistency checks, not proof of key ownership. Supply `AZURE_SPEECH_KEY` only through the owner's authorized local secret mechanism. Do not put keys in command history, files, source, or logs.

The local grant and phrase are accidental-execution safeguards only. They are not authenticated owner identity, a security boundary, or evidence of consent. Before running, obtain a separate, current explicit owner approval in chat for this exact fingerprint, SSML hash, profile, DEV endpoint, and one-request attempt. The `run` command asks for an additional exact phrase bound to those values immediately before consuming the local grant; typing it does not replace chat approval.

1. `node experiments\pronunciation-benchmark\run-live.mjs authorize` displays the sample count, profile, estimated duration, fingerprint, SSML hash and pinned endpoint. It sends no request. Type the full displayed phrase to create a local grant bound to the exact fingerprint, SSML hash, profile, DEV resource/region, one request, zero retries and 32 bookmarks. The grant expires after 15 minutes.
2. After receiving the separate chat approval, run `node experiments\pronunciation-benchmark\run-live.mjs run` and enter its exact run phrase. The runner consumes the grant and a local benchmark attempt marker before calling `renderSdkRequests([request], ...)`. It does not retry. Uncertain outcomes require stopping and owner review; another authorization is not proof of permission to retry.

The CLI uses a fixed local state root at `%USERPROFILE%\AppData\Local\Hibiki\pronunciation-benchmark\`; it does not accept a path override. Existing symlinks/junctions in state and output paths are rejected. The marker is only a local safeguard: deleting local state, using a different Windows profile, or restoring an older copy can permit another attempt. It does not provide global exactly-once enforcement.

On success, artifacts are written only under `%USERPROFILE%\AppData\Local\Hibiki\pronunciation-benchmark\listening\<timestamp>-<fingerprint>\`:

- `complete.wav`: the single validated request WAV.
- `samples\<sample-id>.wav`: 16 individual WAVs sliced from the matching validated bookmark-bounded PCM frames; no additional synthesis.
- `manifest.json`: exact plan identity, expected readings, sample labels and frame/tick boundaries.
- `index.html`: offline A/B/C comparison groups, original text, expected readings, individual players and listening-note fields. The page uses relative WAV paths for local opening and can download tab-separated listening notes as a local text file.

The runner and artifacts are prepared, but **no authorization has been created and no Azure request has been sent**. Opening the generated page under `file://` in a real Windows browser has not yet been verified. After producing the artifacts, keep them local; do not upload, persist them to an episode, deploy, or regenerate existing episodes.

## Offline validation

Run the focused checks with:

```powershell
node --test test\pronunciation-benchmark.test.mjs
node --test test\pronunciation-benchmark-runner.test.mjs
```

The tests cover contextual readings, paired bilingual semantics, metadata isolation, deterministic one-request planning, bookmark mapping, SDK limits, exact UTF-16 spans, Unicode boundaries, XML escaping, authorization scope/expiry/consumption, mocked one-submission synthesis, validated sample extraction and local listening-page output. They make no network call. The fixture is a test asset, not a lesson or production episode.
