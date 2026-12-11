import { setTimeout as sleep } from 'node:timers/promises';
import { hash } from './mcp-auth.mjs';
import { planFragments,renderAzureFragments } from './azure-tts.mjs';
import { combineWav } from './wav.mjs';
import { audioStorage } from './storage.mjs';
import { BATCH_SIZE,LONG_RENDER_LIMITS,longRenderPlan } from './long-render-plan.mjs';
import { claimRenderBatch,completeRenderBatch,claimRenderFinalization,completeRenderJob,completeRenderCleanup,failRenderBatch,updateRenderProgress,markRenderUnknown } from './long-render-jobs.mjs';

const batchKey=(id,revision,index)=>`render-parts/${id}/${revision}/${index}.wav`;
const ensurePreview=env=>{if(env.VERCEL_ENV!=='preview')throw Error('Rendering disabled outside Preview');};

export async function renderBatch(sql,id,revision,index,{env=process.env,storage=audioStorage,render=renderAzureFragments,wait=sleep}={}){
  ensurePreview(env);
  const job=await claimRenderBatch(sql,id,revision,index);
  let renderDone=false;
  try{
    const rows=await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'`;
    const script=rows[0]?.script;
    if(!script||hash(JSON.stringify(script))!==job.script_hash)throw Error('Render script changed');
    const plan=longRenderPlan(script);
    if(plan.profile!==job.profile||plan.requests!==job.fragment_count||plan.batches!==job.batch_count)
      throw Error('Render plan changed');
    const fragments=planFragments(script,LONG_RENDER_LIMITS).slice(index*BATCH_SIZE,(index+1)*BATCH_SIZE);
    const remaining=LONG_RENDER_LIMITS.maxDurationMs-Number(job.duration_ms);
    if(remaining<=0)throw Object.assign(Error('Render exceeds duration limit'),{statusCode:'audio_duration_limit'});
    const output=await render(fragments,env,fetch,{...LONG_RENDER_LIMITS,maxDurationMs:remaining},{
      waitAfterLast:true,
      onFragment:completed=>{void updateRenderProgress(sql,id,revision,index*BATCH_SIZE+completed,'synthesizing').catch(()=>{})}
    });
    renderDone=true;
    const warnings=output.warnings.map(w=>({...w,fragmentIndex:w.fragmentIndex+index*BATCH_SIZE}));
    await storage(env).put(batchKey(id,revision,index),output.bytes,'audio/wav');
    await completeRenderBatch(sql,id,revision,index,output.durationMs,LONG_RENDER_LIMITS.maxDurationMs,warnings,index*BATCH_SIZE+fragments.length);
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

export async function finalizeRender(sql,id,revision,{env=process.env,storage=audioStorage}={}){
  ensurePreview(env);
  const job=await claimRenderFinalization(sql,id,revision),store=storage(env);
  let output;
  try{
    const clips=[];
    for(let i=0;i<job.batch_count;i++)clips.push({bytes:await store.get(batchKey(id,revision,i))});
    output=combineWav(clips);
    if(output.durationMs>LONG_RENDER_LIMITS.maxDurationMs||
       Math.abs(output.durationMs-Number(job.duration_ms))>job.batch_count)throw Error('Invalid combined duration');
    const key=`episodes/${id}/${revision}.wav`;
    await updateRenderProgress(sql,id,revision,job.fragment_count,'uploading');
    await store.put(key,output.bytes,'audio/wav');
    await updateRenderProgress(sql,id,revision,job.fragment_count,'activating');
    await completeRenderJob(sql,id,revision,key,output.durationMs,job.batch_count,job.fragment_count);
  }catch(error){
    await failRenderBatch(sql,id,revision,job.batch_count,'render_finalize_failed');
    throw Error('Render finalization failed');
  }
  try{
    for(let i=0;i<job.batch_count;i++)await store.delete(batchKey(id,revision,i));
    await completeRenderCleanup(sql,id,revision);
  }catch{
    return {id,revision,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:true};
  }
  return {id,revision,status:'ready',durationMs:output.durationMs,warnings:job.warnings,cleanupPending:false};
}
