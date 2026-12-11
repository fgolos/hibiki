// Hibiki's first input contract. No AI, dependencies or provider-specific SSML.
// Validation is structural; pedagogical/linguistic review happens in ChatGPT.
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const bounded = (v, low, high) => typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high;

export function validateScript(s) {
  const errors = [];
  if (!object(s)) return ['script must be an object'];
  if (s.version !== 1) errors.push('version must be 1');
  if (!text(s.title, 160)) errors.push('title required (max 160 characters)');
  if (s.description !== undefined && !text(s.description, 2000)) errors.push('invalid description');
  if (!Array.isArray(s.categories) || s.categories.length > 12 || s.categories.some(c => !text(c, 80))) errors.push('categories must contain at most 12 nonempty strings');
  if (!Array.isArray(s.utterances) || s.utterances.length < 1 || s.utterances.length > 200) return [...errors, 'utterances must contain 1–200 rows'];
  const seen = new Set();
  const answerLinks = [];
  let characters = 0;
  for (const [i, u] of s.utterances.entries()) {
    const path = 'utterances[' + i + ']';
    if (!object(u)) { errors.push(path + ' must be an object'); continue; }
    if (typeof u.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(u.id) || seen.has(u.id)) errors.push(path + '.id invalid or duplicate');
    seen.add(u.id);
    if (!['ja-JP', 'ru-RU', 'en-US'].includes(u.locale)) errors.push(path + '.locale unsupported');
    if (!text(u.text, 2000)) errors.push(path + '.text required (max 2000 characters)');
    if (typeof u.text === 'string') characters += u.text.length;
    if (u.reading !== undefined && (u.locale !== 'ja-JP' || !text(u.reading, 2000))) errors.push(path + '.reading invalid');
    if (u.translation !== undefined && !text(u.translation, 2000)) errors.push(path + '.translation invalid');
    if (u.voice !== undefined && !text(u.voice, 64)) errors.push(path + '.voice invalid');
    if (u.rate !== undefined && !bounded(u.rate, 0.5, 1.5)) errors.push(path + '.rate outside 0.5–1.5');
    if (u.pauseAfterMs !== undefined && (!Number.isInteger(u.pauseAfterMs) || !bounded(u.pauseAfterMs, 0, 30000))) errors.push(path + '.pauseAfterMs outside 0–30000');
    if (u.responseCueBeforePause !== undefined && typeof u.responseCueBeforePause !== 'boolean') errors.push(path + '.responseCueBeforePause must be boolean');
    if (u.responseCueBeforePause === true && (!Number.isInteger(u.pauseAfterMs) || u.pauseAfterMs <= 0)) errors.push(path + '.responseCueBeforePause requires a positive pauseAfterMs');
    if (u.expectedAnswerId !== undefined) {
      if (typeof u.expectedAnswerId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(u.expectedAnswerId))
        errors.push(path + '.expectedAnswerId invalid');
      else answerLinks.push([u.id,u.expectedAnswerId,path]);
    }
  }
  for (const [cueId,answerId,path] of answerLinks)
    if (cueId === answerId || !seen.has(answerId)) errors.push(path + '.expectedAnswerId must reference a different utterance in this script');
  if (characters > 30000) errors.push('script exceeds 30000 text characters');
  return errors;
}
