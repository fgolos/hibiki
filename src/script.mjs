// Hibiki's first input contract. No AI, dependencies or provider-specific SSML.
// Validation is structural; pedagogical/linguistic review happens in ChatGPT.
import { ADAPTIVE_DIFFICULTIES, RECALL_PROFICIENCIES, isAdaptiveRecallCue } from './adaptive-recall.mjs';

const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const bounded = (v, low, high) => typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high;
const splitsSurrogatePair = (value, offset) => offset > 0 && offset < value.length &&
  /[\uD800-\uDBFF]/.test(value[offset - 1]) && /[\uDC00-\uDFFF]/.test(value[offset]);

export function validateTtsAnnotations(u, path = 'utterance') {
  const errors = [], annotations = u.ttsAnnotations;
  if (annotations === undefined) return errors;
  if (!Array.isArray(annotations) || annotations.length < 1 || annotations.length > 100)
    return [path + '.ttsAnnotations must contain 1–100 annotations'];
  if (!['ja-JP', 'ru-RU'].includes(u.locale)) errors.push(path + '.ttsAnnotations require a supported speech locale');
  if (u.reading !== undefined) errors.push(path + '.ttsAnnotations cannot be combined with reading');
  if (typeof u.text !== 'string') return [...errors, path + '.ttsAnnotations require text'];
  let previousEnd = 0;
  for (const [i, a] of annotations.entries()) {
    const item = `${path}.ttsAnnotations[${i}]`;
    if (!object(a)) { errors.push(item + ' must be an object'); continue; }
    if (Object.keys(a).some(key => !['start', 'end', 'surface', 'ttsAlias', 'ipa'].includes(key)))
      errors.push(item + ' contains unknown fields');
    if (!Number.isInteger(a.start) || !Number.isInteger(a.end) || a.start < 0 || a.end <= a.start || a.end > u.text.length) {
      errors.push(item + ' range must be a nonempty in-bounds UTF-16 interval');
      continue;
    }
    if (splitsSurrogatePair(u.text, a.start) || splitsSurrogatePair(u.text, a.end)) errors.push(item + ' range splits a Unicode surrogate pair');
    if (a.start < previousEnd) errors.push(item + ' overlaps or precedes the previous annotation');
    previousEnd = a.end;
    if (typeof a.surface !== 'string' || a.surface !== u.text.slice(a.start, a.end) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(a.surface))
      errors.push(item + '.surface must match the text span and contain valid XML characters');
    if ((a.ttsAlias === undefined) === (a.ipa === undefined)) {
      errors.push(item + ' requires exactly one of ttsAlias or ipa');
    } else if (a.ttsAlias !== undefined) {
      const validAlias = u.locale === 'ja-JP'
        ? /^[\p{Script=Hiragana}\p{Script=Katakana}ー・ゝゞ]+$/u
        : /^[\p{Script=Cyrillic}\u0301 \-]+$/u;
      if (!text(a.ttsAlias, 200) || a.ttsAlias !== a.ttsAlias.trim() || !validAlias.test(a.ttsAlias))
        errors.push(item + '.ttsAlias must contain pronunciation text for the utterance locale');
    } else if (!text(a.ipa, 200) || a.ipa !== a.ipa.trim() ||
      !/^[\p{Script=Latin}\p{Script=Greek}\p{M}\p{Lm}ˈˌː‿. ]+$/u.test(a.ipa) ||
      !/[\p{Script=Latin}\p{Script=Greek}]/u.test(a.ipa)) {
      errors.push(item + '.ipa must contain IPA symbols');
    }
  }
  return errors;
}

export function validateReadingAnnotations(u, path = 'utterance') {
  const errors = [], annotations = u.readingAnnotations;
  if (annotations === undefined) return errors;
  if (!Array.isArray(annotations) || annotations.length < 1 || annotations.length > 100)
    return [path + '.readingAnnotations must contain 1–100 annotations'];
  if (u.locale !== 'ja-JP') errors.push(path + '.readingAnnotations require ja-JP');
  if (u.reading !== undefined) errors.push(path + '.readingAnnotations cannot be combined with reading');
  if (typeof u.text !== 'string') return [...errors, path + '.readingAnnotations require text'];
  const validKana = /^[\p{Script=Hiragana}\p{Script=Katakana}\u3099\u309Aーゝゞヽヾ]+$/u;
  let previousEnd = 0;
  for (const [i, a] of annotations.entries()) {
    const item = `${path}.readingAnnotations[${i}]`;
    if (!object(a)) { errors.push(item + ' must be an object'); continue; }
    if (Object.keys(a).some(key => !['start', 'end', 'surface', 'kana'].includes(key)))
      errors.push(item + ' contains unknown fields');
    if (!Number.isInteger(a.start) || !Number.isInteger(a.end) || a.start < 0 || a.end <= a.start || a.end > u.text.length) {
      errors.push(item + ' range must be a nonempty in-bounds UTF-16 interval');
      continue;
    }
    if (splitsSurrogatePair(u.text, a.start) || splitsSurrogatePair(u.text, a.end))
      errors.push(item + ' range splits a Unicode surrogate pair');
    if (a.start < previousEnd) errors.push(item + ' overlaps or precedes the previous annotation');
    previousEnd = a.end;
    if (typeof a.surface !== 'string' || a.surface !== u.text.slice(a.start, a.end))
      errors.push(item + '.surface must match the text span');
    if (!text(a.kana, 200) || a.kana !== a.kana.trim() || !validKana.test(a.kana) ||
      !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(a.kana))
      errors.push(item + '.kana must contain Japanese kana');
  }
  return errors;
}

