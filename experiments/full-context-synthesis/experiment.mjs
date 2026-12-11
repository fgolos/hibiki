import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const fixture = JSON.parse(readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
export const CUE = Object.freeze({frames:1344, frequencyHz:932, peak:0.042, envelopeExponent:2.35});
export const INTERVAL_MS = 3500;
const root = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">';
const escape = s => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const hash = text => createHash('sha256').update(text).digest('hex');
const textOf = u => u.reading ?? u.text;

function voiceContent(u) {
  const text = escape(textOf(u));
  if (u.locale === 'ru-RU') return `<voice name="ru-RU-SvetlanaNeural">${text}</voice>`;
  if (u.locale !== 'ja-JP' || (u.voice && u.voice !== 'speaker-b')) throw Error('Unsupported fixture voice');
  const voice = u.voice === 'speaker-b' ? 'Keita' : 'Nanami';
  const rate = Math.round(((u.rate ?? 1) - 1) * 100);
  return `<voice name="ja-JP-${voice}Neural"><prosody rate="${rate >= 0 ? '+' : ''}${rate}%">${text}</prosody></voice>`;
}

export function payloads() {
  const voices = fixture.utterances.map(voiceContent);
  const single = voices.map((voice, i) => {
    const id = fixture.utterances[i].id;
    return voice.replace(/(<voice [^>]+>)/, `$1<bookmark mark="${id}_start"/>`)
      .replace('</voice>', `<bookmark mark="${id}_end"/></voice>`);
  }).join('');
  const fragmented = voices.map((voice, i) =>
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${fixture.utterances[i].locale}">${voice}</speak>`);
  return { A: fragmented, B: [root + single + '</speak>'], C: [root + single + '</speak>'] };
}

export function mashaPayload() {
  const source = payloads().C[0];
  const body = source.replace(
    '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">',
    '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU">'
  ).replace(
    /<voice name="ru-RU-SvetlanaNeural">([\s\S]*?)<\/voice>/g,
    (_match, inner) => {
      const parts = /^<bookmark mark="([^"]+)"\/>([\s\S]*)<bookmark mark="([^"]+)"\/>$/.exec(inner);
      if (!parts) throw Error('Russian utterance bookmark structure changed');
      return `<voice name="ru-RU-Masha:MAI-Voice-2.1"><bookmark mark="${parts[1]}"/><mstts:express-as style="encouraging">${parts[2]}</mstts:express-as><bookmark mark="${parts[3]}"/></voice>`;
    }
  );
  if ((body.match(/ru-RU-SvetlanaNeural/g) ?? []).length !== 0 ||
      (body.match(/ru-RU-Masha:MAI-Voice-2\.1/g) ?? []).length !== 4)
    throw Error('Masha payload voice replacement did not match the seven-utterance fixture');
  return body;
}

const compatibilityText = 'Разберём образование. Перед новой конструкцией ставится простая форма. Возьмём глагол идти или ехать. Сначала вежливая форма, затем простая и наконец объясняющая.';
const compatibilityJapanese = '明日、日本へ行くんです。';
const compatibilityRoot = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU">';

export function mashaCompatibilityPayloads() {
  const normalVoice = 'ru-RU-Masha:MAI-Voice-2.1';
  const flashVoice = 'ru-RU-Masha:MAI-Voice-2.1-Flash';
  const styled = `<voice name="${normalVoice}"><mstts:express-as style="encouraging">${compatibilityText}</mstts:express-as></voice>`;
  const stages = {
    M1: {
      description:'Minimal monolingual Masha SSML; no expressive wrapper or bookmarks.',
      model:'MAI-Voice-2.1', style:null, voiceCount:1,
      ssml:compatibilityRoot + `<voice name="${normalVoice}">${compatibilityText}</voice></speak>`,
      spokenText:compatibilityText
    },
    M2: {
      description:'Add the documented encouraging expressive wrapper only.',
      model:'MAI-Voice-2.1', style:'encouraging', voiceCount:1,
      ssml:compatibilityRoot + styled + '</speak>',
      spokenText:compatibilityText
    },
    M3: {
      description:'Add start/end bookmarks outside express-as; otherwise match M2.',
      model:'MAI-Voice-2.1', style:'encouraging', voiceCount:1,
      ssml:compatibilityRoot +
        `<voice name="${normalVoice}"><bookmark mark="m3_start"/><mstts:express-as style="encouraging">${compatibilityText}</mstts:express-as><bookmark mark="m3_end"/></voice></speak>`,
      spokenText:compatibilityText
    },
    M4: {
      description:'Add one Japanese Nanami voice block to the M2 Russian block; no bookmarks.',
      model:'MAI-Voice-2.1', style:'encouraging', voiceCount:2,
      ssml:compatibilityRoot + styled +
        `<voice name="ja-JP-NanamiNeural">${compatibilityJapanese}</voice></speak>`,
      spokenText:compatibilityText + compatibilityJapanese
    },
    M5: {
      description:'Change only the M2 Masha model suffix to MAI-Voice-2.1-Flash.',
      model:'MAI-Voice-2.1-Flash', style:'encouraging', voiceCount:1,
      ssml:compatibilityRoot +
        `<voice name="${flashVoice}"><mstts:express-as style="encouraging">${compatibilityText}</mstts:express-as></voice></speak>`,
      spokenText:compatibilityText
    }
  };
  return stages;
}

export function mashaCompatibilityPlan() {
  const resourceId = '/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts';
  const stages = Object.entries(mashaCompatibilityPayloads()).map(([id, stage]) => {
    const han = [...stage.spokenText].filter(c => /\p{Script=Han}/u.test(c)).length;
    const core = {
      version:1, matrix:'issue-7-mai-ssml-compatibility', stage:id, resourceId,
      transport:'JavaScript Speech SDK', sdkVersion:'1.53.0',
      outputFormat:'riff-24khz-16bit-mono-pcm', requests:1, retries:0, maxConcurrent:1,
      model:stage.model, voice:stage.model === 'MAI-Voice-2.1-Flash'
        ? 'ru-RU-Masha:MAI-Voice-2.1-Flash'
        : 'ru-RU-Masha:MAI-Voice-2.1',
      style:stage.style, voiceCount:stage.voiceCount,
      bookmarkEvents:id === 'M3', wordBoundaryEvents:true, sentenceBoundaryEvents:true,
      spokenTextSha256:hash(stage.spokenText), spokenCodePoints:[...stage.spokenText].length,
      ssmlSha256:hash(stage.ssml), ssmlCodePoints:[...stage.ssml].length,
      ssmlUtf16:stage.ssml.length, ssmlUtf8Bytes:Buffer.byteLength(stage.ssml),
      conservativeCharacterBudget:[...stage.ssml].length + han
    };
    return {...core, description:stage.description, fingerprint:hash(JSON.stringify(core))};
  });
  const matrix = {
    version:1, resourceId, sdkVersion:'1.53.0',
    outputFormat:'riff-24khz-16bit-mono-pcm', transport:'JavaScript Speech SDK',
    totalMaximumRequests:5, requestPolicy:'one request per stage; sequential; zero retries; stop on failure',
    stageFingerprints:stages.map(stage => stage.fingerprint)
  };
  return {...matrix, fingerprint:hash(JSON.stringify(matrix)), stages};
}

export function mashaIndependentDiagnosticPayloads() {
  const stages = mashaCompatibilityPayloads();
  const m1Voice = '<voice name="ru-RU-Masha:MAI-Voice-2.1">';
  if (!stages.M1.ssml.includes(m1Voice) || !stages.M1.ssml.includes('</voice>'))
    throw Error('M1 diagnostic voice structure changed');
  return {
    M6: {
      base:'M1', model:'MAI-Voice-2.1', style:null, voiceCount:1, bookmarkEvents:true,
      ssml:stages.M1.ssml.replace(m1Voice, `${m1Voice}<bookmark mark="m3_start"/>`)
        .replace('</voice>', '<bookmark mark="m3_end"/></voice>'),
      spokenText:stages.M1.spokenText
    },
    M7: {
      base:'M1', model:'MAI-Voice-2.1', style:null, voiceCount:2, bookmarkEvents:false,
      ssml:stages.M1.ssml.replace('</speak>',
        `<voice name="ja-JP-NanamiNeural">${compatibilityJapanese}</voice></speak>`),
      spokenText:stages.M1.spokenText + compatibilityJapanese
    },
    M8: {
      base:'M2', model:'MAI-Voice-2.1-Flash', style:'encouraging', voiceCount:1, bookmarkEvents:false,
      ssml:stages.M5.ssml, spokenText:stages.M5.spokenText
    }
  };
}

export function mashaIndependentDiagnosticPlan() {
  const original = mashaCompatibilityPlan();
  const stages = Object.entries(mashaIndependentDiagnosticPayloads()).map(([id, stage]) => {
    const base = original.stages.find(item => item.stage === stage.base);
    const han = [...stage.spokenText].filter(c => /\p{Script=Han}/u.test(c)).length;
    const core = {
      version:1, experiment:'issue-7-independent-mai-diagnostics', stage:id,
      originalMatrixFingerprint:original.fingerprint, baselineStage:stage.base,
      baselineFingerprint:base.fingerprint, resourceId:original.resourceId,
      transport:original.transport, sdkVersion:original.sdkVersion, outputFormat:original.outputFormat,
      requests:1, retries:0, maxConcurrent:1, model:stage.model,
      voice:`ru-RU-Masha:${stage.model}`, style:stage.style, voiceCount:stage.voiceCount,
      bookmarkEvents:stage.bookmarkEvents, wordBoundaryEvents:true, sentenceBoundaryEvents:true,
      spokenTextSha256:hash(stage.spokenText), spokenCodePoints:[...stage.spokenText].length,
      ssmlSha256:hash(stage.ssml), ssmlCodePoints:[...stage.ssml].length,
      ssmlUtf16:stage.ssml.length, ssmlUtf8Bytes:Buffer.byteLength(stage.ssml),
      conservativeCharacterBudget:[...stage.ssml].length + han,
      authorization:'separate fresh one-shot grant; consume before submission',
      failurePolicy:'no retry or fallback; retain evidence; stop and review'
    };
    return {...core, fingerprint:hash(JSON.stringify(core))};
  });
  const plan = {
    version:1, experiment:'issue-7-independent-mai-diagnostics',
    originalMatrixFingerprint:original.fingerprint, resourceId:original.resourceId,
    totalMaximumRequests:3, requestPolicy:'independent authorization per stage; sequential; zero retries; stop and review on failure',
    stageFingerprints:stages.map(stage => stage.fingerprint)
  };
  return {...plan, fingerprint:hash(JSON.stringify(plan)), stages};
}

export function mashaFlashDiagnosticPayloads() {
  const baseline = mashaIndependentDiagnosticPayloads();
  const m8 = baseline.M8.ssml;
  const japaneseBlock = /<voice name="ja-JP-NanamiNeural">[^<]+<\/voice>/.exec(
    baseline.M7.ssml
  )?.[0];
  if (!japaneseBlock || (m8.match(/,/g) ?? []).length !== 1)
    throw Error('M8 diagnostic SSML structure changed');
  return {
    M9: {
      bookmarkEvents:true,
      ssml:m8.replace('<mstts:express-as style="encouraging">',
        '<bookmark mark="m3_start"/><mstts:express-as style="encouraging">')
        .replace('</mstts:express-as>', '</mstts:express-as><bookmark mark="m3_end"/>')
    },
    M10: {
      bookmarkEvents:false,
      ssml:m8.replace('</speak>', `${japaneseBlock}</speak>`)
    },
    M11: {
      bookmarkEvents:false,
      ssml:m8.replace('вежливая форма, затем', 'вежливая форма затем')
    }
  };
}

export function mashaFlashDiagnosticPlan() {
  const resourceId = mashaCompatibilityPlan().resourceId;
  const baselineStageFingerprint = '36b46b429f4b6d990ebe272f30a135127242300d50fd15fbcdf5babe6545f81c';
  const stages = Object.entries(mashaFlashDiagnosticPayloads()).map(([stage, item]) => {
    const han = [...item.ssml].filter(c => /\p{Script=Han}/u.test(c)).length;
    const core = {
      version:1, experiment:'issue-7-flash-diagnostics', stage, baselineStageFingerprint,
      resourceId, transport:'JavaScript Speech SDK', sdkVersion:'1.53.0',
      outputFormat:'riff-24khz-16bit-mono-pcm', requests:1, retries:0, maxConcurrent:1,
      bookmarkEvents:item.bookmarkEvents, wordBoundaryEvents:true, sentenceBoundaryEvents:true,
      ssmlSha256:hash(item.ssml), ssmlCodePoints:[...item.ssml].length,
      ssmlUtf16:item.ssml.length, ssmlUtf8Bytes:Buffer.byteLength(item.ssml),
      conservativeCharacterBudget:[...item.ssml].length + han,
      authorization:'separate fresh one-shot grant; consume before submission',
      failurePolicy:'no retry or fallback; retain evidence; stop and review'
    };
    return {...core, fingerprint:hash(JSON.stringify(core))};
  });
  const plan = {
    version:1, experiment:'issue-7-flash-diagnostics', baselineStageFingerprint,
    resourceId, totalMaximumRequests:3,
    requestPolicy:'independent authorization per stage; sequential; zero retries; stop and review on failure',
    stageFingerprints:stages.map(stage => stage.fingerprint)
  };
  return {...plan, fingerprint:hash(JSON.stringify(plan)), stages};
}

export const MashaBaseline = Object.freeze({
  planHash:'c36dd566dca7f33b03328256aaaf19f99f21d3618ddd1d6d7ac47f7f0b0a4a77',
  wavSha256:'bd4995c9b4644ff449894f29cbf7bcedbcd90fefff142ebf3ec260859295a5d8',
  pcmSha256:'c190769a23d5aa7066d89df22589fb953822e18ed7f537ca1947304fecb9ddc9',
  bookmarksSha256:'1a9540e1806fdb7d550cefd7bf22e9c1b3a1bb39ccfc5a709384caec2288ac96',
  assembledWavSha256:'bb2a611b9a903e3c684ccf72176efd3c21db423fffdb2ef2dddc9a04dd41c5bf'
});

export function mashaExperimentPlan() {
  const body = mashaPayload(), speech = fixture.utterances.map(textOf).join('');
  const core = {
    version:1, kind:'standalone-masha-voice-comparison',
    resourceId:'/subscriptions/cc75dc89-775a-4bc0-a439-a9412fd9ac9c/resourceGroups/WEU-VIL-Dev-4/providers/Microsoft.CognitiveServices/accounts/fg-speech-service-hypertts',
    profile:'azure-masha-mai-encouraging-v1', voice:'ru-RU-Masha:MAI-Voice-2.1', style:'encouraging',
    sdkVersion:'1.53.0', format:'riff-24khz-16bit-mono-pcm', requests:1, retries:0,
    maxConcurrent:1, pauseMinimumMs:3500, baseline:MashaBaseline,
    speechCodePoints:[...speech].length, speechUtf16:speech.length,
    ssmlCodePoints:[...body].length, ssmlUtf16:body.length,
    ssmlUtf8Bytes:Buffer.byteLength(body),
    conservativeCharacterBudget:[...body].length + [...speech].filter(c => /\p{Script=Han}/u.test(c)).length,
    ssmlSha256:hash(body),
    japaneseVoices:['ja-JP-NanamiNeural','ja-JP-KeitaNeural'],
    japaneseRate:0.88, utterances:fixture.utterances.map(u => ({
      id:u.id, pauseAfterMs:u.pauseAfterMs ?? 0,
      responseCueBeforePause:u.responseCueBeforePause ?? false
    })),
    cue:CUE, outputSamples:['masha-raw.wav','masha-assembled.wav']
  };
  return {...core, fingerprint:hash(JSON.stringify(core))};
}

export function plan() {
  const inputs = payloads();
  const speech = fixture.utterances.map(textOf).join('');
  const han = [...speech].filter(c => /\p{Script=Han}/u.test(c)).length;
  const arms = Object.fromEntries(Object.entries(inputs).map(([arm, bodies]) => [arm, {
    requests: bodies.length,
    sha256: bodies.map(hash),
    ssmlCodePoints: bodies.reduce((n, b) => n + [...b].length, 0),
    ssmlUtf16: bodies.reduce((n, b) => n + b.length, 0),
    ssmlUtf8Bytes: bodies.reduce((n, b) => n + Buffer.byteLength(b), 0),
    conservativeCharacterBudget: bodies.reduce((n, b) => n + [...b].length, 0) + han
  }]));
  return {
    version:1, sdkVersion:'1.53.0', format:'riff-24khz-16bit-mono-pcm',
    minimumIntervalMs:INTERVAL_MS, maxConcurrent:1, retries:0, cue:CUE,
    utterances:fixture.utterances.map(u => ({id:u.id, pauseAfterMs:u.pauseAfterMs ?? 0, responseCueBeforePause:u.responseCueBeforePause ?? false})),
    speechCodePoints:[...speech].length, speechUtf16:speech.length, han, speechSha256:hash(speech), arms
  };
}

export function oneSubmission(adapter, expected) {
  if (!adapter || typeof adapter.sendSsmlMessage !== 'function') throw Error('Unsupported SDK synthesis adapter');
  const send = adapter.sendSsmlMessage.bind(adapter);
  let submissions = 0, attempts = 0;
  adapter.sendSsmlMessage = (connection, ssml, requestId) => {
    attempts++;
    if (submissions !== 0 || ssml !== expected) throw Error('SDK SSML submission refused');
    submissions++;
    return send(connection, ssml, requestId);
  };
  return () => ({attempts, submissions});
}

export function pcm(wav) {
  const b = Buffer.from(wav);
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE' || b.readUInt32LE(4) + 8 !== b.length) throw Error('Invalid WAV');
  let format, data;
  for (let i = 12; i + 8 <= b.length;) {
    const size = b.readUInt32LE(i + 4), end = i + 8 + size;
    if (end > b.length) throw Error('Truncated WAV');
    const tag = b.toString('ascii', i, i + 4);
    if (tag === 'fmt ') format = b.subarray(i + 8, end);
    if (tag === 'data') data = b.subarray(i + 8, end);
    i = end + (size % 2);
  }
  if (!format || format.length < 16 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 || format.readUInt32LE(4) !== 24000 || format.readUInt16LE(14) !== 16 || !data?.length || data.length % 2) throw Error('Expected 24 kHz mono 16-bit PCM');
  return data;
}

export function wav(data) {
  if (!Buffer.isBuffer(data) || !data.length || data.length % 2) throw Error('Invalid PCM');
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function cue() {
  const count = CUE.frames, data = Buffer.alloc(count * 2), amp = Math.round(32767 * CUE.peak);
  for (let i = 0; i < count; i++) {
    const envelope = Math.pow(Math.sin(Math.PI * i / (count - 1)), CUE.envelopeExponent);
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * CUE.frequencyHz * i / 24000) * amp * envelope), i * 2);
  }
  return data;
}

