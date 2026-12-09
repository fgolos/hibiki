import { authConfig, hash, equal } from './mcp-auth.mjs';
import { SPEECH_PROFILE, REQUEST_INTERVAL_MS, fragmentSSML, planFragments } from './azure-tts.mjs';
import { validateScript } from './script.mjs';

export const LONG_RENDER_LIMITS = Object.freeze({
  profile:SPEECH_PROFILE, maxUtterances:200, maxCharacters:30000,
  maxFragments:200, maxDurationMs:2700000, maxProcessingMs:190000
});
export const BATCH_SIZE = 30;

export function longRenderPlan(script){
  if(validateScript(script).length)throw Error('Invalid script: structural validation failed');
  const fragments=planFragments(script,LONG_RENDER_LIMITS);
  return {
    profile:SPEECH_PROFILE,
    voices:[...new Set(fragments.map(f=>f.voice))],
    utterances:script.utterances.length,
    requests:fragments.length,
    spokenUtf16Units:fragments.reduce((n,f)=>n+f.text.length,0),
    ssmlUtf16Units:fragments.reduce((n,f)=>n+fragmentSSML(f).length,0),
    pauseMs:fragments.reduce((n,f)=>n+f.pauseAfterMs,0),
    cues:fragments.filter(f=>f.responseCueBeforePause).length,
    maxDurationMs:LONG_RENDER_LIMITS.maxDurationMs,
    maxProcessingMsPerBatch:LONG_RENDER_LIMITS.maxProcessingMs,
    minimumRequestIntervalMs:REQUEST_INTERVAL_MS,
    maxConcurrentRequests:1,
    providerRetries:0,
    batches:Math.ceil(fragments.length/BATCH_SIZE)
  };
}

export function createRenderApproval(env,id,revision,script){
  const config=authConfig(env);
  if(!config)throw Error('Rendering disabled: Preview authorization unavailable');
  const plan=longRenderPlan(script);
  const planFingerprint=hash(JSON.stringify({id,revision,script,plan}));
  return {...plan,id,revision,planFingerprint};
}

export function verifyRenderApproval(env,planFingerprint,id,revision,script){
  if(!authConfig(env))throw Error('Rendering disabled: Preview authorization unavailable');
  const plan=longRenderPlan(script);
  if(!equal(planFingerprint,hash(JSON.stringify({id,revision,script,plan}))))
    throw Error('Rendering disabled: render plan changed or confirmation missing');
  return plan;
}
