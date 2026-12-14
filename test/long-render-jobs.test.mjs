import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {longRenderPlan} from '../src/long-render-plan.mjs';
import {SDK_TRANSPORT,planSdkRequests} from '../src/azure-sdk-tts.mjs';
import {assembleBookmarkedWav} from '../src/audio-timeline.mjs';
import {claimRenderJob,claimRenderBatch,updateRenderProgress} from '../src/long-render-jobs.mjs';
import {renderBatch,finalizeRender} from '../src/long-render-worker.mjs';
import {combineWav} from '../src/wav.mjs';
import {libraryOps} from '../src/mcp-library.mjs';
import {hash} from '../src/mcp-auth.mjs';
import {makeServer} from '../api/mcp.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';

const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const other='450f22e6-64f0-4879-9741-6c7d93c2ac28';
const env={VERCEL_ENV:'preview'};
const script={version:1,title:'Lesson',categories:[],utterances:[
 {id:'a',locale:'ru-RU',text:'Скажи.',pauseAfterMs:4000,responseCueBeforePause:true},
 {id:'b',locale:'ja-JP',text:'日本語。'}
]};
function wav(frames=24000){
 const b=Buffer.alloc(44+frames*2);
 b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
 b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
 b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);
 b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(frames*2,40);
 return b;
}
async function setup(){
 const db=new PGlite();
 await db.exec((await readFile(new URL('../db/001_initial.sql',import.meta.url),'utf8')).replaceAll('\\n','\n'));
 await db.exec(await readFile(new URL('../db/003_long_render.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../db/004_render_progress.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../db/005_revision_audio_timeline.sql',import.meta.url),'utf8'));
 const execute=async(query,values)=> (await db.query(query,values)).rows;
 const sql=async(strings,...values)=>{
  const query=strings.reduce((s,part,i)=>s+(i?'$'+i:'')+part,'');
  return execute(query,values);
 };
 sql.query=execute;
 for(const [episode,key] of [[id,'one'],[other,'two']]){
  await sql`INSERT INTO episodes(id,title,idempotency_key) VALUES (${episode}::uuid,'Lesson',${key})`;
  await sql`INSERT INTO episode_revisions(episode_id,revision,script,status,audio_key,duration_ms)
    VALUES (${episode}::uuid,1,${JSON.stringify(script)}::jsonb,'ready','old.wav',1000)`;
  await sql`UPDATE episodes SET active_revision=1 WHERE id=${episode}::uuid`;
  await sql`INSERT INTO episode_revisions(episode_id,revision,script) VALUES (${episode}::uuid,2,${JSON.stringify(script)}::jsonb)`;
 }
 const rows=await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`;
 return {db,sql,script:rows[0].script};
}
function memoryStorage(){
 const objects=new Map();
 return {objects,adapter:()=>({
  put:async(k,b)=>{objects.set(k,Buffer.from(b));},
  get:async k=>{if(!objects.has(k))throw Error('Missing object');return objects.get(k);},
  delete:async k=>{objects.delete(k);}
 })};
}
test('one active job and a batch may be claimed only once',async()=>{
 const {db,sql,script:s}=await setup();
 try{
  const p=longRenderPlan(s);
  const claims=await Promise.allSettled([claimRenderJob(sql,id,2,s,p),claimRenderJob(sql,other,2,s,p)]);
  assert.equal(claims.filter(x=>x.status==='fulfilled').length,1);
  const winner=claims[0].status==='fulfilled'?id:other;
  const batches=await Promise.allSettled([claimRenderBatch(sql,winner,2,0),claimRenderBatch(sql,winner,2,0)]);
  assert.equal(batches.filter(x=>x.status==='fulfilled').length,1);
  const rows=await sql`SELECT count(*)::int AS n FROM render_jobs WHERE status='running'`;
  assert.equal(rows[0].n,1);
 }finally{await db.close();}
});
test('worker refuses to synthesize when the persisted plan fingerprint changes',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  await sql`UPDATE render_jobs SET plan_fingerprint=NULL WHERE episode_id=${id}::uuid AND revision=2`;
  let calls=0;
  await assert.rejects(renderBatch(sql,id,2,0,{env,storage:store.adapter,render:async()=>{
   calls++;return {...combineWav([{bytes:wav()}]),warnings:[]};
  }}),/outcome unknown/);
  const rows=await sql`SELECT e.active_revision,r.status,j.stage FROM episodes e
    JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2
    JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision
    WHERE e.id=${id}::uuid`;
  assert.equal(calls,0);
  assert.equal(rows[0].active_revision,1);
  assert.equal(rows[0].status,'running');
  assert.equal(rows[0].stage,'unknown');
 }finally{await db.close();}
});
test('worker refuses non-Preview rendering before claiming a synthesis batch',async()=>{
 const {db,sql,script:s}=await setup();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  const before=(await sql`SELECT started_batch,stage,progress_version FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  let calls=0;
  await assert.rejects(renderBatch(sql,id,2,0,{
   env:{VERCEL_ENV:'production'},
   render:async()=>{calls++;}
  }),/outside Preview/);
  const job=(await sql`SELECT started_batch,stage,progress_version FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(calls,0);
  assert.deepEqual(job,before);
 }finally{await db.close();}
});
test('finalizer refuses to publish audio when the persisted plan fingerprint changes',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render:async fragments=>({
   ...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),
   warnings:[]
  })});
  await sql`UPDATE render_jobs SET plan_fingerprint=${'x'.repeat(43)} WHERE episode_id=${id}::uuid AND revision=2`;
  await assert.rejects(finalizeRender(sql,id,2,{env,storage:store.adapter}),/failed during reading_parts/);
  const rows=await sql`SELECT e.active_revision,r.status FROM episodes e
    JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`;
  assert.equal(rows[0].active_revision,1);
  assert.equal(rows[0].status,'failed');
  assert.equal(store.objects.has(`episodes/${id}/2.wav`),false);
 }finally{await db.close();}
});
test('render progress is revision scoped and monotonic through reload',async()=>{
 const {db,sql,script:s}=await setup();
 try{
  const p=longRenderPlan(s);
  await claimRenderJob(sql,id,2,s,p);
  let row=(await sql`SELECT stage,completed_fragments,fragment_count,progress_version FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(row.stage,'synthesizing');
  assert.equal(row.completed_fragments,0);
  assert.equal(row.fragment_count,p.requests);
  assert.ok(row.progress_version>=1);
  const ops=libraryOps(sql,{origin:'https://example.test',env});
  const detail=await ops.get_episode({id});
  assert.equal(detail.render_progress.revision,2);
  assert.equal(detail.render_progress.completed_fragments,0);
  const earlier=detail.render_progress.progress_version;
  await sql`UPDATE render_jobs SET stage='assembling',completed_fragments=fragment_count,progress_version=progress_version+1,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=2`;
  await updateRenderProgress(sql,id,2,p.requests,'synthesizing');
  const reloaded=await ops.get_episode({id});
  assert.equal(reloaded.render_progress.stage,'assembling');
  assert.equal(reloaded.render_progress.completed_fragments,p.requests);
  assert.ok(reloaded.render_progress.progress_version>earlier);
 }finally{await db.close();}
});
test('fragment callback writes ordered progress before the batch completes',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  let callbackCount=0;
  const render=async (_fragments,_env,_fetch,_limits,timing)=>{
   await timing.onFragment(1);
   callbackCount++;
   await timing.onFragment(2);
   callbackCount++;
   return {...combineWav([{bytes:wav(),pauseAfterMs:4000,responseCueBeforePause:true},{bytes:wav(),pauseAfterMs:0,responseCueBeforePause:false}]),warnings:[]};
  };
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render});
  const progress=(await sql`SELECT completed_fragments,stage FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(callbackCount,2);
  assert.equal(progress.completed_fragments,2);
  assert.equal(progress.stage,'assembling');
 }finally{await db.close();}
});

test('batch deadline handles stalled SQL and uploads without another submission',async()=>{
 for(const stall of ['claim','select','progress','upload','completion','failure']){
  const {db,sql,script:s}=await setup(),store=memoryStorage();
  try{
   await claimRenderJob(sql,id,2,s,longRenderPlan(s,SDK_TRANSPORT));
   let submissions=0,stalledSignal;
   const blockedSql=async(strings,...values)=>sql(strings,...values);
   blockedSql.query=(query,values,options)=>{
    const shouldStall=(stall==='claim'&&query.includes('SET started_batch='))||
     (stall==='select'&&query.includes('SELECT script FROM episode_revisions'))||
     (stall==='progress'&&query.includes('SET\n      completed_fragments='))||
     (stall==='completion'&&query.includes('SET completed_batches=completed_batches+1'))||
     (stall==='failure'&&query.includes('WITH failed AS'));
    if(shouldStall){
     stalledSignal=options.fetchOptions.signal;
     return new Promise((_,reject)=>stalledSignal.addEventListener('abort',()=>reject(Error('query aborted')),{once:true}));
    }
    return sql.query(query,values,options);
   };
   const adapter=()=>({...store.adapter(),put:async(...args)=>{
    if(stall==='upload')return new Promise(()=>{});
    return store.adapter().put(...args);
   }});
   const renderSdk=async(requests,_env,_limits,timing)=>{
    submissions++;
    if(stall==='progress')await timing.onRequest(1);
    if(stall==='failure')throw Object.assign(Error('Invalid audio'),{statusCode:'audio_invalid'});
    const request=requests[0];
    const events=request.expectedBookmarks.map((marker,i)=>({
     type:'bookmarkReached',id:marker,ticks:Math.round([1000,5000,8000,20000][i]*10000000/24000)
    }));
    const assembled=assembleBookmarkedWav(wav(),request.utterances,events,0);
    return {...assembled,timelines:[assembled.timeline],warnings:[]};
   };
   await assert.rejects(renderBatch(blockedSql,id,2,0,{
    env,storage:adapter,renderSdk,stepTimeoutMs:300,sdkWindowMs:10,cooldownOverrideMs:10
   }),stall==='select'?/deadline exceeded before synthesis/:/outcome unknown/);
   assert.equal(submissions,['claim','select'].includes(stall)?0:1,stall);
   if(stall!=='upload')assert.equal(stalledSignal.aborted,true,stall);
   const row=(await sql`SELECT e.active_revision,j.status,j.stage FROM episodes e
    JOIN render_jobs j ON j.episode_id=e.id AND j.revision=2 WHERE e.id=${id}::uuid`)[0];
   assert.equal(row.active_revision,1,stall);
   assert.equal(row.status,stall==='select'?'failed':'running',stall);
   assert.equal(row.stage,stall==='select'?'failed':stall==='failure'?'synthesizing':'unknown',stall);
   await assert.rejects(claimRenderBatch(sql,id,2,0),/unavailable/);
   assert.equal(submissions,['claim','select'].includes(stall)?0:1,stall);
  }finally{await db.close();}
 }
});

test('batch does not start SDK synthesis if its bounded request cannot fit',async()=>{
 const {db,sql,script:s}=await setup();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s,SDK_TRANSPORT));
  let submissions=0;
  await assert.rejects(renderBatch(sql,id,2,0,{
   env,storage:memoryStorage().adapter,renderSdk:async()=>{submissions++;},
   stepTimeoutMs:200,sdkWindowMs:500,cooldownOverrideMs:10
  }),/deadline exceeded before synthesis/);
  assert.equal(submissions,0);
  const row=(await sql`SELECT e.active_revision,j.stage FROM episodes e
   JOIN render_jobs j ON j.episode_id=e.id AND j.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.equal(row.stage,'failed');
  await claimRenderJob(sql,other,2,s,longRenderPlan(s,SDK_TRANSPORT));
 }finally{await db.close();}
});

