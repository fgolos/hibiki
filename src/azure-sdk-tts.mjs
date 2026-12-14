import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SPEECH_PROFILE, REQUEST_INTERVAL_MS, checkSpeechClip, pronunciationMarkup, speechLength, speechQualityText, speechUtterance } from './azure-tts.mjs';
import { assembleBookmarkedWav, SAMPLE_RATE } from './audio-timeline.mjs';
import { combineWav } from './wav.mjs';
import { validateScript } from './script.mjs';

export const SDK_TRANSPORT='speech-sdk';
export const SDK_LIMITS=Object.freeze({
  maxSsmlBytes:64*1024,
  maxVoiceElements:50,
  maxProviderAudioMs:600000,
  maxEstimatedAudioMs:540000,
  estimatedMsPerCodePoint:240,
  requestTimeoutMs:80000,
  partialEvidenceTimeoutMs:5000,
  cleanupTimeoutMs:5000,
  failureCooldownMs:60000,
  reservedStepOverheadMs:36500,
  workflowStepBudgetMs:190000,
  hobbyFunctionCapMs:300000
});
const fail=(code,message)=>Object.assign(Error(message),{statusCode:code});
const sha256=value=>createHash('sha256').update(value).digest('hex');
const markerName=(utterance,edge)=>`b_${utterance.planIndex}_${edge}`;
const root='<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">';

function speechMarkup(utterance,startBookmark,endBookmark){
  const content=pronunciationMarkup(utterance.text,utterance.ttsAnnotations);
  const body=utterance.locale==='ja-JP'
    ?`<prosody rate="${Math.round((utterance.rate-1)*100)>=0?'+':''}${Math.round((utterance.rate-1)*100)}%">${content}</prosody>`
    :utterance.style?`<mstts:express-as style="${utterance.style}">${content}</mstts:express-as>`:content;
  return `<voice name="${utterance.voice}"><bookmark mark="${startBookmark}"/>${body}<bookmark mark="${endBookmark}"/></voice>`;
}

function requestSSML(utterances){
  return root+utterances.map(u=>speechMarkup(u,markerName(u,'s'),markerName(u,'e'))).join('')+'</speak>';
}

function estimatedDurationMs(utterance){
  const extra=(utterance.ttsAnnotations??[]).reduce((n,a)=>n+Math.max(0,[...(a.ttsAlias??a.ipa)].length-[...a.surface].length),0);
  return Math.ceil(([...utterance.text].length+extra)*SDK_LIMITS.estimatedMsPerCodePoint/utterance.rate);
}

function requestLimits(utterances){
  const ssml=requestSSML(utterances);
  const ssmlBytes=Buffer.byteLength(ssml);
  const estimate=utterances.reduce((n,u)=>n+estimatedDurationMs(u),0);
  return {
    ssml,ssmlBytes,estimatedProviderAudioMs:estimate,
    voiceElements:(ssml.match(/<(?:voice|audio)\b/g)||[]).length
  };
}

