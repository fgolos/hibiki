import { setTimeout as sleep } from 'node:timers/promises';
import { hash } from './mcp-auth.mjs';
import { planFragments,renderAzureFragments,REQUEST_INTERVAL_MS } from './azure-tts.mjs';
import { combineWav,readWav } from './wav.mjs';
import { encodeFinalWavToMp3,MP3_AUDIO_CONTENT_TYPE,MP3_PROCESS_TIMEOUT_MS,preparePublishedMp3 } from './mp3.mjs';
import { renderSdkRequests,SDK_TRANSPORT,SDK_LIMITS,planSdkRequests } from './azure-sdk-tts.mjs';
import { applyAdaptivePauses,bindRequestAudioTimeline,combineAudioTimelines,validateRequestAudioTimeline } from './audio-timeline.mjs';
import { audioStorage,STORAGE_LIMITS } from './storage.mjs';
import { BATCH_SIZE,LONG_RENDER_LIMITS,episodeDurationLimit,longRenderPlan } from './long-render-plan.mjs';
import { claimRenderBatch,completeRenderBatch,claimRenderFinalization,completeRenderJob,completeRenderCleanup,failRenderBatch,updateRenderProgress,markRenderUnknown } from './long-render-jobs.mjs';
import { calculateAdaptivePauseMs,isAdaptiveRecallCue } from './adaptive-recall.mjs';

const batchKey=(id,jobId,index)=>`render-parts/${id}/${jobId}/${index}.wav`;
const timelineKey=(id,jobId,index)=>`render-parts/${id}/${jobId}/${index}.json`;
const evidenceKey=(id,jobId,index)=>`render-evidence/${id}/${jobId}/${index}`;
const ensurePreview=(env,allowLocalDevelopment)=>{if(env.VERCEL_ENV!=='preview'&&!allowLocalDevelopment)throw Error('Rendering disabled outside Preview');};
const deadlineError=()=>Object.assign(Error('Render step deadline exceeded'),{statusCode:'render_deadline'});
function storageOperation(deadline,operation){
  const timeoutMs=Math.min(STORAGE_LIMITS.requestTimeoutMs,deadline-Date.now());
  if(timeoutMs<1)return Promise.reject(deadlineError());
  const controller=new AbortController();
  let timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      reject(deadlineError());
      controller.abort();
    },timeoutMs);
  });
  const pending=Promise.resolve().then(()=>operation({timeoutMs,signal:controller.signal}));
  return Promise.race([pending,timeout]).finally(()=>clearTimeout(timer));
}
function deadlineSql(sql,deadline,reserveMs=0,signal){
  return (strings,...values)=>{
    const timeoutMs=deadline-Date.now()-reserveMs;
    if(timeoutMs<1)return Promise.reject(deadlineError());
    const controller=new AbortController();
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>{
        reject(deadlineError());
        controller.abort();
      },timeoutMs);
    });
    let pending;
    try{
      pending=typeof sql.query==='function'
        ?sql.query(strings.reduce((query,part,index)=>query+(index?`$${index}`:'')+part,''),values,{fetchOptions:{signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal}})
        :sql(strings,...values);
    }catch(error){
      clearTimeout(timer);
      return Promise.reject(error);
    }
    return Promise.race([pending,timeout]).finally(()=>clearTimeout(timer));
  };
}

function deadlineOperation(deadline,operation,controller=new AbortController()){
  const timeoutMs=deadline-Date.now();
  if(timeoutMs<1){controller.abort();return Promise.reject(deadlineError());}
  let timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{reject(deadlineError());controller.abort();},timeoutMs);
  });
  return Promise.race([Promise.resolve().then(()=>operation(controller.signal)),timeout]).finally(()=>clearTimeout(timer));
}

