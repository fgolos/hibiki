import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setupSingleEpisodeDb as setup} from './fixtures/single-episode-db.mjs';
import {libraryOps as createLibraryOps} from '../src/mcp-library.mjs';
import {renderBatch,finalizeRender as finalizeRenderImpl} from '../src/long-render-worker.mjs';
import {updateRenderProgress} from '../src/long-render-jobs.mjs';
import {permanentlyDeleteEpisode} from '../src/permanent-delete.mjs';
import {FAKE_MP3_BYTES,encodeFakeMp3} from './fixtures/fake-mp3-encoder.mjs';

const script={version:1,title:'Fixture',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'}]};
const env={VERCEL_ENV:'preview'};
const libraryOps=(sql,options={})=>createLibraryOps(sql,{encodeAudio:encodeFakeMp3,...options});
const finalizeRender=(sql,id,jobId,options={})=>finalizeRenderImpl(sql,id,jobId,{encodeAudio:encodeFakeMp3,...options});
function wav(){
  const bytes=Buffer.alloc(44+48000);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(24000,24);bytes.writeUInt32LE(48000,28);bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(48000,40);
  return bytes;
}
test('draft edit uses a script token; metadata remains independently editable after publication',async()=>{
  const {db,sql,store,objects,contentTypes}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    const created=await ops.create_episode({script,idempotency_key:'one'});
    assert.equal(created.status,'draft');
    const edited={...script,utterances:[{...script.utterances[0],text:'新しい文章'}]};
    const changed=await ops.update_script({id:created.id,expected_script_token:created.script_token,script:edited});
    await assert.rejects(ops.update_script({id:created.id,expected_script_token:created.script_token,script}),/conflict/);
    assert.equal((await ops.create_episode({script,idempotency_key:'one'})).id,created.id);
    const result=await ops.render_episode({id:created.id});
    assert.equal(result.status,'ready');
    const row=(await sql`SELECT * FROM episodes WHERE id=${created.id}::uuid`)[0];
    assert.equal(row.audio_sha256,createHash('sha256').update(FAKE_MP3_BYTES).digest('hex'));
    assert.ok(objects.has(row.audio_key));
    assert.equal(row.audio_key.endsWith('.mp3'),true);
    assert.equal(contentTypes.get(row.audio_key),'audio/mpeg');
    assert.deepEqual(row.script,edited);
    assert.equal(row.audio_timeline,null);
    await assert.rejects(ops.update_script({id:created.id,expected_script_token:changed.script_token,script}),/not editable/);
    await assert.rejects(ops.render_episode({id:created.id}),/unavailable/);
    await ops.update_metadata({id:created.id,title:'Renamed'});
    assert.equal((await ops.get_episode({id:created.id})).title,'Renamed');
  }finally{await db.close()}
});

test('failed attempts need explicit retry, cleanup and a fresh job identity',async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    let calls=0;
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,wait:async()=>{},
      render:async()=>{if(!calls++)throw Object.assign(Error('bad fixture'),{statusCode:'audio_invalid'});
        return {bytes:wav(),durationMs:1000,warnings:[]}}});
    const created=await ops.create_episode({script,idempotency_key:'retry'});
    const failed=await ops.render_episode({id:created.id});
    assert.equal(failed.status,'failed');
    await assert.rejects(ops.render_episode({id:created.id}),/explicit retry/);
    const ready=await ops.render_episode({id:created.id,retry:true});
    assert.equal(ready.status,'ready');
    assert.notEqual(ready.job_id,failed.job_id);
    assert.equal(objects.size,1);
    await assert.rejects(updateRenderProgress(sql,created.id,failed.job_id,1),/could not be recorded/);
  }finally{await db.close()}
});

test('invalid short-render WAV fails without publishing or leaving an unknown job',async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    let waited=0;
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,wait:async ms=>{waited+=ms;
      assert.equal((await sql`SELECT status FROM episodes WHERE id=${episodeId}::uuid`)[0].status,'running')},
      render:async()=>({bytes:Buffer.alloc(10),durationMs:1000,warnings:[]})});
    const episode=await ops.create_episode({script,idempotency_key:'invalid-wav'});
    const episodeId=episode.id;
    const result=await ops.render_episode({id:episode.id});
    assert.equal(result.status,'failed');assert.equal(result.code,'audio_invalid');
    assert.equal(waited,3500);
    assert.equal((await ops.get_episode({id:episode.id})).status,'failed');
    assert.equal(objects.size,0);
  }finally{await db.close()}
});

