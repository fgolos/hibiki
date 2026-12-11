import { setTimeout as sleep } from 'node:timers/promises';
import { hash } from './mcp-auth.mjs';
import { planFragments,renderAzureFragments } from './azure-tts.mjs';
import { combineWav,readWav } from './wav.mjs';
import { renderSdkRequests,SDK_TRANSPORT,planSdkRequests } from './azure-sdk-tts.mjs';
import { bindRequestAudioTimeline,combineAudioTimelines,validateRequestAudioTimeline } from './audio-timeline.mjs';
import { audioStorage,STORAGE_LIMITS } from './storage.mjs';
import { BATCH_SIZE,LONG_RENDER_LIMITS,longRenderPlan } from './long-render-plan.mjs';
import { claimRenderBatch,completeRenderBatch,claimRenderFinalization,completeRenderJob,completeRenderCleanup,failRenderBatch,updateRenderProgress,markRenderUnknown } from './long-render-jobs.mjs';

const batchKey=(id,revision,index)=>`render-parts/${id}/${revision}/${index}.wav`;
const timelineKey=(id,revision,index)=>`render-parts/${id}/${revision}/${index}.json`;
const evidenceKey=(id,revision,index)=>`render-evidence/${id}/${revision}/${index}`;
const ensurePreview=env=>{if(env.VERCEL_ENV!=='preview')throw Error('Rendering disabled outside Preview');};
const deadlineError=()=>Object.assign(Error('Render step deadline exceeded'),{statusCode:'render_deadline'});
function storageOperation(deadline,operation){
  const timeoutMs=Math.min(STORAGE_LIMITS.requestTimeoutMs,deadline-Date.now());
  if(timeoutMs<1)return Promise.reject(deadlineError());
  const controller=new AbortController();
  let timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      controller.abort();
      reject(deadlineError());
    },timeoutMs);
  });
  const pending=Promise.resolve().then(()=>operation({timeoutMs,signal:controller.signal}));
  return Promise.race([pending,timeout]).finally(()=>clearTimeout(timer));
}
function deadlineSql(sql,deadline,reserveMs=0){
  return (strings,...values)=>{
    const timeoutMs=deadline-Date.now()-reserveMs;
    if(timeoutMs<1)return Promise.reject(deadlineError());
    const controller=new AbortController();
    let timer;
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>{
        controller.abort();
        reject(deadlineError());
      },timeoutMs);
    });
    let pending;
    try{
      pending=typeof sql.query==='function'
        ?sql.query(strings.reduce((query,part,index)=>query+(index?`$${index}`:'')+part,''),values,{fetchOptions:{signal:controller.signal}})
        :sql(strings,...values);
    }catch(error){
      clearTimeout(timer);
      return Promise.reject(error);
    }
    return Promise.race([pending,timeout]).finally(()=>clearTimeout(timer));
  };
}

