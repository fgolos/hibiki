import { createHash } from 'node:crypto';
import { pcmWav, responseCuePcm } from './wav.mjs';

const SAMPLE_RATE = 24000;
const MAX_DURATION_MS = 30000;
const MAX_TOTAL_DURATION_MS = 300000;

export async function renderSimulatedTts(script) {
  const utterances = script?.utterances;
  if (!Array.isArray(utterances) || !utterances.length)
    throw new Error('Simulated TTS requires at least one utterance');
  const speechDurationMs = Math.min(MAX_DURATION_MS, Math.max(500, utterances.length * 400));
  const providerFrames = Math.round(SAMPLE_RATE * speechDurationMs / 1000);
  const plans = utterances.map((utterance, index) => {
    const pauseAfterMs = utterance.pauseAfterMs ?? 0;
    if (!Number.isInteger(pauseAfterMs) || pauseAfterMs < 0 || pauseAfterMs > 30000 ||
        (utterance.responseCueBeforePause !== undefined && typeof utterance.responseCueBeforePause !== 'boolean'))
      throw new Error('Simulated TTS received invalid utterance timing');
    const startFrame = Math.floor(index * providerFrames / utterances.length);
    const endFrame = Math.floor((index + 1) * providerFrames / utterances.length);
    return {
      utterance,
      index,
      providerStartFrame: startFrame,
      providerEndFrame: endFrame,
      pauseFrames: Math.round(SAMPLE_RATE * pauseAfterMs / 1000),
      cueFrames: utterance.responseCueBeforePause ? Math.round(SAMPLE_RATE * 56 / 1000) : 0
    };
  });
  const totalFrames = plans.reduce((total, plan) =>
    total + plan.providerEndFrame - plan.providerStartFrame + plan.cueFrames + plan.pauseFrames, 0);
  if (totalFrames * 1000 / SAMPLE_RATE > MAX_TOTAL_DURATION_MS)
    throw new Error('Simulated audio exceeds the five-minute local limit');

  const chunks = [];
  const segments = [];
  let audioFrame = 0;
  for (const plan of plans) {
    const frames = plan.providerEndFrame - plan.providerStartFrame;
    const speech = Buffer.alloc(frames * 2);
    const frequency = 330 + (plan.index % 6) * 55;
    for (let frame = 0; frame < frames; frame++) {
      const value = Math.round(Math.sin(2 * Math.PI * frequency * frame / SAMPLE_RATE) * 6000);
      speech.writeInt16LE(value, frame * 2);
    }
    const startFrame = audioFrame;
    const speechEndFrame = startFrame + frames;
    const cueEndFrame = speechEndFrame + plan.cueFrames;
    const endFrame = cueEndFrame + plan.pauseFrames;
    chunks.push(speech);
    if (plan.cueFrames) chunks.push(responseCuePcm(SAMPLE_RATE, 1));
    if (plan.pauseFrames) chunks.push(Buffer.alloc(plan.pauseFrames * 2));
    segments.push({
      utteranceId: plan.utterance.id,
      ...(plan.utterance.expectedAnswerId ? { expectedAnswerId: plan.utterance.expectedAnswerId } : {}),
      requestIndex: 0,
      providerStartTicks: Math.round(plan.providerStartFrame * 10000000 / SAMPLE_RATE),
      providerEndTicks: Math.round(plan.providerEndFrame * 10000000 / SAMPLE_RATE),
      providerStartFrame: plan.providerStartFrame,
      providerEndFrame: plan.providerEndFrame,
      startFrame,
      speechEndFrame,
      cueEndFrame,
      endFrame
    });
    audioFrame = endFrame;
  }
  const bytes = pcmWav(Buffer.concat(chunks), SAMPLE_RATE, 1);
  const byId = new Map(segments.map(segment => [segment.utteranceId, segment]));
  const answerSpans = utterances.flatMap(cue => {
    if (!cue.expectedAnswerId) return [];
    const answer = byId.get(cue.expectedAnswerId);
    if (!answer) throw new Error('Simulated TTS answer link references a missing utterance');
    return [{
      cueUtteranceId: cue.id,
      answerUtteranceId: cue.expectedAnswerId,
      startFrame: answer.startFrame,
      endFrame: answer.speechEndFrame,
      frames: answer.speechEndFrame - answer.startFrame,
      providerStartTicks: answer.providerStartTicks,
      providerEndTicks: answer.providerEndTicks,
      requestIndex: answer.requestIndex
    }];
  });
  const timeline = {
    version: 1,
    sampleRate: SAMPLE_RATE,
    providerFrames,
    totalFrames: audioFrame,
    audioSha256: createHash('sha256').update(bytes).digest('hex'),
    segments,
    answerSpans
  };
  return {
    bytes,
    durationMs: Math.round(audioFrame * 1000 / SAMPLE_RATE),
    timeline,
    warnings: ['simulated_tts']
  };
}
