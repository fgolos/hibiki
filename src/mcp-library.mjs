import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { catalog } from './catalog.mjs';
import { validateScript } from './script.mjs';
import { LIMITS,SPEECH_PROFILE,REQUEST_INTERVAL_MS,planFragments,renderAzure } from './azure-tts.mjs';
import { readWav } from './wav.mjs';
import { encodeFinalWavToMp3,MP3_AUDIO_CONTENT_TYPE,preparePublishedMp3 } from './mp3.mjs';
import { audioStorage } from './storage.mjs';
import { attemptKeys } from './render-keys.mjs';
import { episodeDurationLimit,longRenderPlan } from './long-render-plan.mjs';
import { claimRenderJob,claimRenderBatch,completeRenderBatch,claimRenderFinalization,
  completeRenderJob,completeRenderCleanup,failRenderBatch,markRenderUnknown } from './long-render-jobs.mjs';
import { permanentlyDeleteEpisode } from './permanent-delete.mjs';

async function cleanupFailedAttempt(sql,store,id){
  const rows=await sql`SELECT j.id,j.batch_count,j.transport,j.cleanup_pending
    FROM render_jobs j JOIN episodes e ON e.id=j.episode_id
    WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND e.status='failed'
      AND j.status='failed' AND j.stage='failed'`;
  if(!rows.length)throw Error('Render unavailable: failed attempt requires investigation');
  const job=rows[0];
  if(!job.cleanup_pending)return;
  const keys=attemptKeys(id,job.id,Number(job.batch_count),job.transport);
  for(const key of [keys.candidate,keys.legacyCandidate,...keys.parts])await store.delete(key);
  const cleaned=await sql`UPDATE render_jobs j SET cleanup_pending=false,updated_at=now()
    WHERE j.episode_id=${id}::uuid AND j.id=${job.id}::uuid AND j.status='failed' AND j.stage='failed'
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=j.episode_id AND e.deleted_at IS NULL AND e.status='failed')
    RETURNING j.id`;
  if(!cleaned.length)throw Error('Render unavailable: failed attempt changed during cleanup');
}