export function assemble(data, ends) {
  if (!Array.isArray(ends) || ends.length !== fixture.utterances.length) throw Error('All utterance end frames required');
  let last = 0, inserted = 0;
  const blocks = [], insertions = [];
  for (let i = 0; i < ends.length; i++) {
    const end = ends[i], u = fixture.utterances[i];
    if (!Number.isSafeInteger(end) || end < last || end > data.length / 2) throw Error('Invalid end frame');
    blocks.push(data.subarray(last * 2, end * 2));
    const at = end + inserted;
    if (u.responseCueBeforePause) { blocks.push(cue()); inserted += CUE.frames; }
    const pauseFrames = (u.pauseAfterMs ?? 0) * 24;
    blocks.push(Buffer.alloc(pauseFrames * 2)); inserted += pauseFrames;
    if (pauseFrames) insertions.push({id:u.id, at, cueFrames:u.responseCueBeforePause ? CUE.frames : 0, pauseFrames});
    last = end;
  }
  blocks.push(data.subarray(last * 2));
  return {audio:wav(Buffer.concat(blocks)), insertions};
}

export function validateMarkers(markers, frames) {
  const expected = fixture.utterances.flatMap(u => [`${u.id}_start`, `${u.id}_end`]);
  if (markers.length !== expected.length) throw Error('Missing or duplicate bookmarks');
  let last = -1;
  return markers.map((m, i) => {
    if (m.id !== expected[i] || !Number.isSafeInteger(m.ticks) || m.ticks < 0) throw Error('Invalid bookmark');
    const frame = Math.round(m.ticks * 24000 / 10000000);
    if (frame < last || frame > frames) throw Error('Bookmark out of range or order');
    last = frame;
    return {id:m.id, frame};
  });
}

export function quietSpans(data) {
  const spans = []; let start = null;
  const frames = data.length / 2, window = 480;
  for (let i = 0; i < frames; i += window) {
    let peak = 0;
    for (let j = i; j < Math.min(i + window, frames); j++) peak = Math.max(peak, Math.abs(data.readInt16LE(j * 2)));
    if (peak < 328 && start === null) start = i;
    if (peak >= 328 && start !== null) { if (i - start >= 96000) spans.push({startFrame:start, endFrame:i}); start = null; }
  }
  if (start !== null && frames - start >= 96000) spans.push({startFrame:start, endFrame:frames});
  return spans;
}

export function waveformSummary(data) {
  const frames = data.length / 2;
  let peak = 0, squares = 0, clippedFrames = 0;
  for (let i = 0; i < frames; i++) {
    const sample = data.readInt16LE(i * 2);
    const amplitude = Math.abs(sample);
    peak = Math.max(peak, amplitude);
    squares += sample * sample;
    if (amplitude >= 32767) clippedFrames++;
  }
  return {frames, durationMs:frames / 24, peak, rms:Math.sqrt(squares / frames),
    clippedFrames, quietSpans:quietSpans(data)};
}