export async function renderBatch(sql,id,jobId,index,{env=process.env,storage=audioStorage,render=renderAzureFragments,renderSdk=renderSdkRequests,wait=sleep,
  stepTimeoutMs=LONG_RENDER_LIMITS.maxProcessingMs,sdkWindowMs,cooldownOverrideMs,allowLocalDevelopment=false}={}){
  ensurePreview(env,allowLocalDevelopment);
  const limits={...LONG_RENDER_LIMITS,maxDurationMs:episodeDurationLimit(env)};
  if(!Number.isInteger(stepTimeoutMs)||stepTimeoutMs<1||stepTimeoutMs>LONG_RENDER_LIMITS.maxProcessingMs)
    throw Error('Invalid render batch timeout');
  if(sdkWindowMs!==undefined&&(renderSdk===renderSdkRequests||!Number.isInteger(sdkWindowMs)||sdkWindowMs<1))
    throw Error('Invalid SDK test window');
  if(cooldownOverrideMs!==undefined&&(!Number.isInteger(cooldownOverrideMs)||cooldownOverrideMs<0))
    throw Error('Invalid test cooldown');
  const stepDeadline=Date.now()+stepTimeoutMs;
  const statusReserveMs=Math.min(STORAGE_LIMITS.requestTimeoutMs,Math.floor(stepTimeoutMs/4));
  const cooldownMs=cooldownOverrideMs??SDK_LIMITS.failureCooldownMs;
  const workDeadline=stepDeadline-statusReserveMs;
  const boundedSql=deadlineSql(sql,workDeadline),statusSql=deadlineSql(sql,stepDeadline);
  let job;
  try{job=await claimRenderBatch(boundedSql,id,jobId,index);}
  catch(error){
    if(error?.message!=='Render batch unavailable: already claimed or job changed'){
      try{await markRenderUnknown(statusSql,id,jobId);}
      catch{throw Error('Render batch claim outcome unknown; investigation state could not be recorded');}
      throw Error('Render batch claim outcome unknown; manual investigation required');
    }
    throw error;
  }
  let renderDone=false,renderStarted=false,completionStarted=false,uploadInFlight=false;
  try{
    if(cooldownOverrideMs!==undefined&&
      (job.transport===SDK_TRANSPORT?renderSdk===renderSdkRequests:render===renderAzureFragments))
      throw Error('Invalid test cooldown');
    const rows=await boundedSql`SELECT e.script FROM episodes e JOIN render_jobs j ON j.episode_id=e.id
      WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND e.status='running'
        AND j.id=${jobId}::uuid AND j.status='running' AND j.stage<>'unknown'`;
    const script=rows[0]?.script;
    if(!script||hash(JSON.stringify(script))!==job.script_hash)throw Error('Render script changed');
    const plan=longRenderPlan(script,job.transport,env);
    if(hash(JSON.stringify({id,jobId,script,plan}))!==job.plan_fingerprint||
      plan.profile!==job.profile||plan.transport!==job.transport||plan.requests!==job.fragment_count||plan.batches!==job.batch_count)
      throw Error('Render plan changed');
    const remaining=limits.maxDurationMs-Number(job.duration_ms)-(plan.adaptivePauseBudgetMs??0);
    if(remaining<=0)throw Object.assign(Error('Render exceeds duration limit'),{statusCode:'audio_duration_limit'});
    const store=storage(env);
    let output,completedUnits;
    if(job.transport===SDK_TRANSPORT){
      const requests=planSdkRequests(script,limits).slice(index,index+1);
      const requestWindow=sdkWindowMs??(SDK_LIMITS.requestTimeoutMs+SDK_LIMITS.partialEvidenceTimeoutMs+SDK_LIMITS.cleanupTimeoutMs+REQUEST_INTERVAL_MS);
      if(workDeadline-Date.now()<requestWindow+cooldownMs)throw deadlineError();
      const renderDeadline=workDeadline-cooldownMs;
      renderStarted=true;
      output=await deadlineOperation(renderDeadline,signal=>renderSdk(requests,env,{...limits,maxDurationMs:remaining},{
        signal,waitAfterLast:true,
        onEvidence:async(evidence,request)=>{
          const base=evidenceKey(id,jobId,request.index);
          uploadInFlight=true;
          await storageOperation(renderDeadline,options=>store.put(base+'.bin',evidence.bytes,'application/octet-stream',{...options,signal:evidence.signal?AbortSignal.any([options.signal,evidence.signal]):options.signal}));
          await storageOperation(renderDeadline,options=>store.put(base+'.json',JSON.stringify({complete:evidence.complete,events:evidence.events}),'application/json',{...options,signal:evidence.signal?AbortSignal.any([options.signal,evidence.signal]):options.signal}));
          uploadInFlight=false;
        },
        onRequest:async completed=>{await updateRenderProgress(deadlineSql(sql,renderDeadline,0,signal),id,jobId,index+completed,'synthesizing')}
      }));
      completedUnits=requests.length;
    }else{
      const fragments=planFragments(script,limits).slice(index*BATCH_SIZE,(index+1)*BATCH_SIZE);
      const renderDeadline=workDeadline;
      if(renderDeadline<=Date.now())throw deadlineError();
      renderStarted=true;
      output=await deadlineOperation(renderDeadline,signal=>render(fragments,env,fetch,{...limits,maxDurationMs:remaining,maxProcessingMs:renderDeadline-Date.now()},{
        signal,waitAfterLast:true,
        onFragment:async completed=>{await updateRenderProgress(deadlineSql(sql,renderDeadline,0,signal),id,jobId,index*BATCH_SIZE+completed,'synthesizing')}
      }));
      completedUnits=fragments.length;
    }
    renderDone=true;
    const warnings=job.transport===SDK_TRANSPORT
      ?output.warnings.map(w=>({...w,requestIndex:w.requestIndex+index}))
      :output.warnings.map(w=>({...w,fragmentIndex:w.fragmentIndex+index*BATCH_SIZE}));
    uploadInFlight=true;
    await storageOperation(workDeadline,options=>store.put(batchKey(id,jobId,index),output.bytes,'audio/wav',options));
    uploadInFlight=false;
    if(job.transport===SDK_TRANSPORT){
      const request=planSdkRequests(script,limits)[index];
      if(!request||request.index!==index||output.timelines?.length!==1)
        throw Error('SDK request output does not match the approved batch');
      const timeline=bindRequestAudioTimeline(output.timelines[0],output.bytes,{
        episodeId:id,jobId,requestIndex:index,planFingerprint:job.plan_fingerprint
      });
      validateRequestAudioTimeline(timeline,output.bytes,request.utterances,{
        episodeId:id,jobId,requestIndex:index,planFingerprint:job.plan_fingerprint
      });
      uploadInFlight=true;
      await storageOperation(workDeadline,options=>store.put(timelineKey(id,jobId,index),JSON.stringify(timeline),'application/json',options));
      uploadInFlight=false;
    }
    completionStarted=true;
    await completeRenderBatch(boundedSql,id,jobId,index,output.durationMs,limits.maxDurationMs,warnings,
      job.transport===SDK_TRANSPORT?index+completedUnits:index*BATCH_SIZE+completedUnits);
    return {completed:index+1,total:job.batch_count};
  }catch(error){
    const code=error?.statusCode;
    if(!renderStarted&&code==='render_deadline'){
      try{await failRenderBatch(statusSql,id,jobId,index,code);}
      catch{throw Error('Render failure outcome unknown; manual investigation required');}
      throw Error('Render batch deadline exceeded before synthesis');
    }
    if(completionStarted||uploadInFlight||code==='render_deadline'||(!renderDone&&!(Number.isInteger(code)||(typeof code==='string'&&/^audio_/.test(code))))) {
      try{await markRenderUnknown(statusSql,id,jobId);}
      catch{throw Error('Render outcome unknown; investigation state could not be recorded');}
      throw Error('Render outcome unknown; manual investigation required');
    }
    if(renderStarted){
      if(stepDeadline-Date.now()<=cooldownMs+statusReserveMs){
        try{await markRenderUnknown(statusSql,id,jobId);}
        catch{throw Error('Render outcome unknown; investigation state could not be recorded');}
        throw Error('Render outcome unknown; insufficient time for cooldown');
      }
      try{await deadlineOperation(stepDeadline-statusReserveMs,()=>wait(cooldownMs));}
      catch{
        try{await markRenderUnknown(statusSql,id,jobId);}
        catch{throw Error('Render cooldown outcome unknown; investigation state could not be recorded');}
        throw Error('Render cooldown outcome unknown; manual investigation required');
      }
    }
    try{await failRenderBatch(statusSql,id,jobId,index,code??'render_batch_failed');}
    catch{throw Error('Render failure outcome unknown; manual investigation required');}
    throw Error('Render batch failed');
  }
}