export async function renderBatch(sql,id,revision,index,{env=process.env,storage=audioStorage,render=renderAzureFragments,renderSdk=renderSdkRequests,wait=sleep}={}){
  ensurePreview(env);
  const stepDeadline=Date.now()+LONG_RENDER_LIMITS.maxProcessingMs;
  const job=await claimRenderBatch(sql,id,revision,index);
  let renderDone=false;
  try{
    const rows=await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'`;
    const script=rows[0]?.script;
    if(!script||hash(JSON.stringify(script))!==job.script_hash)throw Error('Render script changed');
    const plan=longRenderPlan(script,job.transport);
    if(hash(JSON.stringify({id,revision,script,plan}))!==job.plan_fingerprint||
      plan.profile!==job.profile||plan.transport!==job.transport||plan.requests!==job.fragment_count||plan.batches!==job.batch_count)
      throw Error('Render plan changed');
    const remaining=LONG_RENDER_LIMITS.maxDurationMs-Number(job.duration_ms);
    if(remaining<=0)throw Object.assign(Error('Render exceeds duration limit'),{statusCode:'audio_duration_limit'});
    const store=storage(env);
    let output,completedUnits;
    if(job.transport===SDK_TRANSPORT){
      const requests=planSdkRequests(script,LONG_RENDER_LIMITS).slice(index,index+1);
      output=await renderSdk(requests,env,{...LONG_RENDER_LIMITS,maxDurationMs:remaining},{
        waitAfterLast:true,
        onEvidence:async(evidence,request)=>{
          const base=evidenceKey(id,revision,request.index);
          await store.put(base+'.bin',evidence.bytes,'application/octet-stream',{signal:evidence.signal});
          await store.put(base+'.json',JSON.stringify({complete:evidence.complete,events:evidence.events}),'application/json',{signal:evidence.signal});
        },
        onRequest:async completed=>{await updateRenderProgress(sql,id,revision,index+completed,'synthesizing')}
      });
      completedUnits=requests.length;
    }else{
      const fragments=planFragments(script,LONG_RENDER_LIMITS).slice(index*BATCH_SIZE,(index+1)*BATCH_SIZE);
      output=await render(fragments,env,fetch,{...LONG_RENDER_LIMITS,maxDurationMs:remaining},{
        waitAfterLast:true,
        onFragment:async completed=>{await updateRenderProgress(sql,id,revision,index*BATCH_SIZE+completed,'synthesizing')}
      });
      completedUnits=fragments.length;
    }
    renderDone=true;
    const warnings=job.transport===SDK_TRANSPORT
      ?output.warnings.map(w=>({...w,requestIndex:w.requestIndex+index}))
      :output.warnings.map(w=>({...w,fragmentIndex:w.fragmentIndex+index*BATCH_SIZE}));
    await storageOperation(stepDeadline,options=>store.put(batchKey(id,revision,index),output.bytes,'audio/wav',options));
    if(job.transport===SDK_TRANSPORT){
      const request=planSdkRequests(script,LONG_RENDER_LIMITS)[index];
      if(!request||request.index!==index||output.timelines?.length!==1)
        throw Error('SDK request output does not match the approved batch');
      const timeline=bindRequestAudioTimeline(output.timelines[0],output.bytes,{
        episodeId:id,revision,requestIndex:index,planFingerprint:job.plan_fingerprint
      });
      validateRequestAudioTimeline(timeline,output.bytes,request.utterances,{
        episodeId:id,revision,requestIndex:index,planFingerprint:job.plan_fingerprint
      });
      await storageOperation(stepDeadline,options=>store.put(timelineKey(id,revision,index),JSON.stringify(timeline),'application/json',options));
    }
    await completeRenderBatch(sql,id,revision,index,output.durationMs,LONG_RENDER_LIMITS.maxDurationMs,warnings,
      job.transport===SDK_TRANSPORT?index+completedUnits:index*BATCH_SIZE+completedUnits);
    return {completed:index+1,total:job.batch_count};
  }catch(error){
    const code=error?.statusCode;
    if(!renderDone&&!(Number.isInteger(code)||(typeof code==='string'&&/^(audio_|render_deadline)/.test(code)))) {
      await markRenderUnknown(sql,id,revision).catch(()=>{});
      throw Error('Render outcome unknown; manual investigation required');
    }
    // Keep the global claim until the rolling F0 window has cleared.
    await wait(60000);
    await failRenderBatch(sql,id,revision,index,code??'render_batch_failed');
    throw Error('Render batch failed');
  }
}