test('short-render MP3 encoding failure leaves audio unpublished and marks the episode failed',async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,wait:async()=>{},
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]}),
      encodeAudio:async()=>{throw Object.assign(Error('encoder unavailable'),{statusCode:'audio_encode_failed'})}});
    const episode=await ops.create_episode({script,idempotency_key:'encoding-failure'});
    const result=await ops.render_episode({id:episode.id});
    assert.equal(result.status,'failed');
    assert.equal(result.code,'audio_encode_failed');
    assert.equal((await sql`SELECT audio_key,audio_sha256,status FROM episodes WHERE id=${episode.id}::uuid`)[0].audio_key,null);
    assert.equal(objects.size,0);
  }finally{await db.close()}
});

test('short-render cooldown failure leaves the global job unresolved',async()=>{
  const {db,sql,store}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,
      wait:async()=>{throw Error('interrupted')},
      render:async()=>{throw Object.assign(Error('provider failure'),{statusCode:429})}});
    const episode=await ops.create_episode({script,idempotency_key:'cooldown-failure'});
    await assert.rejects(ops.render_episode({id:episode.id}),/cooldown outcome unknown/);
    assert.equal((await ops.get_episode({id:episode.id})).status,'unknown');
  }finally{await db.close()}
});

test('rendering with an uppercase UUID uses canonical episode identity for storage',async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    const id='abcdef12-0000-4000-8000-000000000001';
    await sql`INSERT INTO episodes(id,title,idempotency_key,script,status)
      VALUES (${id}::uuid,'Fixture','uppercase-render',${JSON.stringify(script)}::jsonb,'draft')`;
    const ready=await ops.render_episode({id:id.toUpperCase()});
    assert.equal(ready.id,id);
    assert.ok(objects.has(`episodes/${id}/${ready.job_id}.mp3`));
    await permanentlyDeleteEpisode(sql,store(),{id,expectedTitle:'Fixture'});
    assert.equal(objects.size,0);
  }finally{await db.close()}
});

test('long rendering publishes only after validated completion and deletion removes known objects',async()=>{
  const {db,sql,store,objects,contentTypes}=await setup();
  try{
    let started;
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,
      startLongRender:async(...args)=>{started=args}});
    const created=await ops.create_episode({script,idempotency_key:'long'});
    const queued=await ops.render_episode({id:created.id});
    assert.equal(queued.status,'queued');
    assert.deepEqual(started,[created.id,queued.job_id,1]);
    await assert.rejects(permanentlyDeleteEpisode(sql,store(),{id:created.id,expectedTitle:'Fixture'}),/while audio is rendering/);
    await renderBatch(sql,created.id,queued.job_id,0,{env,storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    assert.equal((await ops.get_episode({id:created.id})).status,'running');
    const complete=await finalizeRender(sql,created.id,queued.job_id,{env,storage:store});
    assert.equal(complete.status,'ready');
    assert.equal(objects.size,1);
    const row=(await sql`SELECT audio_key FROM episodes WHERE id=${created.id}::uuid`)[0];
    assert.equal(row.audio_key,`episodes/${created.id}/${queued.job_id}.mp3`);
    assert.equal(contentTypes.get(row.audio_key),'audio/mpeg');
    assert.equal((await ops.get_episode({id:created.id})).status,'ready');
    await permanentlyDeleteEpisode(sql,store(),{id:created.id,expectedTitle:'Fixture'});
    assert.equal(objects.size,0);
    await assert.rejects(ops.get_episode({id:created.id}),/not found/);
    await assert.rejects(updateRenderProgress(sql,created.id,queued.job_id,1),/could not be recorded/);
  }finally{await db.close()}
});

test('ambiguous fragment upload keeps the global lock and blocks deletion and retry',async()=>{
  const {db,sql,store}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,startLongRender:async()=>{}});
    const episode=await ops.create_episode({script,idempotency_key:'unknown'});
    const queued=await ops.render_episode({id:episode.id});
    const unreliable=()=>({...store(),put:async()=>{throw Error('connection lost')}});
    await assert.rejects(renderBatch(sql,episode.id,queued.job_id,0,{env,storage:unreliable,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})}),/outcome unknown/);
    assert.equal((await ops.get_episode({id:episode.id})).status,'unknown');
    await assert.rejects(ops.render_episode({id:episode.id,retry:true}),/unavailable/);
    await assert.rejects(permanentlyDeleteEpisode(sql,store(),{id:episode.id,expectedTitle:'Fixture'}),/while audio is rendering/);
  }finally{await db.close()}
});