export async function finalizeRender(sql,id,jobId,{env=process.env,storage=audioStorage,encodeAudio=encodeFinalWavToMp3,stepTimeoutMs=LONG_RENDER_LIMITS.maxFinalizationMs,allowLocalDevelopment=false}={}){
  ensurePreview(env,allowLocalDevelopment);
  const limits={...LONG_RENDER_LIMITS,maxDurationMs:episodeDurationLimit(env)};
  if(!Number.isInteger(stepTimeoutMs)||stepTimeoutMs<1||stepTimeoutMs>LONG_RENDER_LIMITS.maxFinalizationMs)
    throw Error('Invalid render finalization timeout');
  const stepDeadline=Date.now()+stepTimeoutMs;
  const statusReserveMs=Math.min(STORAGE_LIMITS.requestTimeoutMs,Math.floor(stepTimeoutMs/2));
  const workDeadline=stepDeadline-statusReserveMs;
  const boundedSql=deadlineSql(sql,workDeadline);
  const statusSql=deadlineSql(sql,stepDeadline);
  let job;
  try{job=await claimRenderFinalization(boundedSql,id,jobId);}
  catch(error){
    if(error?.message==='Render finalization unavailable: already claimed or incomplete')throw error;
    try{await markRenderUnknown(statusSql,id,jobId);}
    catch{throw Error('Render finalization claim outcome unknown; investigation state could not be recorded');}
    throw Error('Render finalization claim outcome unknown; manual investigation required');
  }
  const store=storage(env);
  let output,activationStarted=false,finalizeStage='reading_parts';
  try{
    const plan=longRenderPlan(job.script,job.transport,env);
    if(hash(JSON.stringify(job.script))!==job.script_hash||
      hash(JSON.stringify({id,jobId,script:job.script,plan}))!==job.plan_fingerprint)
      throw Error('Render plan changed');
    const clips=[],timelines=[];
    const requests=job.transport===SDK_TRANSPORT?planSdkRequests(job.script,limits):null;
    if(requests&&requests.length!==job.batch_count)throw Error('Approved SDK request count changed');
    for(let i=0;i<job.batch_count;i++){
      const bytes=Buffer.from(await storageOperation(workDeadline,options=>store.get(batchKey(id,jobId,i),options)));
      clips.push({bytes});
      if(job.transport===SDK_TRANSPORT){
        const timeline=JSON.parse(Buffer.from(await storageOperation(workDeadline,options=>store.get(timelineKey(id,jobId,i),options))).toString('utf8'));
        validateRequestAudioTimeline(timeline,bytes,requests[i].utterances,{
          episodeId:id,jobId,requestIndex:i,planFingerprint:job.plan_fingerprint
        });
        timelines.push(timeline);
      }
    }
    let adaptivePauseTotalMs=0;
    const adaptiveOutcomes=[];
    const adaptiveCues=job.script.utterances.filter(isAdaptiveRecallCue);
    if(adaptiveCues.length){
      const segmentsById=new Map(timelines.flatMap(timeline=>timeline.segments)
        .map(segment=>[segment.utteranceId,segment]));
      const pausesByRequest=new Map();
      for(const cue of adaptiveCues){
        const answer=segmentsById.get(cue.expectedAnswerId);
        const cueSegment=segmentsById.get(cue.id);
        if(!answer||!cueSegment)throw Error('Adaptive recall answer timeline is incomplete');
        const pauseMs=calculateAdaptivePauseMs(
          answer.speechEndFrame-answer.startFrame,
          cue.adaptiveDifficulty,
          job.script.learnerProficiency
        );
        const answerFrames=answer.speechEndFrame-answer.startFrame;
        if(!pausesByRequest.has(cueSegment.requestIndex))pausesByRequest.set(cueSegment.requestIndex,new Map());
        pausesByRequest.get(cueSegment.requestIndex).set(cue.id,pauseMs);
        adaptivePauseTotalMs+=pauseMs;
        adaptiveOutcomes.push({
          cueUtteranceId:cue.id,
          answerUtteranceId:cue.expectedAnswerId,
          answerFrames,
          difficulty:cue.adaptiveDifficulty,
          proficiency:job.script.learnerProficiency,
          pauseMs
        });
      }
      for(const [requestIndex,pauses] of pausesByRequest){
        const updated=applyAdaptivePauses(clips[requestIndex].bytes,timelines[requestIndex],pauses);
        clips[requestIndex]={bytes:updated.bytes};
        timelines[requestIndex]=updated.timeline;
      }
    }
    if(Date.now()>=workDeadline)throw deadlineError();
    finalizeStage='assembling';
    output=combineWav(clips);
    clips.length=0;
    const sourceFrames=readWav(output.bytes).data.length/2;
    const expectedDurationMs=Number(job.duration_ms)+adaptivePauseTotalMs;
    if(output.durationMs>limits.maxDurationMs||
       Math.abs(output.durationMs-expectedDurationMs)>job.batch_count)throw Error('Invalid combined duration');
    const timeline=job.transport===SDK_TRANSPORT
      ?combineAudioTimelines(timelines,job.script,sourceFrames,output.bytes)
      :null;
    if(timeline)Object.assign(timeline,{episodeId:id,scriptHash:job.script_hash,planFingerprint:job.plan_fingerprint});
    if(adaptiveOutcomes.length){
      if(!timeline)throw Error('Adaptive recall requires an SDK audio timeline');
      const adaptiveRecall={
        policyVersion:plan.adaptiveRecall.version,
        learnerProficiency:job.script.learnerProficiency,
        approvedPlanFingerprint:job.plan_fingerprint,
        cues:adaptiveOutcomes
      };
      timeline.adaptiveRecall={
        ...adaptiveRecall,
        outcomeFingerprint:hash(JSON.stringify([
          job.plan_fingerprint,
          plan.adaptiveRecall.version,
          job.script.learnerProficiency,
          adaptiveOutcomes.map(cue=>[
            cue.cueUtteranceId,
            cue.answerUtteranceId,
            cue.answerFrames,
            cue.difficulty,
            cue.proficiency,
            cue.pauseMs
          ])
        ]))
      };
    }
    finalizeStage='encoding';
    const encodeTimeoutMs=Math.min(MP3_PROCESS_TIMEOUT_MS,workDeadline-Date.now());
    if(encodeTimeoutMs<1)throw deadlineError();
    const encoded=preparePublishedMp3(await encodeAudio(output.bytes,{
      timeoutMs:encodeTimeoutMs
    }),sourceFrames,timeline);
    const publishedKey=`episodes/${id}/${jobId}.mp3`;
    output={durationMs:encoded.durationMs};
    finalizeStage='uploading';
    if(Date.now()>=workDeadline)throw deadlineError();
    await updateRenderProgress(boundedSql,id,jobId,job.fragment_count,'uploading');
    activationStarted=true;
    await storageOperation(workDeadline,options=>store.put(publishedKey,encoded.bytes,MP3_AUDIO_CONTENT_TYPE,options));
    finalizeStage='activating';
    if(Date.now()>=workDeadline)throw deadlineError();
    await updateRenderProgress(boundedSql,id,jobId,job.fragment_count,'activating');
    await completeRenderJob(boundedSql,id,jobId,publishedKey,encoded.durationMs,job.batch_count,job.fragment_count,encoded.audioTimeline,
      job.script,encoded.audioSha256);
    activationStarted=false;
  }catch{
    if(activationStarted){
      try{await markRenderUnknown(statusSql,id,jobId);}
      catch{throw Error('Render activation outcome unknown; investigation state could not be recorded');}
      throw Error('Render activation outcome unknown; manual investigation required');
    }
    await failRenderBatch(statusSql,id,jobId,job.batch_count,`render_finalize_${finalizeStage}`);
    throw Error(`Render finalization failed during ${finalizeStage}`);
  }
  try{
    for(let i=0;i<job.batch_count;i++){
      await storageOperation(stepDeadline,options=>store.delete(batchKey(id,jobId,i),options));
      if(job.transport===SDK_TRANSPORT){
        await storageOperation(stepDeadline,options=>store.delete(timelineKey(id,jobId,i),options));
        await storageOperation(stepDeadline,options=>store.delete(evidenceKey(id,jobId,i)+'.bin',options));
        await storageOperation(stepDeadline,options=>store.delete(evidenceKey(id,jobId,i)+'.json',options));
      }
    }
    if(Date.now()>=stepDeadline)throw deadlineError();
    await completeRenderCleanup(statusSql,id,jobId);
  }catch{
    return {id,jobId,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:true};
  }
  return {id,jobId,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:false};
}
