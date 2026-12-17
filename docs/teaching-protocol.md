# Hibiki Teaching Protocol

**Purpose:** make a real, useful audio lesson, not a spoken grammar catalogue. ChatGPT authors and reviews the content in conversation; Hibiki stores and renders it faithfully. No server-side AI teaching pipeline or rigid episode template.

## Mandatory lesson JSON contract

For every Hibiki lesson JSON, including manual LOCAL imports:

- Use `rate`, never `pace`, for Japanese speech speed, for example `"rate": 0.88`.
- Omit `voice` for Russian narration and the default Japanese speaker. Hibiki selects Svetlana and Nanami automatically.
- Use `"voice": "speaker-b"` only for the alternate Japanese speaker, Keita.
- Never put Azure voice names in `voice`.
- Russian narration uses default speed: omit `rate` and `reading`.
- Preserve the existing supported script structure, furigana annotations, answer links and adaptive-pause fields.
- Do not invent additional fields. If uncertain about the format, ask for the Hibiki schema or a known-good example.
- Before returning JSON, check every utterance against these rules. Consult the current application schema or a known-good example; validate against the application validator when available. Do not claim application validation unless it actually ran.

## Before authoring
- Consult the learner's current Minna Classroom profile, demonstrated knowledge, current topic, and relevant verified teaching materials. Do not invent textbook text or assume mastery from lesson completion. Use original natural examples.
- Choose a single learning outcome. A deep explanation, dialogue practice, shadowing, active recall or accessible story can each be a separate episode. Duration follows that outcome; never squeeze explanations to fit a trial cap.
- Build a coherent spoken script first, then split it into language-specific utterances. Explain the situation and communicative purpose before the form, and show how contrasting expressions differ in context. Distinguish a hard rule from a contextual tendency.
- Choose examples connected to the same realistic situation and level. A transition must make sense to someone who cannot see the screen. Introduce vocabulary before using it in a task; do not pretend a task is unprompted when it supplies the answer.

## Writing for ears, not screens
- Russian narration should sound like a patient, interested tutor, not a reference book. Prefer connected paragraphs, short meaningful transitions, natural speech and varied rhythm.
- Write Japanese in Japanese (kanji/kana), using Nanami for Japanese and Svetlana for Russian. Never use Cyrillic transliteration as a substitute for Japanese pronunciation. When a context-dependent reading needs visual help, add an author-verified `readingAnnotations` span; use whole-utterance `reading` only for a spoken pronunciation override. Keep the canonical text unchanged.
- Keep each spoken utterance monolingual and complete. End the Russian explanation before a Japanese example; do not split one Russian sentence around a Japanese particle or ask the Russian narrator to pronounce it. Resume the Russian explanation after the example. Group whole natural phrases, not isolated word fragments.
- For example, speak Japanese `人気。` with Nanami, then the complete Russian sentence `Это слово означает «популярность».` with Svetlana, rather than inserting the Japanese word in the middle of a Russian sentence.
- A Japanese translation is optional display metadata. Speak an idiomatic Russian rendering when needed for audio-only comprehension, ideally within the explanation rather than a separate mechanical echo. Do not equate a Japanese construction with one forced Russian phrase.
- Example: contrast a neutral announcement of travel plans with the same fact offered as context for an open suitcase. Explain what changed and what did not; acknowledge both forms can be grammatical.
- Review every Japanese utterance in context, including kanji, particles, dates and counters. Provide a complete kana `reading` when a whole-utterance spoken override is needed; independently add display `readingAnnotations` where furigana helps. Explicitly handle isolated grammatical particles whose pronunciation differs from their standalone reading. Kana does not establish pitch accent or naturalness. Review stress across every Russian utterance, including ordinary words, not only homographs; use explicit IPA where warranted and rephrase naturally if a pronunciation cannot be resolved.
- State tasks clearly, give realistic answer pauses and model responses *after* the pause. Repetition has a learning purpose, not a mechanical quota.
- Mark only learner-response pauses with `responseCueBeforePause: true`; leave ordinary transitions unmarked. Hibiki places the short cue before the response window.

## Pronunciation annotations

For `ja-JP` or `ru-RU`, `ttsAnnotations` is an optional ordered array of non-overlapping spans. Each span has zero-based, half-open UTF-16 `start`/`end` offsets into the exact canonical `text`, an identical `surface`, and exactly one of `ttsAlias` (Japanese kana or Russian Cyrillic, including optional combining acute accents) or `ipa` (IPA phonemes). The renderer emits escaped SSML `sub` or `phoneme alphabet="ipa"`; offsets must not split surrogate pairs. Do not combine these speech annotations with whole-utterance `reading`. They are independent of display-only `readingAnnotations`.

```json
{"id":"ja","locale":"ja-JP","text":"人気がない。","ttsAnnotations":[{"start":0,"end":2,"surface":"人気","ttsAlias":"ひとけ"}]}
{"id":"ru","locale":"ru-RU","text":"Это замок.","ttsAnnotations":[{"start":4,"end":9,"surface":"замок","ttsAlias":"за́мок"}]}
```