test('a late batch completion cannot clear an unknown claim',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s,SDK_TRANSPORT));
  let release,lateQuery,submissions=0;
  const delayedSql=async(strings,...values)=>sql(strings,...values);
  delayedSql.query=(query,values,options)=>{
   if(query.includes('SET completed_batches=completed_batches+1'))
    return new Promise(resolve=>{release=()=>{lateQuery=sql.query(query,values,options);resolve(lateQuery);};});
   return sql.query(query,values,options);
  };
  await assert.rejects(renderBatch(delayedSql,id,2,0,{
   env,storage:store.adapter,stepTimeoutMs:300,sdkWindowMs:10,cooldownOverrideMs:10,
   renderSdk:async requests=>{
    submissions++;
    const request=requests[0],events=request.expectedBookmarks.map((marker,i)=>({
     type:'bookmarkReached',id:marker,ticks:Math.round([1000,5000,8000,20000][i]*10000000/24000)
    }));
    const assembled=assembleBookmarkedWav(wav(),request.utterances,events,0);
    return {...assembled,timelines:[assembled.timeline],warnings:[]};
   }
  }),/outcome unknown/);
  release();
  await lateQuery;
  const row=(await sql`SELECT e.active_revision,j.started_batch,j.completed_batches,j.stage FROM episodes e
   JOIN render_jobs j ON j.episode_id=e.id AND j.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.equal(row.stage,'unknown');
  assert.equal(row.started_batch,0);
  assert.equal(row.completed_batches,0);
  await assert.rejects(claimRenderBatch(sql,id,2,0),/unavailable/);
  assert.equal(submissions,1);
 }finally{await db.close();}
});

test('successful batches publish the complete audio and preserve old audio until finalization',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  let calls=0,renderBudgetMs;
  const render=async (fragments,_env,_fetch,limits)=>{
   renderBudgetMs=limits.maxProcessingMs;
   calls++;const out=combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause})));
   return {...out,warnings:[]};
  };
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render});
  assert.ok(renderBudgetMs>160000);
  const progress=(await sql`SELECT stage,completed_fragments,completed_batches,progress_version FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(progress.stage,'assembling');
  assert.equal(progress.completed_batches,1);
  assert.equal(progress.completed_fragments,longRenderPlan(s).requests);
  assert.ok(progress.progress_version>=3);
  let row=(await sql`SELECT active_revision FROM episodes WHERE id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);assert.equal(calls,1);
  const out=await finalizeRender(sql,id,2,{env,storage:store.adapter});
  assert.equal(out.status,'ready');assert.equal(out.durationMs,6056);assert.equal(out.cleanupPending,false);
  row=(await sql`SELECT e.active_revision,r.status,r.audio_key FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,2);assert.equal(row.status,'ready');
  assert.ok(store.objects.has(row.audio_key));
  assert.equal(store.objects.size,1);
  await assert.rejects(claimRenderJob(sql,id,2,s,longRenderPlan(s)),/unavailable/);
 }finally{await db.close();}
});
test('finalization deadline bounds a stalled object fetch without replacing playable audio',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render:async fragments=>({
   ...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),
   warnings:[]
  })});
  const slowStorage=()=>({...store.adapter(),get:async()=>new Promise(()=>{})});
  const started=Date.now();
  await assert.rejects(finalizeRender(sql,id,2,{env,storage:slowStorage,stepTimeoutMs:150}),/failed during reading_parts/);
  assert.ok(Date.now()-started<250);
  const row=(await sql`SELECT e.active_revision,r.status FROM episodes e
   JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.equal(row.status,'failed');
 }finally{await db.close();}
});

test('finalization deadline aborts a stalled database call before upload or activation',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
  let querySignal;
  const stalledSql=async(strings,...values)=>sql(strings,...values);
  stalledSql.query=(query,values,options)=>{
   if(values.includes('uploading')){
    querySignal=options.fetchOptions.signal;
    return new Promise((_,reject)=>querySignal.addEventListener('abort',()=>reject(Error('query aborted')),{once:true}));
   }
   return sql.query(query,values,options);
  };
  await assert.rejects(finalizeRender(stalledSql,id,2,{env,storage:store.adapter,stepTimeoutMs:80}),/failed during uploading/);
  assert.equal(querySignal.aborted,true);
  const row=(await sql`SELECT e.active_revision,r.status FROM episodes e
   JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.equal(row.status,'failed');
  assert.equal(store.objects.has(`episodes/${id}/2.wav`),false);
 }finally{await db.close();}
});