export function planSdkRequests(script,limits={}){
  const errors=validateScript(script);
  if(errors.length)throw Error('Invalid script: structural validation failed');
  const maxUtterances=limits.maxUtterances??200;
  const maxCharacters=limits.maxCharacters??30000;
  if(script.utterances.length>maxUtterances)throw Error('Render exceeds utterance limit');
  const utterances=script.utterances.map((source,planIndex)=>({
    ...speechUtterance(source,SPEECH_PROFILE),
    id:source.id,
    expectedAnswerId:source.expectedAnswerId,
    adaptiveDifficulty:source.adaptiveDifficulty,
    planIndex,
    pauseAfterMs:source.pauseAfterMs??0,
    responseCueBeforePause:source.responseCueBeforePause??false
  }));
  if(utterances.reduce((n,u)=>n+speechLength(u),0)>maxCharacters)throw Error('Render exceeds character limit');
  const requests=[];
  let current=[];
  const flush=()=>{
    if(!current.length)return;
    const measured=requestLimits(current);
    requests.push({
      index:requests.length,
      utteranceIds:current.map(u=>u.id),
      expectedBookmarks:current.flatMap(u=>[markerName(u,'s'),markerName(u,'e')]),
      bookmarkMap:current.flatMap(u=>[
        {id:markerName(u,'s'),utteranceId:u.id,edge:'start'},
        {id:markerName(u,'e'),utteranceId:u.id,edge:'end'}
      ]),
      voiceElements:measured.voiceElements,
      ssmlBytes:measured.ssmlBytes,
      ssmlSha256:sha256(measured.ssml),
      estimatedProviderAudioMs:measured.estimatedProviderAudioMs,
      ssml:measured.ssml,
      utterances:current
    });
    current=[];
  };
  for(const utterance of utterances){
    const candidate=[...current,utterance],measured=requestLimits(candidate);
    if(measured.ssmlBytes>SDK_LIMITS.maxSsmlBytes||measured.voiceElements>SDK_LIMITS.maxVoiceElements||
      measured.estimatedProviderAudioMs>SDK_LIMITS.maxEstimatedAudioMs){
      flush();
      const single=requestLimits([utterance]);
      if(single.ssmlBytes>SDK_LIMITS.maxSsmlBytes||single.voiceElements>SDK_LIMITS.maxVoiceElements||
        single.estimatedProviderAudioMs>SDK_LIMITS.maxEstimatedAudioMs)
        throw Error('Render exceeds conservative SDK request budget: a single utterance cannot be split');
      current=[utterance];
    }else current=candidate;
  }
  flush();
  return requests;
}

export function summarizeSdkRequests(requests){
  return requests.map(({index,utteranceIds,expectedBookmarks,bookmarkMap,voiceElements,ssmlBytes,ssmlSha256,estimatedProviderAudioMs})=>({
    index:index+1,
    utteranceIds,
    expectedBookmarks,
    bookmarkMap,
    voiceElements,
    ssmlBytes,
    ssmlSha256,
    estimatedProviderAudioMs,
    maxProviderAudioMs:SDK_LIMITS.maxProviderAudioMs,
    timeoutMs:SDK_LIMITS.requestTimeoutMs,
    partialEvidenceTimeoutMs:SDK_LIMITS.partialEvidenceTimeoutMs,
    cleanupTimeoutMs:SDK_LIMITS.cleanupTimeoutMs,
    workflowStepBudgetMs:SDK_LIMITS.workflowStepBudgetMs,
    hobbyFunctionCapMs:SDK_LIMITS.hobbyFunctionCapMs
  }));
}

function closeSynthesizer(synthesizer,timeoutMs=SDK_LIMITS.cleanupTimeoutMs){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(fail('sdk_unknown','Speech SDK connection cleanup timed out')),timeoutMs);
    const finish=(error)=>{
      clearTimeout(timer);
      if(error)reject(Error(String(error)));
      else resolve();
    };
    try{synthesizer.close(()=>finish(),error=>finish(error));}
    catch(error){finish(error);}
  });
}

function retainEvidence(onEvidence,evidence,timeoutMs,controller){
  let timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      controller.abort();
      reject(Error('Partial Speech SDK evidence retention timed out'));
    },timeoutMs);
  });
  return Promise.race([Promise.resolve().then(()=>onEvidence(evidence)),timeout]).finally(()=>clearTimeout(timer));
}

