import test from 'node:test';
import assert from 'node:assert/strict';
import {setupSingleEpisodeDb} from './fixtures/single-episode-db.mjs';
import {permanentlyDeleteEpisode} from '../src/permanent-delete.mjs';
import {updateRenderProgress} from '../src/long-render-jobs.mjs';
import {createLibraryHandler} from '../api/library.mjs';
import {libraryOps} from '../src/mcp-library.mjs';

const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const job='550f22e6-64f0-4879-9741-6c7d93c2ac28';
const script={version:1,title:'Lesson',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'}]};
const audio=`episodes/${id}/${job}.wav`;
const keys=[audio,`episodes/${id}/${job}.mp3`,`render-parts/${id}/${job}/0.wav`,`render-parts/${id}/${job}/0.json`,
  `render-evidence/${id}/${job}/0.bin`,`render-evidence/${id}/${job}/0.json`];

async function setup({running=false,retained=false,audioKey=audio}={}){
 const fixture=await setupSingleEpisodeDb(),{sql}=fixture;
 const status=running?'running':'ready';
 await sql`INSERT INTO episodes(id,title,idempotency_key,script,status,audio_key,duration_ms,audio_sha256,generated_at,legacy_retained)
   VALUES (${id}::uuid,'Lesson','delete-fixture',${JSON.stringify(script)}::jsonb,${status},
     ${running?null:audioKey},${running?null:1000},${running?null:'a'.repeat(64)},${running?null:new Date().toISOString()},${retained})`;
 await sql`INSERT INTO render_jobs(id,episode_id,script_hash,plan_fingerprint,profile,fragment_count,batch_count,transport,status,stage,cleanup_pending)
   VALUES (${job}::uuid,${id}::uuid,'hash','plan','profile',1,1,'speech-sdk',${status},${running?'synthesizing':'ready'},true)`;
 return fixture;
}

test('permanent deletion removes only the published and current attempt objects',async()=>{
 const {db,sql}=await setup(),deleted=[];
 try{
  const result=await permanentlyDeleteEpisode(sql,{delete:async key=>deleted.push(key)},{id,expectedTitle:'Lesson'});
  assert.equal(result.deleted,true);
  assert.deepEqual(new Set(deleted),new Set(keys));
  assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
  assert.equal((await sql`SELECT id FROM render_jobs WHERE episode_id=${id}::uuid`).length,0);
  await assert.rejects(updateRenderProgress(sql,id,job,1),/could not be recorded/);
 }finally{await db.close()}
});

test('uppercase UUID input deletes the canonical episode and object keys',async()=>{
 const {db,sql}=await setup(),deleted=[];
 try{
  const result=await permanentlyDeleteEpisode(sql,{delete:async key=>deleted.push(key)},{id:id.toUpperCase(),expectedTitle:'Lesson'});
  assert.equal(result.deleted,true);
  assert.deepEqual(new Set(deleted),new Set(keys));
  assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 }finally{await db.close()}
});

test('failed cleanup hides the episode and retry completes idempotently',async()=>{
 const {db,sql}=await setup(),removed=new Set();let fail=true;
 try{
  const storage={async delete(key){if(fail&&key===audio){fail=false;throw Error('offline')}removed.add(key)}};
  await assert.rejects(permanentlyDeleteEpisode(sql,storage,{id,expectedTitle:'Lesson'}),/could not be removed/);
  assert.notEqual((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
  assert.equal((await permanentlyDeleteEpisode(sql,storage,{id,expectedTitle:'Lesson'})).deleted,true);
  assert.ok(removed.has(audio));
  assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 }finally{await db.close()}
});

test('running and unknown rendering block deletion without mutations',async()=>{
 const {db,sql}=await setup({running:true});let calls=0;
 try{
  const store={async delete(){calls++}};
  await assert.rejects(permanentlyDeleteEpisode(sql,store,{id,expectedTitle:'Lesson'}),/while audio is rendering/);
  await sql`UPDATE render_jobs SET stage='unknown' WHERE id=${job}::uuid`;
  await assert.rejects(permanentlyDeleteEpisode(sql,store,{id,expectedTitle:'Lesson'}),/while audio is rendering/);
  assert.equal(calls,0);
  assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 }finally{await db.close()}
});

test('retained legacy data blocks deletion until independently verified cleanup clears the flag',async()=>{
 const {db,sql}=await setup({retained:true});let calls=0;
 try{
  const store={async delete(){calls++}};
  const before=(await sql`SELECT * FROM episodes WHERE id=${id}::uuid`)[0];
  await assert.rejects(permanentlyDeleteEpisode(sql,store,{id,expectedTitle:'Lesson'}),/separately approved cleanup/);
  assert.deepEqual((await sql`SELECT * FROM episodes WHERE id=${id}::uuid`)[0],before);
  assert.equal(calls,0);
  // Simulate the separately approved and verified cleanup; this test performs no real cleanup.
  await sql`UPDATE episodes SET legacy_retained=false WHERE id=${id}::uuid`;
  assert.equal((await permanentlyDeleteEpisode(sql,store,{id,expectedTitle:'Lesson'})).deleted,true);
  assert.equal(calls,keys.length);
 }finally{await db.close()}
});

test('invalid published object metadata fails before hiding the episode',async()=>{
 const {db,sql}=await setup({audioKey:'unexpected/key.wav'});let calls=0;
 try{
  await assert.rejects(permanentlyDeleteEpisode(sql,{async delete(){calls++}},{id,expectedTitle:'Lesson'}),/metadata is invalid/);
  assert.equal(calls,0);
  assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 }finally{await db.close()}
});

test('permanent deletion accepts a published MP3 object key',async()=>{
 const mp3=`episodes/${id}/${job}.mp3`;
 const {db,sql}=await setup({audioKey:mp3}),deleted=[];
 try{
 await permanentlyDeleteEpisode(sql,{async delete(key){deleted.push(key)}},{id,expectedTitle:'Lesson'});
 assert.ok(deleted.includes(mp3));
 }finally{await db.close()}
});

test('MCP deletion retains Preview and exact-title protections',async()=>{
 const {db,sql}=await setup(),objects=[];
 try{
  const blocked=libraryOps(sql,{env:{VERCEL_ENV:'production'},storage:()=>{throw Error('must not access storage')}});
  await assert.rejects(blocked.delete_episode({id,confirm_title:'Lesson'}),/disabled outside Preview/);
  const ops=libraryOps(sql,{env:{VERCEL_ENV:'preview'},storage:()=>({delete:async key=>objects.push(key)})});
  await assert.rejects(ops.delete_episode({id,confirm_title:'Wrong title'}),/not found or title changed/);
  assert.equal(objects.length,0);
  assert.equal((await ops.delete_episode({id,confirm_title:'Lesson'})).deleted,true);
  assert.deepEqual(new Set(objects),new Set(keys));
 }finally{await db.close()}
});

function response(){return {setHeader(){},status(code){this.code=code;return this},json(value){this.body=value;return this},end(){return this}}}
const env={VERCEL_ENV:'preview',HIBIKI_WEB_ORIGIN:'https://hibiki.example.test'};
const headers={origin:env.HIBIKI_WEB_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin'};

test('Preview web DELETE requires same-origin JSON and removes eligible episodes',async()=>{
 const {db,sql}=await setup(),objects=new Set();
 try{
  const handler=createLibraryHandler({env,connect:()=>sql,storage:()=>({delete:async key=>objects.add(key)})});
  const send=async(h=headers,body={id,expected_title:'Lesson'})=>{const res=response();await handler({method:'DELETE',headers:h,body,query:{}},res);return res};
  assert.equal((await send({origin:'https://other.example.test','content-type':'application/json'})).code,403);
  assert.equal((await send({'content-type':'application/json'})).code,403);
  assert.equal((await send({...headers,'content-type':'text/plain'})).code,403);
  assert.equal((await send({...headers,'sec-fetch-site':'cross-site'})).code,403);
  assert.equal((await send(headers,{id,unexpected:true})).code,400);
  assert.equal((await send(headers,{id,expected_title:'Changed'})).code,409);
  const result=await send();assert.equal(result.code,200);assert.equal(result.body.deleted,true);
  assert.deepEqual(objects,new Set(keys));
  const production=createLibraryHandler({env:{VERCEL_ENV:'production'},connect:()=>{throw Error('must not connect')}});
  const res=response();await production({method:'DELETE',headers:{},body:{}},res);assert.equal(res.code,404);
 }finally{await db.close()}
});

test('web deletion reports the retention gate without hiding or changing the episode',async()=>{
 const {db,sql}=await setup({retained:true});let calls=0;
 try{
  const handler=createLibraryHandler({env,connect:()=>sql,storage:()=>({delete:async()=>{calls++}})});
  const res=response();await handler({method:'DELETE',headers,body:{id,expected_title:'Lesson'},query:{}},res);
  assert.equal(res.code,409);
  assert.match(res.body.error,/старые данные/);
  assert.equal(calls,0);
  assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 }finally{await db.close()}
});

test('web deletion exposes partial cleanup and completes on retry',async()=>{
 const {db,sql}=await setup();let fail=true;
 try{
  const store={async delete(key){if(fail&&key===audio){fail=false;throw Error('storage unavailable')}}};
  const handler=createLibraryHandler({env,connect:()=>sql,storage:()=>store});
  const request=async(method,query={})=>{const res=response();await handler({method,headers,body:{id,expected_title:'Lesson'},query},res);return res};
  const failed=await request('DELETE');assert.equal(failed.code,502);assert.equal(failed.body.deletionPending,true);
  const hidden=await request('GET',{id});assert.equal(hidden.code,200);assert.equal(hidden.body.deletionPending,true);
  const retried=await request('DELETE');assert.equal(retried.code,200);assert.equal(retried.body.deleted,true);
 }finally{await db.close()}
});
