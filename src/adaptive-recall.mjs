export const ADAPTIVE_RECALL_POLICY=Object.freeze({
  version:'adaptive-recall-v1',
  sampleRate:24000,
  minPauseMs:2000,
  maxPauseMs:10000,
  maxLengthBonusMs:2000,
  lengthBonusStepMs:500,
  baseMs:Object.freeze({easy:3000,standard:4500,hard:6000}),
  proficiencyDeltaMs:Object.freeze({beginner:1000,intermediate:0,advanced:-1000})
});

export const ADAPTIVE_DIFFICULTIES=Object.freeze(Object.keys(ADAPTIVE_RECALL_POLICY.baseMs));
export const RECALL_PROFICIENCIES=Object.freeze(Object.keys(ADAPTIVE_RECALL_POLICY.proficiencyDeltaMs));

export function isAdaptiveRecallCue(utterance){
  return utterance?.adaptiveDifficulty!==undefined&&utterance.pauseAfterMs===undefined;
}

export function adaptiveRecallPlan(script){
  const cues=script.utterances.filter(isAdaptiveRecallCue);
  if(!cues.length)return null;
  return {
    ...ADAPTIVE_RECALL_POLICY,
    learnerProficiency:script.learnerProficiency,
    cues:cues.map(({id,expectedAnswerId,adaptiveDifficulty})=>({
      cueUtteranceId:id,answerUtteranceId:expectedAnswerId,difficulty:adaptiveDifficulty
    }))
  };
}

export function calculateAdaptivePauseMs(answerFrames,difficulty,proficiency){
  if(!Number.isSafeInteger(answerFrames)||answerFrames<1)
    throw Error('Adaptive answer frame span is invalid');
  const baseMs=ADAPTIVE_RECALL_POLICY.baseMs[difficulty];
  const proficiencyDeltaMs=ADAPTIVE_RECALL_POLICY.proficiencyDeltaMs[proficiency];
  if(baseMs===undefined||proficiencyDeltaMs===undefined)
    throw Error('Adaptive recall inputs are invalid');
  const answerSeconds=Math.ceil(answerFrames/ADAPTIVE_RECALL_POLICY.sampleRate);
  const lengthBonusMs=Math.min(
    ADAPTIVE_RECALL_POLICY.maxLengthBonusMs,
    Math.max(0,answerSeconds-1)*ADAPTIVE_RECALL_POLICY.lengthBonusStepMs
  );
  return Math.max(
    ADAPTIVE_RECALL_POLICY.minPauseMs,
    Math.min(
      ADAPTIVE_RECALL_POLICY.maxPauseMs,
      baseMs+proficiencyDeltaMs+lengthBonusMs
    )
  );
}