async function synthesize(ssml,{env=process.env,sdk,timeoutMs=SDK_LIMITS.requestTimeoutMs,partialEvidenceTimeoutMs=SDK_LIMITS.partialEvidenceTimeoutMs,cleanupTimeoutMs=SDK_LIMITS.cleanupTimeoutMs,signal,onEvidence}={}){
  const key=env.AZURE_SPEECH_KEY,region=env.AZURE_SPEECH_REGION;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>SDK_LIMITS.requestTimeoutMs)throw Error('Invalid SDK timeout');
  if(!Number.isInteger(partialEvidenceTimeoutMs)||partialEvidenceTimeoutMs<1||partialEvidenceTimeoutMs>SDK_LIMITS.partialEvidenceTimeoutMs)throw Error('Invalid partial evidence timeout');
  if(!Number.isInteger(cleanupTimeoutMs)||cleanupTimeoutMs<1||cleanupTimeoutMs>SDK_LIMITS.cleanupTimeoutMs)throw Error('Invalid SDK cleanup timeout');
  if(signal?.aborted)throw fail('sdk_unknown','Speech SDK request cancelled; outcome unknown');
  sdk??=await import('microsoft-cognitiveservices-speech-sdk');
  if(signal?.aborted)throw fail('sdk_unknown','Speech SDK request cancelled; outcome unknown');
  const config=sdk.SpeechConfig.fromSubscription(key,region);
  config.speechSynthesisOutputFormat=sdk.SpeechSynthesisOutputFormat.Riff24Khz16BitMonoPcm;
  const synthesizer=new sdk.SpeechSynthesizer(config,null);
  const adapter=synthesizer.internalData;
  if(!adapter||typeof adapter.sendSsmlMessage!=='function'){
    await closeSynthesizer(synthesizer);
    throw fail('sdk_unknown','Pinned Speech SDK submission guard is unavailable');
  }
  const send=adapter.sendSsmlMessage.bind(adapter);
  let attempts=0,submitted=0,closed=false,closePromise=null,primaryError=null,completed=false;
  const requestController=new AbortController();
  const events=[],audioChunks=[];
  const close=()=>{
    if(!closed){
      closed=true;
      closePromise=closeSynthesizer(synthesizer,cleanupTimeoutMs);
      void closePromise.catch(()=>{});
    }
    return closePromise;
  };
  adapter.sendSsmlMessage=(connection,body,requestId)=>{
    attempts++;
    if(attempts!==1||body!==ssml)throw fail('sdk_unknown','Speech SDK attempted an unexpected SSML submission');
    submitted++;
    return send(connection,body,requestId);
  };
  const capture=event=>events.push(event);
  synthesizer.synthesisStarted=(_,event)=>capture({type:'synthesisStarted',reason:event.result?.reason??null});
  synthesizer.synthesisCompleted=(_,event)=>capture({type:'synthesisCompleted',reason:event.result?.reason??null});
  synthesizer.SynthesisCanceled=(_,event)=>{
    capture({type:'synthesisCanceled',reason:event.result?.reason??null});
    cancelRequest?.(fail('sdk_unknown','Speech SDK synthesis was cancelled; outcome unknown'));
  };
  synthesizer.synthesizing=(_,event)=>{
    const bytes=Buffer.from(event.result?.audioData??[]);
    audioChunks.push(bytes);
    capture({type:'synthesizing',bytes:bytes.length,sha256:sha256(bytes)});
  };
  synthesizer.bookmarkReached=(_,event)=>capture({
    type:'bookmarkReached',id:event.text,ticks:event.audioOffset
  });
  let timer,abortListener,evidenceAttempted=false;
  let cancelRequest;
  const operation=new Promise((resolve,reject)=>{
    cancelRequest=error=>{
      if(completed)return;
      completed=true;
      primaryError=error;
      requestController.abort(error);
      void close();
      reject(error);
    };
    const succeed=async result=>{
      if(completed)return;
      if(result?.reason!==sdk.ResultReason.SynthesizingAudioCompleted||attempts!==1||submitted!==1){
        cancelRequest(fail('sdk_unknown','Speech SDK synthesis did not complete exactly once'));
        return;
      }
      const bytes=Buffer.from(result.audioData??[]);
      if(!bytes.length){
        cancelRequest(fail('sdk_unknown','Speech SDK completed without audio'));
        return;
      }
      try{
        if(onEvidence){
          evidenceAttempted=true;
          await onEvidence({bytes,events:[...events],complete:true,signal:requestController.signal});
        }
        if(completed)return;
        completed=true;
        resolve({bytes,events:[...events]});
      }catch{
        cancelRequest(fail('audio_evidence_storage_failed','Speech output evidence could not be retained'));
      }
    };
    const failRequest=()=>cancelRequest(fail('sdk_unknown','Speech SDK request failed; outcome unknown'));
    timer=setTimeout(()=>cancelRequest(fail('sdk_unknown','Speech SDK request timed out; outcome unknown')),timeoutMs);
    if(signal){
      abortListener=()=>cancelRequest(fail('sdk_unknown','Speech SDK request cancelled; outcome unknown'));
      signal.addEventListener('abort',abortListener,{once:true});
    }
    try{synthesizer.speakSsmlAsync(ssml,result=>{void succeed(result);},failRequest);}
    catch{cancelRequest(fail('sdk_unknown','Speech SDK request failed; outcome unknown'));}
  });
  try{
    const result=await operation;
    return result;
  }catch(error){
    primaryError=error;
    if(onEvidence&&!evidenceAttempted){
      try{
        const partial=Buffer.concat(audioChunks);
        if(partial.length){
          evidenceAttempted=true;
          const evidenceController=new AbortController();
          await retainEvidence(onEvidence,{bytes:partial,events:[...events],complete:false,signal:evidenceController.signal},partialEvidenceTimeoutMs,evidenceController);
        }
      }catch{
        if(primaryError?.statusCode==='sdk_unknown')
          primaryError.message='Speech request outcome unknown; partial evidence retention failed';
        else primaryError=fail('audio_evidence_storage_failed','Speech output evidence could not be retained');
      }
    }
    throw primaryError;
  }finally{
    clearTimeout(timer);
    if(signal&&abortListener)signal.removeEventListener('abort',abortListener);
    try{await (closePromise??close());}
    catch{
      if(primaryError){
        primaryError.statusCode='sdk_unknown';
        primaryError.message='Speech SDK request failed and connection cleanup failed';
      }
      else throw fail('sdk_unknown','Speech SDK connection cleanup failed');
    }
  }
}

