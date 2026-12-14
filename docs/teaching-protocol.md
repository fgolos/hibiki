# Hibiki Teaching Protocol

**Purpose:** make a real, useful audio lesson, not a spoken grammar catalogue. ChatGPT authors and reviews the content in conversation; Hibiki stores and renders it faithfully. No server-side AI teaching pipeline or rigid episode template.

## Before authoring
- Consult the learner's current Minna Classroom profile, demonstrated knowledge, current topic, and relevant verified teaching materials. Do not invent textbook text or assume mastery from lesson completion. Use original natural examples.
- Choose a single learning outcome. A deep explanation, dialogue practice, shadowing, active recall or accessible story can each be a separate episode. Duration follows that outcome; never squeeze explanations to fit a trial cap.
- Build a coherent spoken script first, then split it into language-specific utterances. Explain the situation and communicative purpose before the form, and show how contrasting expressions differ in context. Distinguish a hard rule from a contextual tendency.
- Choose examples connected to the same realistic situation and level. A transition must make sense to someone who cannot see the screen. Introduce vocabulary before using it in a task; do not pretend a task is unprompted when it supplies the answer.

## Writing for ears, not screens
- Russian narration should sound like a patient, interested tutor, not a reference book. Prefer connected paragraphs, short meaningful transitions, natural speech and varied rhythm.
- Write Japanese in Japanese (kanji/kana), using Nanami for Japanese and Svetlana for Russian. Never use Cyrillic transliteration as a substitute for Japanese pronunciation. When a context-dependent reading needs help, annotate the relevant span or use the existing whole-utterance `reading` override. Keep the canonical text unchanged.
- Keep each spoken utterance monolingual and complete. End the Russian explanation before a Japanese example; do not split one Russian sentence around a Japanese particle or ask the Russian narrator to pronounce it. Resume the Russian explanation after the example. Group whole natural phrases, not isolated word fragments.
- For example, speak Japanese `人気。` with Nanami, then the complete Russian sentence `Это слово означает «популярность».` with Svetlana, rather than inserting the Japanese word in the middle of a Russian sentence.
- A Japanese translation is optional display metadata. Speak an idiomatic Russian rendering when needed for audio-only comprehension, ideally within the explanation rather than a separate mechanical echo. Do not equate a Japanese construction with one forced Russian phrase.
- Example: contrast a neutral announcement of travel plans with the same fact offered as context for an open suitcase. Explain what changed and what did not; acknowledge both forms can be grammatical.
- Verify context-specific kanji, dates, counters and vocabulary readings; annotate only spans needing correction. Explicitly annotate isolated grammatical particles when their grammatical pronunciation differs from their standalone reading (e.g. `は` → `わ`). Verify Russian lexical stress and annotate targeted homographs when needed; rephrase naturally when appropriate. Combining-acute aliases and IPA with Svetlana remain unverified by listening. Do not claim pitch accent or pronunciation validation from text alone.
- State tasks clearly, give realistic answer pauses and model responses *after* the pause. Repetition has a learning purpose, not a mechanical quota.
- Mark only learner-response pauses with `responseCueBeforePause: true`; leave ordinary transitions unmarked. Hibiki places the short cue before the response window.

## Pronunciation annotations

For `ja-JP` or `ru-RU`, `ttsAnnotations` is an optional ordered array of non-overlapping spans. Each span has zero-based, half-open UTF-16 `start`/`end` offsets into the exact canonical `text`, an identical `surface`, and exactly one of `ttsAlias` (Japanese kana or Russian Cyrillic, including optional combining acute accents) or `ipa` (IPA phonemes). The renderer emits escaped SSML `sub` or `phoneme alphabet="ipa"`; offsets must not split surrogate pairs. Do not combine annotations with whole-utterance `reading`. These fields control speech only, not the future furigana display in [#20](https://github.com/fgolos/hibiki/issues/20).

```json
{"id":"ja","locale":"ja-JP","text":"人気がない。","ttsAnnotations":[{"start":0,"end":2,"surface":"人気","ttsAlias":"ひとけ"}]}
{"id":"ru","locale":"ru-RU","text":"Это замок.","ttsAnnotations":[{"start":4,"end":9,"surface":"замок","ttsAlias":"за́мок"}]}
```

Russian IPA may include primary stress `ˈ`, as documented in [Microsoft's locale phoneme tables](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-ssml-phonetic-sets). Microsoft says to mark all syllable boundaries when placing IPA stress before the stressed syllable; otherwise stress can fall on the preceding syllable. Check the [pronunciation guidance](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-synthesis-markup-pronunciation#phoneme-element) and locale phone set when authoring. Structural validation does not prove a transcription is linguistically correct, supported by a particular voice or pronounced as intended. Listen to the next real lesson, including several Russian stress corrections (both IPA and combining-acute aliases), before treating either as effective with Svetlana.

For the next real DEV lesson, consider a level-appropriate outing near a station: contrast a popular shop (`人気`, にんき) with a deserted station (`人気`, ひとけ), and include an isolated grammatical `は` with `わ` and a date or counter if useful to the lesson. Include natural Russian contexts for several stress contrasts, such as `за́мок` (castle), `мука́` (flour) and `плачу́` (I pay); use both IPA and combining-acute aliases, checking IPA and syllable boundaries against Microsoft's Russian phone set. Choose the exact content in conversation with the learner rather than forcing these words into an unnatural lesson. Prepare the normal DEV render plan, obtain one owner confirmation for one paid attempt, and listen for accuracy and naturalness.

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

The implementation is under review in [#32](https://github.com/fgolos/hibiki/pull/32); do not assume it is deployed. Owner listening acceptance needs a separately approved exact Preview plan and render.

## Before audio generation
1. Read the entire script in order as a lesson, not as JSON fields. Check continuity, completeness, suitability of examples, and whether the lesson works eyes-free.
2. Check Japanese grammar, readings, deliberate translations and language of every utterance. Remove unneeded repeated translations, abrupt jumps, false contrasts and unexplained terms.
3. Use standard Svetlana Neural for Russian and standard Nanami/Keita for Japanese. Svetlana uses default pace. Masha MAI is deferred due to repeated provider silence failures. Set Japanese pace deliberately (0.88 was accepted in the audition). No further voice experiments unless an actual learning need arises.
4. Preserve the complete original script as a versioned draft. Paid synthesis only for an approved bounded revision. Do not replace playable audio until the new version is ready. Never claim listened or accepted when only rendering was checked.
5. Record actual listening feedback and adapt these guidelines as the owner's preferences become clearer.

## Flexible formats
- Grammar Deep Dive: explain meaning and context, formation where useful, contrasts, examples, then application (roughly 8–15 min when warranted).
- Conversation Practice: realistic turn-taking, response pauses and compact debrief (roughly 5–10 min).
- Shadowing: natural Japanese, deliberate repetitions and pacing (roughly 3–8 min).
- Active Recall: retrieval practice of already learned material, task before answer (roughly 5–10 min).
- Listening Story: accessible narrative, listening comprehension and optional breakdown (roughly 5–15 min).

These are suggestions, never an imposed template. The lesson may be shorter or longer when its goal warrants it.