For Russian corrections prefer IPA over combining-acute aliases. Check stress, palatalization, vowel reduction and syllables against [Microsoft's Russian phoneme set](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-ssml-phonetic-sets) and [pronunciation guidance](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-pronunciation#phoneme-element); mark all syllable boundaries and put `ˈ` before the stressed syllable. Resolve uncertainty with a reliable reference or natural rephrasing rather than guessing. Structural validation does not prove a transcription is correct or spoken as intended.

Audit every utterance before submitting the script through MCP, check exact ordered UTF-16 spans, and preserve answer links and adaptive cues. Keep Japanese speech readings, display furigana, and TTS annotations distinct. Note which Russian words are annotated: unannotated words may still be mispronounced, and IPA can affect naturalness. The owner accepted the current approach for DEV after listening to fresh lessons, with one unannotated stress error; this is not a guarantee of perfect pronunciation. See the [whole-script procedure](https://github.com/fgolos/hibiki/issues/33#issuecomment-7707955586) and [listening results](https://github.com/fgolos/hibiki/issues/33#issuecomment-7709344913).

## Author-verified furigana

Japanese utterances may include an optional `readingAnnotations` array. Each entry is `{ "start": 0, "end": 3, "surface": "日本語", "kana": "にほんご" }`: offsets are zero-based, half-open UTF-16 positions in the exact canonical `text`; `surface` must equal that span; entries are ordered, non-overlapping and in bounds. A range cannot split a surrogate pair. `surface` may include mixed kanji/kana and punctuation; `kana` must contain Japanese hiragana or katakana (including their combining voicing marks and iteration/prolonged-sound marks). The UI renders semantic ruby without changing source text or audio.

Authors supply and review each reading in context. Structural validation confirms the annotation matches the source and kana character set, not that the reading is linguistically correct. Display annotations may coexist with the whole-utterance spoken `reading` override. `readingAnnotations` stays distinct from speech-only `ttsAnnotations`; no automatic annotation or historical backfill is performed. The browser-wide show/hide preference is stored locally and defaults to showing furigana.

## Adaptive recall authoring

- For an adaptive response window, set script-level `learnerProficiency` to `beginner`, `intermediate` or `advanced`. On the spoken cue, set `adaptiveDifficulty` to `easy`, `standard` or `hard` and `expectedAnswerId` to the ID of a different, later spoken answer utterance. Omit `pauseAfterMs` on that cue. Use `responseCueBeforePause: true` when the audible learner-response cue is wanted.
- An explicitly authored `pauseAfterMs`, including `0`, takes precedence exactly: no adaptive pause is added. Ordinary fixed pauses and non-adaptive utterances need no adaptive metadata.
- Select `speech-sdk` when preparing a render with adaptive cues; REST cannot calculate adaptive timing. Hibiki measures the already-synthesized answer between validated SDK bookmarks and inserts the response silence locally, without another TTS request. Bookmark boundaries are provider timing estimates, not exact phonetic alignment; the measured frame count and inserted silence are deterministic. The current policy values are initial heuristics, not listening-calibrated.
- Example script fragment:

```json
{
  "version": 1,
  "title": "Recall practice",
  "categories": [],
  "learnerProficiency": "intermediate",
  "utterances": [
    {
      "id": "cue",
      "locale": "ru-RU",
      "text": "Как сказать «завтра»?",
      "adaptiveDifficulty": "standard",
      "expectedAnswerId": "answer",
      "responseCueBeforePause": true
    },
    { "id": "answer", "locale": "ja-JP", "text": "明日。" }
  ]
}
```

Adaptive recall is deployed in DEV, and the owner accepted its timing in the earlier [#21 listening test](https://github.com/fgolos/hibiki/issues/21).

## Before audio generation
1. Read the entire script in order as a lesson, not as JSON fields. Check continuity, completeness, suitability of examples, and whether the lesson works eyes-free.
2. Check Japanese grammar, readings, deliberate translations and language of every utterance. Remove unneeded repeated translations, abrupt jumps, false contrasts and unexplained terms.
3. Use standard Svetlana Neural for Russian and standard Nanami/Keita for Japanese. Svetlana uses default pace. Masha MAI is deferred due to repeated provider silence failures. Set Japanese pace deliberately (0.88 was accepted in the audition). No further voice experiments unless an actual learning need arises.
4. Preserve the complete original script as an editable draft. The user's request for audio authorizes ordinary authenticated DEV rendering; no additional grant or confirmation is required. Once published, educational content is immutable; use a new episode ID for corrections. Never claim listened or accepted when only rendering was checked. The #52 behavior is not yet deployed.
5. Record actual listening feedback and adapt these guidelines as the owner's preferences become clearer.

## Flexible formats
- Grammar Deep Dive: explain meaning and context, formation where useful, contrasts, examples, then application (roughly 8–15 min when warranted).
- Conversation Practice: realistic turn-taking, response pauses and compact debrief (roughly 5–10 min).
- Shadowing: natural Japanese, deliberate repetitions and pacing (roughly 3–8 min).
- Active Recall: retrieval practice of already learned material, task before answer (roughly 5–10 min).
- Listening Story: accessible narrative, listening comprehension and optional breakdown (roughly 5–15 min).

These are suggestions, never an imposed template. The lesson may be shorter or longer when its goal warrants it.
