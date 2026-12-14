# Hibiki Teaching Protocol

**Purpose:** make a real, useful audio lesson, not a spoken grammar catalogue. ChatGPT authors and reviews the content in conversation; Hibiki stores and renders it faithfully. No server-side AI teaching pipeline or rigid episode template.

## Before authoring
- Consult the learner's current Minna Classroom profile, demonstrated knowledge, current topic, and relevant verified teaching materials. Do not invent textbook text or assume mastery from lesson completion. Use original natural examples.
- Choose a single learning outcome. A deep explanation, dialogue practice, shadowing, active recall or accessible story can each be a separate episode. Duration follows that outcome; never squeeze explanations to fit a trial cap.
- Build a coherent spoken script first, then split it into language-specific utterances. Explain the situation and communicative purpose before the form, and show how contrasting expressions differ in context. Distinguish a hard rule from a contextual tendency.
- Choose examples connected to the same realistic situation and level. A transition must make sense to someone who cannot see the screen. Introduce vocabulary before using it in a task; do not pretend a task is unprompted when it supplies the answer.

## Writing for ears, not screens
- Russian narration should sound like a patient, interested tutor, not a reference book. Prefer connected paragraphs, short meaningful transitions, natural speech and varied rhythm.
- Write Japanese in Japanese (kanji/kana), and pronounce it with a Japanese native-language voice. Never transliterate Japanese vocabulary, kanji readings or particles into Cyrillic as a pronunciation mechanism or workaround for Russian TTS. If a context-dependent reading needs help, use a verified Japanese `reading` override where the current script supports it, or use a separate Japanese utterance; do not respell the word to mimic Russian phonetics. Explain terms in Russian, then use short Japanese utterances for the actual forms. Keep interruptions between these parts small.
- Keep each spoken utterance monolingual and complete. End the Russian explanation before a Japanese example; do not split one Russian sentence around a Japanese particle or ask the Russian narrator to pronounce it. Resume the Russian explanation after the example. Group whole natural phrases, not isolated word fragments.
- A Japanese translation is optional display metadata. Speak an idiomatic Russian rendering when needed for audio-only comprehension, ideally within the explanation rather than a separate mechanical echo. Do not equate a Japanese construction with one forced Russian phrase.
- Example: contrast a neutral announcement of travel plans with the same fact offered as context for an open suitcase. Explain what changed and what did not; acknowledge both forms can be grammatical.
- Verify context-specific kanji readings; use a reading override only if necessary. Verify Russian lexical stress (e.g. е́ду vs еду́) and prefer natural unambiguous rephrasing if an engine misreads a word. Do not claim pitch accent or pronunciation validation from text alone.
- State tasks clearly, give realistic answer pauses and model responses *after* the pause. Repetition has a learning purpose, not a mechanical quota.
- Mark only learner-response pauses with `responseCueBeforePause: true`; leave ordinary transitions unmarked. Hibiki places the short cue before the response window.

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