test('SDK request evidence and revision-bound answer timeline activate atomically',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 const linked={...script,utterances:[
  {id:'cue',locale:'ru-RU',text:'Скажи ответ.',pauseAfterMs:100,responseCueBeforePause:true,expectedAnswerId:'answer'},
  {id:'answer',locale:'ja-JP',text:'答えです。'}
 ]};
 try{
  await sql`UPDATE episode_revisions SET script=${JSON.stringify(linked)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
  const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
  const plan=longRenderPlan(s,SDK_TRANSPORT);
  assert.equal(plan.requests,1);
  await claimRenderJob(sql,id,2,s,plan);
  const request=planSdkRequests(s)[0];
  const events=request.expectedBookmarks.map((marker,index)=>({
   type:'bookmarkReached',id:marker,ticks:Math.round([1000,5000,8000,20000][index]*10000000/24000)
  }));
  const assembled=assembleBookmarkedWav(wav(),request.utterances,events,0);
  const renderSdk=async(_requests,_env,_limits,timing)=>{
   await timing.onEvidence({bytes:wav(),events,complete:true},request);
   await timing.onRequest(1);
   return {...assembled,timelines:[assembled.timeline],warnings:[]};
  };
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,renderSdk});
  let row=(await sql`SELECT active_revision FROM episodes WHERE id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.ok(store.objects.has('render-evidence/'+id+'/2/0.bin'));
  const result=await finalizeRender(sql,id,2,{env,storage:store.adapter});
  assert.equal(result.status,'ready');
  row=(await sql`SELECT e.active_revision,r.audio_timeline,r.audio_key FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,2);
  assert.equal(row.audio_timeline.answerSpans[0].answerUtteranceId,'answer');
  assert.equal(row.audio_timeline.answerSpans[0].frames,12000);
  assert.equal(row.audio_timeline.totalFrames,assembled.timeline.totalFrames);
  assert.equal(row.audio_timeline.audioSha256.length,64);
  const detail=await libraryOps(sql,{origin:'https://example.test',env}).get_episode({id});
  assert.equal(detail.audio_timeline.totalFrames,assembled.timeline.totalFrames);
  assert.equal(store.objects.size,1);
  assert.ok(store.objects.has(row.audio_key));
 }finally{await db.close();}
});

test('adaptive pause uses an answer span from another SDK batch without another synthesis request',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 const adaptive={
  version:1,title:'Adaptive',categories:[],learnerProficiency:'intermediate',
  utterances:Array.from({length:51},(_,index)=>({
   id:`u${index}`,
   locale:index%2?'ja-JP':'ru-RU',
   text:index%2?'日本語です。':'Скажи ответ.'
  }))
 };
 adaptive.utterances[49]={
  id:'cue',locale:'ru-RU',text:'Скажи ответ.',adaptiveDifficulty:'standard',
  responseCueBeforePause:true,expectedAnswerId:'answer'
 };
 adaptive.utterances[50]={id:'answer',locale:'ja-JP',text:'答えです。'};
 let synthesisRequests=0;
 try{
  await sql`UPDATE episode_revisions SET script=${JSON.stringify(adaptive)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
  const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
  const plan=longRenderPlan(s,SDK_TRANSPORT);
  assert.equal(plan.requests,2);
  assert.equal(plan.adaptivePauseBudgetMs,10000);
  await claimRenderJob(sql,id,2,s,plan);
  for(let index=0;index<plan.batches;index++){
   const request=planSdkRequests(s)[index];
   const raw=wav(request.utterances.length===1?72000:24000);
   const ranges=request.utterances.length===1
    ?[[1000,65800]]
    :request.utterances.map((_,position)=>[100+position*200,200+position*200]);
   const events=request.expectedBookmarks.map((marker,eventIndex)=>({
    type:'bookmarkReached',
    id:marker,
    ticks:Math.round(ranges[Math.floor(eventIndex/2)][eventIndex%2]*10000000/24000)
   }));
   const assembled=assembleBookmarkedWav(raw,request.utterances,events,request.index);
   const renderSdk=async(_requests,_env,_limits,timing)=>{
    synthesisRequests+=_requests.length;
    await timing.onEvidence({bytes:raw,events,complete:true},request);
    await timing.onRequest(1);
    return {...assembled,timelines:[assembled.timeline],warnings:[]};
   };
   await renderBatch(sql,id,2,index,{env,storage:store.adapter,renderSdk});
  }
  assert.equal(synthesisRequests,plan.requests);
  const result=await finalizeRender(sql,id,2,{env,storage:store.adapter});
  assert.equal(result.status,'ready');
  assert.equal(result.durationMs,9556);
  const row=(await sql`SELECT e.active_revision,r.audio_timeline FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,2);
  assert.equal(row.audio_timeline.answerSpans[0].frames,64800);
  assert.equal(row.audio_timeline.totalFrames,229344);
  assert.equal(row.audio_timeline.segments[49].endFrame-row.audio_timeline.segments[49].cueEndFrame,132000);
  assert.equal(row.audio_timeline.segments[50].requestIndex,1);
  assert.equal(row.audio_timeline.segments[50].startFrame,158344);
  const adaptiveRecall=row.audio_timeline.adaptiveRecall;
  assert.equal(adaptiveRecall.policyVersion,plan.adaptiveRecall.version);
  assert.equal(adaptiveRecall.approvedPlanFingerprint,hash(JSON.stringify({id,revision:2,script:s,plan})));
  assert.deepEqual(adaptiveRecall.cues,[{
   cueUtteranceId:'cue',answerUtteranceId:'answer',answerFrames:64800,
   difficulty:'standard',proficiency:'intermediate',pauseMs:5500
  }]);
  assert.equal(adaptiveRecall.outcomeFingerprint,hash(JSON.stringify([
   adaptiveRecall.approvedPlanFingerprint,
   adaptiveRecall.policyVersion,
   adaptiveRecall.learnerProficiency,
   adaptiveRecall.cues.map(cue=>[
    cue.cueUtteranceId,cue.answerUtteranceId,cue.answerFrames,
    cue.difficulty,cue.proficiency,cue.pauseMs
   ])
  ])));
 }finally{await db.close();}
});

test('finalization rejects SDK parts not bound to their exact audio, request, revision and frame count',async()=>{
 for(const corruption of ['same-length-wav','wrong-request','wrong-revision','compensating-frames']){
  const {db,sql}=await setup(),store=memoryStorage();
  const many={...script,utterances:Array.from({length:51},(_,i)=>({
   id:`u${i}`,locale:i%2?'ja-JP':'ru-RU',text:i%2?'日本語。':'Ответ.'
  }))};
  try{
   await sql`UPDATE episode_revisions SET script=${JSON.stringify(many)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
   const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
   const plan=longRenderPlan(s,SDK_TRANSPORT);
   assert.equal(plan.requests,2);
   await claimRenderJob(sql,id,2,s,plan);
   for(let index=0;index<plan.requests;index++){
    await renderBatch(sql,id,2,index,{env,storage:store.adapter,renderSdk:async requests=>{
     const request=requests[0];
     const events=request.expectedBookmarks.map((marker,i)=>({
      type:'bookmarkReached',id:marker,ticks:Math.round((i%2?i*100+80:i*100+10)*10000000/24000)
     }));
     const assembled=assembleBookmarkedWav(wav(),request.utterances,events,index);
     return {...assembled,timelines:[assembled.timeline],warnings:[]};
    }});
   }
   const part0=`render-parts/${id}/2/0`;
   const part1=`render-parts/${id}/2/1`;
   if(corruption==='same-length-wav'){
    const changed=Buffer.from(store.objects.get(part0+'.wav'));
    changed[44]=changed[44]^1;
    store.objects.set(part0+'.wav',changed);
   }else{
    const first=JSON.parse(store.objects.get(part0+'.json').toString('utf8'));
    if(corruption==='wrong-request')first.requestIndex=1;
    if(corruption==='wrong-revision')first.revision=99;
    if(corruption==='compensating-frames'){
     const second=JSON.parse(store.objects.get(part1+'.json').toString('utf8'));
     first.totalFrames++;
     second.totalFrames--;
     store.objects.set(part1+'.json',Buffer.from(JSON.stringify(second)));
    }
    store.objects.set(part0+'.json',Buffer.from(JSON.stringify(first)));
   }
   await assert.rejects(finalizeRender(sql,id,2,{env,storage:store.adapter}),/failed during reading_parts/);
   const row=(await sql`SELECT e.active_revision,r.status FROM episodes e
    JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 WHERE e.id=${id}::uuid`)[0];
   assert.equal(row.active_revision,1,corruption);
   assert.equal(row.status,'failed',corruption);
   assert.equal(store.objects.has(`episodes/${id}/2.wav`),false,corruption);
  }finally{await db.close();}
 }
});
test('SDK bookmark failure keeps evidence private and leaves the prior playable revision active',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 const linked={...script,learnerProficiency:'intermediate',utterances:[
  {id:'cue',locale:'ru-RU',text:'Скажи ответ.',adaptiveDifficulty:'standard',responseCueBeforePause:true,expectedAnswerId:'answer'},
  {id:'answer',locale:'ja-JP',text:'答えです。'}
 ]};
 try{
  await sql`UPDATE episode_revisions SET script=${JSON.stringify(linked)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
  const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
  const plan=longRenderPlan(s,SDK_TRANSPORT);
  await claimRenderJob(sql,id,2,s,plan);
  const request=planSdkRequests(s)[0];
  await assert.rejects(renderBatch(sql,id,2,0,{env,storage:store.adapter,wait:async()=>{},
   renderSdk:async(_requests,_env,_limits,timing)=>{
    await timing.onEvidence({bytes:wav(),events:[],complete:true},request);
    throw Object.assign(Error('Invalid markers'),{statusCode:'audio_bookmark_validation'});
   }
  }),/Render batch failed/);
  const row=(await sql`SELECT e.active_revision,r.status,r.audio_timeline,j.status AS job_status
   FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2
   JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);assert.equal(row.status,'failed');assert.equal(row.audio_timeline,null);
  assert.equal(row.job_status,'failed');
  assert.ok(store.objects.has('render-evidence/'+id+'/2/0.bin'));
  assert.ok(store.objects.has('render-evidence/'+id+'/2/0.json'));
 }finally{await db.close();}
});
test('uncertain SDK activation retains the global lock and prior playable revision',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 const linked={...script,utterances:[
  {id:'cue',locale:'ru-RU',text:'Скажи ответ.',pauseAfterMs:100,responseCueBeforePause:true,expectedAnswerId:'answer'},
  {id:'answer',locale:'ja-JP',text:'答えです。'}
 ]};
 try{
  await sql`UPDATE episode_revisions SET script=${JSON.stringify(linked)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
  const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
  const plan=longRenderPlan(s,SDK_TRANSPORT);
  await claimRenderJob(sql,id,2,s,plan);
  const request=planSdkRequests(s)[0];
  const events=request.expectedBookmarks.map((marker,index)=>({
   type:'bookmarkReached',id:marker,ticks:Math.round([1000,5000,8000,20000][index]*10000000/24000)
  }));
  const assembled=assembleBookmarkedWav(wav(),request.utterances,events,0);
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,renderSdk:async(_requests,_env,_limits,timing)=>{
   await timing.onEvidence({bytes:wav(),events,complete:true},request);
   await timing.onRequest(1);
   return {...assembled,timelines:[assembled.timeline],warnings:[]};
  }});
  let activationCalls=0;
  const uncertainSql=async(strings,...values)=>{
   if(strings.join(' ').includes('WITH marked AS')){activationCalls++;throw Error('simulated lost activation response');}
   return sql(strings,...values);
  };
  await assert.rejects(finalizeRender(uncertainSql,id,2,{env,storage:store.adapter}),/activation outcome unknown/);
  const row=(await sql`SELECT e.active_revision,r.status,r.audio_timeline,j.status AS job_status,j.stage
   FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2
   JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision WHERE e.id=${id}::uuid`)[0];
  assert.equal(activationCalls,1);
  assert.equal(row.active_revision,1);assert.equal(row.status,'running');assert.equal(row.audio_timeline,null);
  assert.equal(row.job_status,'running');assert.equal(row.stage,'unknown');
 }finally{await db.close();}
});
test('multi-batch rendering preserves order, cues and pauses across batch boundaries',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 try{
  const many={...script,utterances:Array.from({length:31},(_,i)=>({
   id:String(i),locale:i%2?'ja-JP':'ru-RU',text:i%2?'日。':'Да.',
   ...(i===29?{pauseAfterMs:2000,responseCueBeforePause:true}:{})
  }))};
  await sql`UPDATE episode_revisions SET script=${JSON.stringify(many)}::jsonb WHERE episode_id=${id}::uuid AND revision=2`;
  const s=(await sql`SELECT script FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].script;
  const p=longRenderPlan(s);assert.equal(p.batches,2);
  await claimRenderJob(sql,id,2,s,p);
  const seen=[];
  const render=async fragments=>{
   seen.push(fragments.map(f=>f.utteranceIds[0]));
   return {...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),warnings:[]};
  };
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render});
  await assert.rejects(renderBatch(sql,id,2,0,{env,storage:store.adapter,render}),/already claimed/);
  const firstProgress=(await sql`SELECT stage,completed_fragments FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(firstProgress.stage,'synthesizing');
  assert.equal(firstProgress.completed_fragments,30);
  await renderBatch(sql,id,2,1,{env,storage:store.adapter,render});
  const lastProgress=(await sql`SELECT stage,completed_fragments FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(lastProgress.stage,'assembling');
  assert.equal(lastProgress.completed_fragments,31);
  const out=await finalizeRender(sql,id,2,{env,storage:store.adapter});
  assert.deepEqual(seen.flat(),Array.from({length:31},(_,i)=>String(i)));
  assert.equal(out.durationMs,33056);
 }finally{await db.close();}
});
test('cleanup failure is reported without undoing playable audio',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s));
  const render=async fragments=>({...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),warnings:[]});
  await renderBatch(sql,id,2,0,{env,storage:store.adapter,render});
  const failingStorage=()=>({...store.adapter(),delete:async()=>{throw Error('cleanup unavailable');}});
  const result=await finalizeRender(sql,id,2,{env,storage:failingStorage});
  assert.equal(result.status,'ready');assert.equal(result.cleanupPending,true);
  const row=(await sql`SELECT e.active_revision,j.cleanup_pending FROM episodes e JOIN render_jobs j ON j.episode_id=e.id AND j.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,2);assert.equal(row.cleanup_pending,true);
 }finally{await db.close();}
});
test('known failure preserves old audio and unknown outcome retains the global lock',async()=>{
 for(const known of [true,false]){
  const {db,sql,script:s}=await setup();
  try{
   await claimRenderJob(sql,id,2,s,longRenderPlan(s));
   let calls=0,waited=0;
   await assert.rejects(renderBatch(sql,id,2,0,{env,storage:memoryStorage().adapter,
    render:async()=>{calls++;throw Object.assign(Error('provider failure'),known?{statusCode:429}:{});},
    wait:async ms=>{waited+=ms;}}));
   const row=(await sql`SELECT e.active_revision,r.status,j.status AS job_status,j.started_batch,j.stage FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id AND r.revision=2 JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision WHERE e.id=${id}::uuid`)[0];
   assert.equal(calls,1);assert.equal(row.active_revision,1);
   assert.equal(row.status,known?'failed':'running');assert.equal(row.job_status,known?'failed':'running');
   assert.equal(row.stage,known?'failed':'unknown');
   assert.equal(waited,known?60000:0);
   if(!known)await assert.rejects(claimRenderJob(sql,other,2,s,longRenderPlan(s)),/unavailable/);
  }finally{await db.close();}
 }
});
test('direct render starts the revision once without a prepared plan',async()=>{
 const {db,sql}=await setup();
 const preview={...env,HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
 let starts=0;
 const ops=libraryOps(sql,{env:preview,origin:'https://example.test',startLongRender:async()=>{starts++;}});
 try{
  const [a,b]=await Promise.allSettled([
   ops.render_episode({id,revision:2}),
   ops.render_episode({id,revision:2})
  ]);
  assert.ok([a,b].some(r=>r.status==='fulfilled'&&r.value.status==='running'));
  assert.equal(starts,1);
 }finally{await db.close();}
});
test('authenticated MCP client creates and renders an episode without preparation',async()=>{
 const {db,sql}=await setup(),store=memoryStorage();
 const starts=[];
 const ops=libraryOps(sql,{env,origin:'https://example.test',startLongRender:async(...args)=>{starts.push(args);}});
 const server=makeServer({claims:{scope:'library.read library.write'},ops,challenge:()=>''});
 const client=new Client({name:'test',version:'1'});
 const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
 try{
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const create=await client.callTool({name:'create_episode',arguments:{script,idempotency_key:'direct-render'}});
  assert.notEqual(create.isError,true);
  const episode=JSON.parse(create.content[0].text);
  const render=await client.callTool({name:'render_episode',arguments:{id:episode.id,revision:episode.revision}});
  assert.notEqual(render.isError,true);
  assert.equal(JSON.parse(render.content[0].text).status,'running');
  const duplicate=await client.callTool({name:'render_episode',arguments:{id:episode.id,revision:episode.revision}});
  assert.notEqual(duplicate.isError,true);
  assert.equal(starts.length,1);
  const running=await client.callTool({name:'get_episode',arguments:{id:episode.id}});
  assert.equal(JSON.parse(running.content[0].text).render_progress.status,'running');
  await renderBatch(sql,episode.id,episode.revision,0,{env,storage:store.adapter,render:async fragments=>({
   ...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),
   warnings:[]
  })});
  await finalizeRender(sql,episode.id,episode.revision,{env,storage:store.adapter});
  const ready=await client.callTool({name:'get_episode',arguments:{id:episode.id}});
  const result=JSON.parse(ready.content[0].text);
  assert.equal(result.status,'ready');
  assert.equal(result.active_revision,episode.revision);
  assert.equal(result.render_progress.status,'ready');
 }finally{
  await client.close();
  await server.close();
  await db.close();
 }
});
test('configured duration limit is applied before and during a render',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 const limited={...env,HIBIKI_MAX_EPISODE_DURATION_MS:'7000'};
 try{
  const plan=longRenderPlan(s,'rest',limited);
  await claimRenderJob(sql,id,2,s,plan);
  let actualLimit;
  await renderBatch(sql,id,2,0,{env:limited,storage:store.adapter,render:async(fragments,_env,_fetch,limits)=>{
   actualLimit=limits.maxDurationMs;
   return {...combineWav(fragments.map(f=>({bytes:wav(),pauseAfterMs:f.pauseAfterMs,responseCueBeforePause:f.responseCueBeforePause}))),warnings:[]};
  }});
  assert.equal(actualLimit,7000);
  const result=await finalizeRender(sql,id,2,{env:limited,storage:store.adapter});
  assert.ok(result.durationMs<=7000);
 }finally{await db.close();}
});
test('a batch exceeding the configured duration cannot replace playable audio',async()=>{
 const {db,sql,script:s}=await setup(),store=memoryStorage();
 const limited={...env,HIBIKI_MAX_EPISODE_DURATION_MS:'7000'};
 try{
  await claimRenderJob(sql,id,2,s,longRenderPlan(s,'rest',limited));
  await assert.rejects(renderBatch(sql,id,2,0,{env:limited,storage:store.adapter,render:async()=>({
   ...combineWav([{bytes:wav(24000*8)}]),warnings:[]
  })}),/outcome unknown/);
  const row=(await sql`SELECT e.active_revision,j.stage FROM episodes e JOIN render_jobs j ON j.episode_id=e.id AND j.revision=2 WHERE e.id=${id}::uuid`)[0];
  assert.equal(row.active_revision,1);
  assert.equal(row.stage,'unknown');
  assert.equal(store.objects.has(`episodes/${id}/2.wav`),false);
 }finally{await db.close();}
});
test('invalid duration configuration refuses to claim a workflow job',async()=>{
 const {db,sql}=await setup();
 const preview={...env,HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
 let starts=0;
 try{
  const ops=libraryOps(sql,{env:{...preview,HIBIKI_MAX_EPISODE_DURATION_MS:'0'},origin:'https://example.test',startLongRender:async()=>{starts++;}});
  await assert.rejects(ops.render_episode({id,revision:2,transport:SDK_TRANSPORT}),/Invalid HIBIKI_MAX_EPISODE_DURATION_MS/);
  const row=(await sql`SELECT status FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0];
  const jobs=(await sql`SELECT count(*)::int AS count FROM render_jobs`)[0];
  assert.equal(starts,0);
  assert.equal(row.status,'queued');
  assert.equal(jobs.count,0);
 }finally{await db.close();}
});
test('SDK transport selection is stored and REST remains the default',async()=>{
 const {db,sql}=await setup();
 const preview={...env,HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
 let starts=0;
 const ops=libraryOps(sql,{env:preview,origin:'https://example.test',startLongRender:async()=>{starts++;}});
 try{
  const rest=await ops.prepare_render({id,revision:2});
  assert.equal(rest.transport,'rest');
  const sdk=await ops.prepare_render({id,revision:2,transport:SDK_TRANSPORT});
  assert.equal(sdk.transport,SDK_TRANSPORT);
  await ops.render_episode({id,revision:2,transport:SDK_TRANSPORT});
  assert.equal(starts,1);
  const row=(await sql`SELECT transport FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(row.transport,SDK_TRANSPORT);
 }finally{await db.close();}
});
test('explicit SDK selection cannot fall through to the legacy REST renderer',async()=>{
 const {db,sql}=await setup();
 const preview={...env,HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
 let renderCalls=0,storageCalls=0;
 const ops=libraryOps(sql,{env:preview,origin:'https://example.test',
  render:async()=>{renderCalls++;return {...combineWav([{bytes:wav()}]),warnings:[]};},
  storage:()=>{storageCalls++;return memoryStorage().adapter();}
 });
 try{
  await assert.rejects(ops.render_episode({id,revision:2,transport:SDK_TRANSPORT}),/requires long rendering/);
  const row=(await sql`SELECT status FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0];
  assert.equal(row.status,'queued');
  assert.equal(renderCalls,0);
  assert.equal(storageCalls,0);
 }finally{await db.close();}
});
test('an uncertain workflow start never frees the job for another render',async()=>{
 const {db,sql}=await setup();
 const preview={...env,HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
 const ops=libraryOps(sql,{env:preview,origin:'https://example.test',startLongRender:async()=>{throw Error('timeout');}});
 try{
  await assert.rejects(ops.render_episode({id,revision:2}),/outcome unknown/);
  await assert.rejects(ops.render_episode({id:other,revision:2}),/another render is running/);
 }finally{await db.close();}
});
