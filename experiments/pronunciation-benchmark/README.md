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

## Live review gate and audio navigation

No live TTS runner is provided or authorized by this benchmark. In particular, `createSdkRequest()` only adapts the offline plan into stable utterance IDs and sample bookmark mappings; it does not enforce an owner grant. Do not call the low-level SDK renderer interactively or treat this fixture as an approved render plan.

After separate owner approval of the exact fingerprint, profile, and DEV attempt, a dedicated one-shot harness may call `createSdkRequest(fixture, { sampleIds: fixture.liveSampleIds })` and pass the result as the sole item to `renderSdkRequests([request], ...)`. That harness must enforce the exact one-use owner grant before invoking the SDK helper, use only the authorized Preview/DEV Speech resource, and bind the grant to the reviewed benchmark plan. The existing renderer requires one request, does not retry, validates bookmark events, and assembles the WAV. The validated `timelines[0].segments` carry each utterance ID and its provider ticks and frame boundaries; combine those with `request.bookmarkMap` to write the sample index. Keep the WAV and index local; do not upload, persist to an episode, or deploy without separate approval. This harness, grant, and live run do not exist yet.

## Offline validation

Run the focused checks with:

```powershell
node --test test\pronunciation-benchmark.test.mjs
```

The tests cover contextual readings, paired bilingual semantics, metadata isolation, deterministic one-request planning, bookmark mapping, SDK limits, exact UTF-16 spans, Unicode boundaries, XML escaping, and invalid input. The fixture is a test asset, not a lesson or production episode.