for(const committed of [false,true])test(`ambiguous initial job claim ${committed?'after':'before'} commit never starts a worker`,async()=>{
  const {db,sql,store}=await setup();
  try{
    const seed=libraryOps(sql,{env,origin:'https://example.test',storage:store});
    const episode=await seed.create_episode({script,idempotency_key:`claim-${committed}`});
    let starts=0;
    const unreliable=(parts,...values)=>{
      if(parts.join('').includes('INSERT INTO render_jobs')){
        return {then(resolve,reject){
          return (async()=>{if(committed)await sql(parts,...values);throw Error('connection lost')})().then(resolve,reject);
        }};
      }
      return sql(parts,...values);
    };
    const ops=libraryOps(unreliable,{env,origin:'https://example.test',storage:store,startLongRender:async()=>{starts++}});
    await assert.rejects(ops.render_episode({id:episode.id}),/claim outcome unknown/);
    assert.equal(starts,0);
    const rows=await sql`SELECT stage FROM render_jobs WHERE episode_id=${episode.id}::uuid`;
    assert.equal(rows.length,committed?1:0);
    if(committed)assert.equal(rows[0].stage,'unknown');
  }finally{await db.close()}
});

for(const committed of [false,true])test(`ambiguous finalization claim ${committed?'after':'before'} commit retains the lock`,async()=>{
  const {db,sql,store}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,startLongRender:async()=>{}});
    const episode=await ops.create_episode({script,idempotency_key:`final-claim-${committed}`});
    const queued=await ops.render_episode({id:episode.id});
    await renderBatch(sql,episode.id,queued.job_id,0,{env,storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    const unreliable=(parts,...values)=>sql(parts,...values);
    unreliable.query=async(query,values,options)=>{
      if(query.includes('SET started_batch=j.completed_batches')){
        if(committed)await sql.query(query,values,options);
        throw Error('connection lost');
      }
      return sql.query(query,values,options);
    };
    await assert.rejects(finalizeRender(unreliable,episode.id,queued.job_id,{env,storage:store}),/claim outcome unknown/);
    assert.equal((await ops.get_episode({id:episode.id})).status,'unknown');
    await assert.rejects(permanentlyDeleteEpisode(sql,store(),{id:episode.id,expectedTitle:'Fixture'}),/while audio is rendering/);
  }finally{await db.close()}
});

test('retained legacy history blocks deletion before hiding or removing anything',async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    const episode=await ops.create_episode({script,idempotency_key:'retained'});
    await ops.render_episode({id:episode.id});
    await sql`UPDATE episodes SET legacy_retained=true WHERE id=${episode.id}::uuid`;
    await assert.rejects(permanentlyDeleteEpisode(sql,store(),{id:episode.id,expectedTitle:'Fixture'}),/retained legacy data/);
    assert.equal(objects.size,1);
    assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${episode.id}::uuid`)[0].deleted_at,null);
  }finally{await db.close()}
});

for(const committed of [false,true])test(`ambiguous publication ${committed?'after':'before'} commit never reports failure or loses candidate`,async()=>{
  const {db,sql,store,objects}=await setup();
  try{
    const ops=libraryOps(sql,{env,origin:'https://example.test',storage:store,startLongRender:async()=>{}});
    const episode=await ops.create_episode({script,idempotency_key:`commit-${committed}`});
    const queued=await ops.render_episode({id:episode.id});
    await renderBatch(sql,episode.id,queued.job_id,0,{env,storage:store,
      render:async()=>({bytes:wav(),durationMs:1000,warnings:[]})});
    const unreliable=(parts,...values)=>sql(parts,...values);
    unreliable.query=async(query,values,options)=>{
      if(query.includes("UPDATE episodes e SET status='ready'")){
        if(committed)await sql.query(query,values,options);
        throw Error('connection lost');
      }
      return sql.query(query,values,options);
    };
    await assert.rejects(finalizeRender(unreliable,episode.id,queued.job_id,{env,storage:store}),/outcome unknown/);
    const row=(await sql`SELECT e.status,j.stage FROM episodes e JOIN render_jobs j ON j.episode_id=e.id
      WHERE e.id=${episode.id}::uuid`)[0];
    assert.equal(row.status,committed?'ready':'running');
    assert.equal(row.stage,committed?'ready':'unknown');
    assert.ok(objects.has(`episodes/${episode.id}/${queued.job_id}.mp3`));
  }finally{await db.close()}
});