export function libraryOps(sql,{origin,env=process.env,render=renderAzure,encodeAudio=encodeFinalWavToMp3,storage=audioStorage,startLongRender,wait=sleep,allowLocalDevelopment=false}={}){
  const c=catalog(sql);
  const link=id=>origin+'/#'+id;
  const renderingAllowed=()=>env.VERCEL_ENV==='preview'||allowLocalDevelopment;
  const publicRow=row=>{const {audio_key,legacy_resume_key,...safe}=row;return {...safe,url:link(row.id)};};
  return {
    async list_episodes(args){return (await c.list(args)).map(publicRow);},
    async get_episode({id}){
      const row=await c.get(id);if(!row)throw Error('Episode not found');
      return publicRow(row);
    },
    async create_episode({script,idempotency_key}){return publicRow(await c.create(script,idempotency_key));},
    list_categories:()=>c.listCategories(),
    async update_metadata({id,title,description,categories}){
      if(title===undefined&&description===undefined&&categories===undefined)throw Error('Provide metadata to change');
      const rows=await sql`UPDATE episodes SET title=coalesce(${title??null},title),description=coalesce(${description??null},description),categories=coalesce(${categories??null}::text[],categories),updated_at=now() WHERE id=${id}::uuid AND deleted_at IS NULL RETURNING id,title,description,categories`;
      if(!rows.length)throw Error('Episode not found');return publicRow(rows[0]);
    },
    async update_script({id,expected_script_token,script}){
      const errors=validateScript(script);if(errors.length)throw Error('Invalid script: '+errors.join('; '));
      const payload=JSON.stringify(script),token=randomUUID();
      const rows=await sql`UPDATE episodes e SET script=${payload}::jsonb,script_token=${token}::uuid,updated_at=now()
        WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND e.script_token=${expected_script_token}::uuid
          AND e.status IN ('draft','failed')
          AND NOT EXISTS(SELECT 1 FROM render_jobs j WHERE j.episode_id=e.id
            AND (j.status IN ('queued','running') OR j.stage='unknown'))
        RETURNING e.id,e.status,e.script_token`;
      if(!rows.length)throw Error('Script conflict or episode is not editable; read the episode');
      return publicRow(rows[0]);
    },
    async delete_episode({id,confirm_title}){
      if(!renderingAllowed())throw Error('Deletion disabled outside Preview');
      return permanentlyDeleteEpisode(sql,storage(env),{id,expectedTitle:confirm_title});
    },
    async prepare_render({id,transport='rest'}){
      if(!renderingAllowed())throw Error('Rendering disabled outside Preview');
      const episode=await c.get(id);
      if(!episode)throw Error('Episode not found');
      if(!['draft','failed'].includes(episode.status))throw Error('Render unavailable: episode is not renderable');
      return {...longRenderPlan(episode.script,transport,env),id:episode.id};
    },
    async render_episode({id,transport='rest',retry=false}){
      if(!renderingAllowed())throw Error('Rendering disabled outside Preview');
      if(!startLongRender&&transport!=='rest')throw Error('Rendering disabled: selected transport requires long rendering');
      const episode=await c.get(id);
      if(!episode)throw Error('Episode not found');
      id=episode.id;
      if((episode.status==='draft'&&retry)||(episode.status==='failed'&&!retry)||
        !['draft','failed'].includes(episode.status))
        throw Error('Render unavailable: use explicit retry only for a failed attempt');
      const script=episode.script;
      if(validateScript(script).length)throw Error('Invalid script: structural validation failed');
      const limits={...LIMITS,profile:SPEECH_PROFILE,maxDurationMs:Math.min(LIMITS.maxDurationMs,episodeDurationLimit(env))};
      if(!startLongRender)planFragments(script,limits);
      const originalPlan=longRenderPlan(script,transport,env);
      const plan=startLongRender?originalPlan:{...originalPlan,batches:1};
      if(retry)await cleanupFailedAttempt(sql,storage(env),id);
      const jobId=randomUUID();
      try{await claimRenderJob(sql,id,jobId,script,plan,{retry});}
      catch(error){
        if(error?.code==='23505')throw Error('Render unavailable: another render is active or unresolved');
        if(error?.message==='Render unavailable: episode changed or previous attempt needs cleanup')throw error;
        try{await markRenderUnknown(sql,id,jobId);}
        catch{throw Error('Render claim outcome unknown; investigation state could not be recorded');}
        throw Error('Render claim outcome unknown; manual investigation required');
      }
      if(startLongRender){
        try{await startLongRender(id,jobId,plan.batches);}
        catch{
          try{await markRenderUnknown(sql,id,jobId);}
          catch{throw Error('Render start outcome unknown; investigation state could not be recorded');}
          throw Error('Render start outcome unknown; manual investigation required');
        }
        return {id,job_id:jobId,status:'queued',url:link(id),requests:plan.requests};
      }
      let claimed=false,uploadStarted=false,completed=false;
      try{
        await claimRenderBatch(sql,id,jobId,0);claimed=true;
        const output=await render(script,env,undefined,limits,{waitAfterLast:true});
        let wav;
        try{wav=readWav(output.bytes);}
        catch{throw Object.assign(Error('Invalid render audio'),{statusCode:'audio_invalid'});}
        const frameDuration=Math.round(wav.data.length/(wav.channels*2)*1000/wav.rate);
        if(wav.channels!==1||wav.rate!==24000||!Number.isInteger(output.durationMs)||
          output.durationMs<=0||output.durationMs>limits.maxDurationMs||frameDuration!==output.durationMs)
          throw Object.assign(Error('Invalid render audio'),{statusCode:'audio_invalid'});
        const sourceFrames=wav.data.length/(wav.channels*2);
        const encoded=preparePublishedMp3(await encodeAudio(output.bytes),sourceFrames,output.timeline??null);
        await completeRenderBatch(sql,id,jobId,0,output.durationMs,limits.maxDurationMs,output.warnings??[],plan.requests);
        await claimRenderFinalization(sql,id,jobId);
        const key=attemptKeys(id,jobId,1,transport).candidate;
        uploadStarted=true;
        await storage(env).put(key,encoded.bytes,MP3_AUDIO_CONTENT_TYPE);
        await completeRenderJob(sql,id,jobId,key,encoded.durationMs,1,plan.requests,encoded.audioTimeline,script,
          encoded.audioSha256);
        completed=true;
        await completeRenderCleanup(sql,id,jobId);
        return {id,job_id:jobId,status:'ready',durationMs:encoded.durationMs,url:link(id),...(output.warnings?.length?{warnings:output.warnings}:{})};
      }catch(error){
        if(completed)return {id,job_id:jobId,status:'ready',url:link(id),cleanupPending:true};
        const code=error?.statusCode;
        if(!claimed||uploadStarted||!(Number.isInteger(code)||(typeof code==='string'&&/^audio_/.test(code)))){
          try{await markRenderUnknown(sql,id,jobId);}
          catch{throw Error('Render outcome unknown; investigation state could not be recorded');}
          throw Error('Render outcome unknown; manual investigation required');
        }
        const fragmentIndex=Number.isInteger(error?.fragmentIndex)&&error.fragmentIndex>=1&&error.fragmentIndex<=limits.maxFragments?error.fragmentIndex:null;
        const metricKeys=['durationMs','longestQuietMs','longestQuietStartMs','quietPercent'];
        const metrics=error?.audioMetrics;
        const diagnostic=fragmentIndex?{fragmentIndex,...(metrics&&metricKeys.every(key=>Number.isFinite(metrics[key]))
          ?Object.fromEntries(metricKeys.map(key=>[key,metrics[key]])):{})}:null;
        try{await wait(REQUEST_INTERVAL_MS);}
        catch{
          try{await markRenderUnknown(sql,id,jobId);}
          catch{throw Error('Render cooldown outcome unknown; investigation state could not be recorded');}
          throw Error('Render cooldown outcome unknown; manual investigation required');
        }
        try{await failRenderBatch(sql,id,jobId,0,code,diagnostic);}
        catch{throw Error('Render failure outcome unknown; manual investigation required');}
        return {id,job_id:jobId,status:'failed',url:link(id),code,...(diagnostic?{diagnostic}:{})};
      }
    }
  };
}