export async function renderSdkRequests(requests,env=process.env,limits={},{
  sdk,timeoutMs=SDK_LIMITS.requestTimeoutMs,partialEvidenceTimeoutMs=SDK_LIMITS.partialEvidenceTimeoutMs,
  cleanupTimeoutMs=SDK_LIMITS.cleanupTimeoutMs,signal,onEvidence,wait=sleep,
  waitAfterLast=false,onRequest
}={}){
  if(!Array.isArray(requests)||requests.length!==1)throw Error('SDK workflow step requires exactly one planned request');
  const clips=[],timelines=[],warnings=[];
  let totalFrames=0;
  const maxDurationMs=limits.maxDurationMs??Infinity;
  for(const [index,request] of requests.entries()){
    if(Buffer.byteLength(request.ssml)>SDK_LIMITS.maxSsmlBytes||
      request.voiceElements>SDK_LIMITS.maxVoiceElements||
      request.estimatedProviderAudioMs>SDK_LIMITS.maxEstimatedAudioMs)
      throw Error('SDK request plan exceeds provider or Workflow limits');
    const raw=await synthesize(request.ssml,{env,sdk,timeoutMs,partialEvidenceTimeoutMs,cleanupTimeoutMs,signal,
      onEvidence:onEvidence?evidence=>onEvidence(evidence,request):undefined});
    const qualityWarnings=[];
    const spoken=request.utterances.map(speechQualityText).join(' ');
    const providerDurationMs=checkSpeechClip(raw.bytes,spoken,metrics=>qualityWarnings.push(metrics),SDK_LIMITS.maxProviderAudioMs);
    if(providerDurationMs>SDK_LIMITS.maxProviderAudioMs)
      throw Object.assign(Error('Azure provider audio exceeds 600-second limit'),{statusCode:'audio_too_long'});
    const assembled=assembleBookmarkedWav(raw.bytes,request.utterances,raw.events,request.index);
    totalFrames+=assembled.timeline.totalFrames;
    if(totalFrames*1000/SAMPLE_RATE>maxDurationMs)
      throw Object.assign(Error('Render exceeds duration limit'),{statusCode:'audio_duration_limit'});
    clips.push({bytes:assembled.bytes});
    timelines.push(assembled.timeline);
    warnings.push(...qualityWarnings.map(metrics=>({requestIndex:index+1,...metrics})));
    if(typeof onRequest==='function')await onRequest(index+1);
    if(index<requests.length-1||waitAfterLast)await wait(REQUEST_INTERVAL_MS);
  }
  if(totalFrames*1000/SAMPLE_RATE>maxDurationMs)
    throw Object.assign(Error('Render exceeds duration limit'),{statusCode:'audio_duration_limit'});
  const combined=combineWav(clips);
  return {bytes:combined.bytes,durationMs:combined.durationMs,timelines,warnings};
}