export function validateScript(s) {
  const errors = [];
  if (!object(s)) return ['script must be an object'];
  if (s.version !== 1) errors.push('version must be 1');
  if (!text(s.title, 160)) errors.push('title required (max 160 characters)');
  if (s.description !== undefined && !text(s.description, 2000)) errors.push('invalid description');
  if (!Array.isArray(s.categories) || s.categories.length > 12 || s.categories.some(c => !text(c, 80))) errors.push('categories must contain at most 12 nonempty strings');
  if (s.learnerProficiency !== undefined && !RECALL_PROFICIENCIES.includes(s.learnerProficiency))
    errors.push('learnerProficiency must be beginner, intermediate or advanced');
  if (!Array.isArray(s.utterances) || s.utterances.length < 1 || s.utterances.length > 200) return [...errors, 'utterances must contain 1–200 rows'];
  const seen = new Set();
  const answerLinks = [];
  const adaptiveCues = [];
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
    errors.push(...validateReadingAnnotations(u, path));
    errors.push(...validateTtsAnnotations(u, path));
    if (u.translation !== undefined && !text(u.translation, 2000)) errors.push(path + '.translation invalid');
    if (u.voice !== undefined && !text(u.voice, 64)) errors.push(path + '.voice invalid');
    if (u.rate !== undefined && !bounded(u.rate, 0.5, 1.5)) errors.push(path + '.rate outside 0.5–1.5');
    if (u.pauseAfterMs !== undefined && (!Number.isInteger(u.pauseAfterMs) || !bounded(u.pauseAfterMs, 0, 30000))) errors.push(path + '.pauseAfterMs outside 0–30000');
    if (u.responseCueBeforePause !== undefined && typeof u.responseCueBeforePause !== 'boolean') errors.push(path + '.responseCueBeforePause must be boolean');
    if (u.responseCueBeforePause === true && u.pauseAfterMs === undefined && u.adaptiveDifficulty === undefined)
      errors.push(path + '.responseCueBeforePause requires an authored or adaptive pause');
    if (u.adaptiveDifficulty !== undefined && !ADAPTIVE_DIFFICULTIES.includes(u.adaptiveDifficulty))
      errors.push(path + '.adaptiveDifficulty must be easy, standard or hard');
    if (u.expectedAnswerId !== undefined) {
      if (typeof u.expectedAnswerId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(u.expectedAnswerId))
        errors.push(path + '.expectedAnswerId invalid');
      else answerLinks.push({cueId:u.id,answerId:u.expectedAnswerId,path,index:i,adaptive:u.adaptiveDifficulty!==undefined});
    }
    if(u.adaptiveDifficulty!==undefined){
      if(u.expectedAnswerId===undefined)errors.push(path+'.adaptiveDifficulty requires expectedAnswerId');
      if(isAdaptiveRecallCue(u))adaptiveCues.push({id:u.id,index:i,answerId:u.expectedAnswerId,path});
    }
  }
  for (const link of answerLinks) {
    if (link.cueId === link.answerId || !seen.has(link.answerId))
      errors.push(link.path + '.expectedAnswerId must reference a different utterance in this script');
    else if (link.adaptive) {
      const answerIndex=s.utterances.findIndex(utterance=>utterance.id===link.answerId);
      if(answerIndex<=link.index)errors.push(link.path+'.adaptiveDifficulty answer must follow its cue');
    }
  }
  if(adaptiveCues.length&& !RECALL_PROFICIENCIES.includes(s.learnerProficiency))
    errors.push('adaptive recall requires learnerProficiency');
  if (characters > 30000) errors.push('script exceeds 30000 text characters');
  return errors;
}
