import { authConfig, hash, equal } from './mcp-auth.mjs';
import { SPEECH_PROFILE, REQUEST_INTERVAL_MS, fragmentSSML, planFragments, speechLength } from './azure-tts.mjs';
import { validateScript } from './script.mjs';
import { SDK_LIMITS, SDK_TRANSPORT, planSdkRequests, summarizeSdkRequests } from './azure-sdk-tts.mjs';
import { RESPONSE_CUE_DURATION_MS } from './wav.mjs';
import { ADAPTIVE_RECALL_POLICY, adaptiveRecallPlan, isAdaptiveRecallCue } from './adaptive-recall.mjs';

export const LONG_RENDER_LIMITS = Object.freeze({
  profile:SPEECH_PROFILE, maxUtterances:200, maxCharacters:30000,
  maxFragments:200, maxDurationMs:2700000, maxProcessingMs:190000,
  maxFinalizationMs:270000
});
export const BATCH_SIZE = 30;

export function longRenderPlan(script,transport='rest'){
  if(validateScript(script).length)throw Error('Invalid script: structural validation failed');
  if(!['rest',SDK_TRANSPORT].includes(transport))throw Error('Unsupported render transport');
  const sdk=transport===SDK_TRANSPORT;
  const adaptivePlan=adaptiveRecallPlan(script);
  if(adaptivePlan&&!sdk)throw Error('Adaptive recall timing requires Speech SDK bookmark timelines');
  const fragments=sdk?null:planFragments(script,LONG_RENDER_LIMITS);
  const requests=sdk?planSdkRequests(script,LONG_RENDER_LIMITS):null;
  const requestCount=sdk?requests.length:fragments.length;
  const adaptivePauseBudgetMs=adaptivePlan
    ?adaptivePlan.cues.length*ADAPTIVE_RECALL_POLICY.maxPauseMs
    :0;
  const plan={
    profile:SPEECH_PROFILE,
    transport,
    voices:[...new Set((sdk?requests.flatMap(r=>r.utterances):fragments).map(f=>f.voice))],
    utterances:script.utterances.length,
    requests:requestCount,
    spokenUtf16Units:sdk
      ?requests.flatMap(r=>r.utterances).reduce((n,u)=>n+speechLength(u),0)
      :fragments.reduce((n,f)=>n+speechLength(f),0),
    ssmlUtf16Units:sdk
      ?requests.reduce((n,r)=>n+r.ssml.length,0)
      :fragments.reduce((n,f)=>n+fragmentSSML(f).length,0),
    pauseMs:script.utterances.reduce((n,u)=>n+(u.pauseAfterMs??0),0),
    cues:script.utterances.filter(u=>u.responseCueBeforePause===true).length,
    maxDurationMs:LONG_RENDER_LIMITS.maxDurationMs,
    maxProcessingMsPerBatch:LONG_RENDER_LIMITS.maxProcessingMs,
    maxFinalizationProcessingMs:LONG_RENDER_LIMITS.maxFinalizationMs,
    minimumRequestIntervalMs:REQUEST_INTERVAL_MS,
    maxConcurrentRequests:1,
    providerRetries:0,
    batches:sdk?requestCount:Math.ceil(requestCount/BATCH_SIZE)
  };
  if(sdk){
    const estimatedProviderAudioMs=requests.reduce((n,request)=>n+request.estimatedProviderAudioMs,0);
    const estimatedFinalAudioMs=estimatedProviderAudioMs+plan.pauseMs+adaptivePauseBudgetMs+plan.cues*RESPONSE_CUE_DURATION_MS;
    if(estimatedFinalAudioMs>LONG_RENDER_LIMITS.maxDurationMs)
      throw Error('Render exceeds conservative estimated duration limit');
    plan.requestPlan=summarizeSdkRequests(requests);
    plan.assemblyPlan=requests.flatMap(request=>request.utterances.map(utterance=>({
      utteranceId:utterance.id,
      requestIndex:request.index+1,
      startBookmark:request.bookmarkMap.find(bookmark=>bookmark.utteranceId===utterance.id&&bookmark.edge==='start').id,
      endBookmark:request.bookmarkMap.find(bookmark=>bookmark.utteranceId===utterance.id&&bookmark.edge==='end').id,
      cueFrames:utterance.responseCueBeforePause?Math.round(24000*RESPONSE_CUE_DURATION_MS/1000):0,
      pauseFrames:Math.round(24000*utterance.pauseAfterMs/1000),
      ...(utterance.expectedAnswerId?{expectedAnswerId:utterance.expectedAnswerId}:{}),
      ...(isAdaptiveRecallCue(script.utterances[utterance.planIndex])?{adaptivePause:{
        difficulty:utterance.adaptiveDifficulty,
        proficiency:script.learnerProficiency,
        minPauseMs:ADAPTIVE_RECALL_POLICY.minPauseMs,
        maxPauseMs:ADAPTIVE_RECALL_POLICY.maxPauseMs
      }}:{})
    })));
    if(adaptivePlan){
      plan.adaptiveRecall=adaptivePlan;
      plan.adaptivePauseBudgetMs=adaptivePauseBudgetMs;
    }
    plan.estimatedProviderAudioMs=estimatedProviderAudioMs;
    plan.estimatedFinalAudioMs=estimatedFinalAudioMs;
    plan.maxSsmlBytesPerRequest=SDK_LIMITS.maxSsmlBytes;
    plan.maxVoiceElementsPerRequest=SDK_LIMITS.maxVoiceElements;
    plan.maxProviderAudioMsPerRequest=SDK_LIMITS.maxProviderAudioMs;
    plan.requestTimeoutMs=SDK_LIMITS.requestTimeoutMs;
    plan.partialEvidenceTimeoutMs=SDK_LIMITS.partialEvidenceTimeoutMs;
    plan.cleanupTimeoutMs=SDK_LIMITS.cleanupTimeoutMs;
    plan.failureCooldownMs=SDK_LIMITS.failureCooldownMs;
    plan.reservedStepOverheadMs=SDK_LIMITS.reservedStepOverheadMs;
    plan.requestsPerWorkflowStep=1;
    plan.timeline={sampleRate:24000,tickToFrame:'round(ticks * 24000 / 10000000)',providerOffsetsAreEstimates:true};
  }
  return plan;
}

export function createRenderApproval(env,id,revision,script,transport='rest'){
  const config=authConfig(env);
  if(!config)throw Error('Rendering disabled: Preview authorization unavailable');
  const plan=longRenderPlan(script,transport);
  const planFingerprint=hash(JSON.stringify({id,revision,script,plan}));
  return {...plan,id,revision,planFingerprint};
}

export function verifyRenderApproval(env,planFingerprint,id,revision,script,transport='rest'){
  if(!authConfig(env))throw Error('Rendering disabled: Preview authorization unavailable');
  const plan=longRenderPlan(script,transport);
  if(!equal(planFingerprint,hash(JSON.stringify({id,revision,script,plan}))))
    throw Error('Rendering disabled: render plan changed or confirmation missing');
  return plan;
}