export async function finalizeRender(sql,id,revision,{env=process.env,storage=audioStorage,stepTimeoutMs=LONG_RENDER_LIMITS.maxFinalizationMs}={}){
  ensurePreview(env);
  if(!Number.isInteger(stepTimeoutMs)||stepTimeoutMs<1||stepTimeoutMs>LONG_RENDER_LIMITS.maxFinalizationMs)
    throw Error('Invalid render finalization timeout');
  const stepDeadline=Date.now()+stepTimeoutMs;
  const statusReserveMs=Math.min(STORAGE_LIMITS.requestTimeoutMs,Math.floor(stepTimeoutMs/2));
  const workDeadline=stepDeadline-statusReserveMs;
  const boundedSql=deadlineSql(sql,workDeadline);
  const statusSql=deadlineSql(sql,stepDeadline);
  let job;
  try{job=await claimRenderFinalization(boundedSql,id,revision);}
  catch(error){
    if(Date.now()>=workDeadline||error?.statusCode==='render_deadline'){
      try{await markRenderUnknown(statusSql,id,revision);}
      catch{throw Error('Render finalization claim outcome unknown; investigation state could not be recorded');}
      throw Error('Render finalization claim outcome unknown; manual investigation required');
    }
    throw error;
  }
  const store=storage(env);
  let output,activationStarted=false,finalizeStage='reading_parts';
  try{
    const plan=longRenderPlan(job.script,job.transport);
    if(hash(JSON.stringify({id,revision,script:job.script,plan}))!==job.plan_fingerprint)
      throw Error('Render plan changed');
    const clips=[],timelines=[];
    const requests=job.transport===SDK_TRANSPORT?planSdkRequests(job.script,LONG_RENDER_LIMITS):null;
    if(requests&&requests.length!==job.batch_count)throw Error('Approved SDK request count changed');
    for(let i=0;i<job.batch_count;i++){
      const bytes=Buffer.from(await storageOperation(workDeadline,options=>store.get(batchKey(id,revision,i),options)));
      clips.push({bytes});
      if(job.transport===SDK_TRANSPORT){
        const timeline=JSON.parse(Buffer.from(await storageOperation(workDeadline,options=>store.get(timelineKey(id,revision,i),options))).toString('utf8'));
        validateRequestAudioTimeline(timeline,bytes,requests[i].utterances,{
          episodeId:id,revision,requestIndex:i,planFingerprint:job.plan_fingerprint
        });
        timelines.push(timeline);
      }
    }
    if(Date.now()>=workDeadline)throw deadlineError();
    finalizeStage='assembling';
    output=combineWav(clips);
    if(output.durationMs>LONG_RENDER_LIMITS.maxDurationMs||
       Math.abs(output.durationMs-Number(job.duration_ms))>job.batch_count)throw Error('Invalid combined duration');
    const timeline=job.transport===SDK_TRANSPORT
      ?combineAudioTimelines(timelines,job.script,readWav(output.bytes).data.length/2,output.bytes)
      :null;
    const key=`episodes/${id}/${revision}.wav`;
    finalizeStage='uploading';
    if(Date.now()>=workDeadline)throw deadlineError();
    await updateRenderProgress(boundedSql,id,revision,job.fragment_count,'uploading');
    await storageOperation(workDeadline,options=>store.put(key,output.bytes,'audio/wav',options));
    finalizeStage='activating';
    if(Date.now()>=workDeadline)throw deadlineError();
    await updateRenderProgress(boundedSql,id,revision,job.fragment_count,'activating');
    activationStarted=true;
    await completeRenderJob(boundedSql,id,revision,key,output.durationMs,job.batch_count,job.fragment_count,timeline);
    activationStarted=false;
  }catch{
    if(activationStarted){
      try{await markRenderUnknown(statusSql,id,revision);}
      catch{throw Error('Render activation outcome unknown; investigation state could not be recorded');}
      throw Error('Render activation outcome unknown; manual investigation required');
    }
    await failRenderBatch(statusSql,id,revision,job.batch_count,`render_finalize_${finalizeStage}`);
    throw Error(`Render finalization failed during ${finalizeStage}`);
  }
  try{
    for(let i=0;i<job.batch_count;i++){
      await storageOperation(stepDeadline,options=>store.delete(batchKey(id,revision,i),options));
      if(job.transport===SDK_TRANSPORT){
        await storageOperation(stepDeadline,options=>store.delete(timelineKey(id,revision,i),options));
        await storageOperation(stepDeadline,options=>store.delete(evidenceKey(id,revision,i)+'.bin',options));
        await storageOperation(stepDeadline,options=>store.delete(evidenceKey(id,revision,i)+'.json',options));
      }
    }
    if(Date.now()>=stepDeadline)throw deadlineError();
    await completeRenderCleanup(statusSql,id,revision);
  }catch{
    return {id,revision,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:true};
  }
  return {id,revision,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:false};
}
