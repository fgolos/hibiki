import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {permanentlyDeleteEpisode} from '../src/permanent-delete.mjs';
import {createLibraryHandler} from '../api/library.mjs';
import {libraryOps} from '../src/mcp-library.mjs';

const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const script={version:1,title:'Lesson',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'}]};
async function setup({running=false}={}){
 const db=new PGlite();
 await db.exec((await readFile(new URL('../db/001_initial.sql',import.meta.url),'utf8')).replaceAll('\\n','\n'));
 await db.exec(await readFile(new URL('../db/003_long_render.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../db/004_render_progress.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../db/005_revision_audio_timeline.sql',import.meta.url),'utf8'));
 const execute=async(query,values)=> (await db.query(query,values)).rows;
 const sql=(strings,...values)=>{
  const query=strings.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
  return {query,values,then(resolve,reject){return execute(query,values).then(resolve,reject)}};
 };
 sql.transaction=async queries=>{
  await db.exec('BEGIN');const results=[];
  try{for(const query of queries)results.push(await execute(query.query,query.values));await db.exec('COMMIT');return results}
  catch(error){await db.exec('ROLLBACK');throw error}
 };
 await sql`INSERT INTO episodes(id,title,idempotency_key) VALUES (${id}::uuid,'Lesson','delete-fixture')`;
 await sql`INSERT INTO episode_revisions(episode_id,revision,script,status,audio_key,duration_ms)
   VALUES (${id}::uuid,1,${JSON.stringify(script)}::jsonb,'ready',${`episodes/${id}/1.wav`},1000),
          (${id}::uuid,2,${JSON.stringify(script)}::jsonb,${running?'running':'failed'},NULL,NULL)`;
 await sql`UPDATE episodes SET active_revision=1 WHERE id=${id}::uuid`;
 await sql`INSERT INTO render_jobs(episode_id,revision,script_hash,profile,fragment_count,batch_count,transport,status,stage,cleanup_pending)
   VALUES (${id}::uuid,2,'hash','profile',1,1,'speech-sdk',${running?'running':'failed'},${running?'synthesizing':'failed'},true)`;
 return {db,sql};
}

test('permanent deletion removes every revision and pending SDK artifact before database rows',async()=>{
 const {db,sql}=await setup(),deleted=[];
 const result=await permanentlyDeleteEpisode(sql,{delete:async key=>deleted.push(key)},{id,expectedTitle:'Lesson'});
 assert.equal(result.deleted,true);
 assert.deepEqual(new Set(deleted),new Set([
  `episodes/${id}/1.wav`,`episodes/${id}/2.wav`,`episodes/${id}/3.wav`,
  `render-parts/${id}/2/0.wav`,`render-parts/${id}/2/0.json`,
  `render-evidence/${id}/2/0.bin`,`render-evidence/${id}/2/0.json`
 ]));
 assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 assert.equal((await sql`SELECT episode_id FROM episode_revisions WHERE episode_id=${id}::uuid`).length,0);
 assert.equal((await sql`SELECT episode_id FROM render_jobs WHERE episode_id=${id}::uuid`).length,0);
 await db.close();
});

test('failed object cleanup leaves a hidden retryable record; rerun completes idempotently',async()=>{
 const {db,sql}=await setup(),removed=new Set();let fail=true;
 const storage={async delete(key){if(fail&&key===`episodes/${id}/1.wav`){fail=false;throw Error('offline')}removed.add(key)}};
 await assert.rejects(permanentlyDeleteEpisode(sql,storage,{id,expectedTitle:'Lesson'}),/could not be removed/);
 assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at!==null,true);
 assert.equal((await sql`SELECT episode_id FROM episode_revisions WHERE episode_id=${id}::uuid`).length,3);
 const result=await permanentlyDeleteEpisode(sql,storage,{id,expectedTitle:'Lesson'});
 assert.equal(result.deleted,true);
 assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 assert.ok(removed.has(`episodes/${id}/1.wav`));
 await db.close();
});

test('running synthesis blocks permanent deletion before any object or row changes',async()=>{
 const {db,sql}=await setup({running:true});let calls=0;
 await assert.rejects(permanentlyDeleteEpisode(sql,{async delete(){calls++}},{id,expectedTitle:'Lesson'}),/while audio is rendering/);
 assert.equal(calls,0);
 assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 assert.equal((await sql`SELECT count(*)::int AS count FROM episode_revisions WHERE episode_id=${id}::uuid`)[0].count,2);
 await db.close();
});

test('deletion locks revisions in the same transaction before checking render state',async()=>{
 const {db,sql}=await setup();
 const transaction=sql.transaction;
 let verified=false;
 sql.transaction=async queries=>{
  if(!verified){
   const episodeLock=queries.findIndex(query=>/FROM episodes .*FOR UPDATE/i.test(query.query));
   const revisionLock=queries.findIndex(query=>/FOR UPDATE OF r/i.test(query.query));
   const runningCheck=queries.findIndex(query=>/AS running/i.test(query.query));
   const hide=queries.findIndex(query=>/UPDATE episodes SET deleted_at/i.test(query.query));
   assert.ok(episodeLock>=0&&episodeLock<revisionLock&&revisionLock<runningCheck&&runningCheck<hide);
   verified=true;
  }
  return transaction(queries);
 };
 await permanentlyDeleteEpisode(sql,{async delete(){}},{id,expectedTitle:'Lesson'});
 assert.equal(verified,true);
 await db.close();
});

test('legacy MCP claims with a stale visible episode cannot claim after deletion starts',async()=>{
 const {db,sql}=await setup();let inspected=false;
 await sql`DELETE FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`;
 await sql`UPDATE episode_revisions SET status='queued' WHERE episode_id=${id}::uuid AND revision=2`;
 const storage={async delete(){
  if(inspected)return;inspected=true;
  const [revision]=await sql`SELECT status,error_code FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`;
  assert.equal(revision.status,'failed');assert.equal(revision.error_code,'episode_deleted');
  // Model the episode row seen by a legacy statement whose snapshot predates the hide.
  const legacySync=await sql`UPDATE episode_revisions r SET status='running'
   WHERE r.episode_id=${id}::uuid AND r.revision=2 AND r.status='queued'
   RETURNING revision`;
  assert.equal(legacySync.length,0);
  const legacyLong=await sql`WITH stale_episode AS (SELECT ${id}::uuid AS id),
   candidate AS (
    SELECT r.episode_id,r.revision FROM episode_revisions r
    JOIN stale_episode e ON e.id=r.episode_id
    WHERE r.episode_id=${id}::uuid AND r.revision=2 AND r.status='queued'
      AND r.revision=(SELECT max(r2.revision) FROM episode_revisions r2 WHERE r2.episode_id=r.episode_id)
    FOR UPDATE OF r
   ), job AS (
    INSERT INTO render_jobs(episode_id,revision,script_hash,profile,fragment_count,batch_count,transport)
    SELECT episode_id,revision,'hash','profile',1,1,'rest' FROM candidate
    ON CONFLICT DO NOTHING RETURNING episode_id,revision
   )
   UPDATE episode_revisions r SET status='running'
   FROM job WHERE r.episode_id=job.episode_id AND r.revision=job.revision RETURNING r.revision`;
  assert.equal(legacyLong.length,0);
  assert.equal((await sql`SELECT revision FROM render_jobs WHERE episode_id=${id}::uuid`).length,0);
 }};
 await permanentlyDeleteEpisode(sql,storage,{id,expectedTitle:'Lesson'});
 assert.equal(inspected,true);
 await db.close();
});

test('a hidden retry cancels any remaining queued revision before touching storage',async()=>{
 const {db,sql}=await setup();let inspected=false;
 await sql`DELETE FROM render_jobs WHERE episode_id=${id}::uuid AND revision=2`;
 await sql`UPDATE episode_revisions SET status='queued' WHERE episode_id=${id}::uuid AND revision=2`;
 await sql`UPDATE episodes SET deleted_at=now() WHERE id=${id}::uuid`;
 await permanentlyDeleteEpisode(sql,{async delete(){
  if(inspected)return;inspected=true;
  assert.equal((await sql`SELECT status FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2`)[0].status,'failed');
 }},{id,expectedTitle:'Lesson'});
 assert.equal(inspected,true);
 await db.close();
});

test('a stale legacy revision insert conflicts with the deletion reservation',async()=>{
 const {db,sql}=await setup();let inspected=false;
 await permanentlyDeleteEpisode(sql,{async delete(){
  if(inspected)return;inspected=true;
  const [reservation]=await sql`SELECT status,error_code FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=3`;
  assert.equal(reservation.status,'failed');assert.equal(reservation.error_code,'episode_deleted');
  // The legacy insert selected this next revision from a pre-deletion snapshot.
  const staleInsert=await sql`INSERT INTO episode_revisions(episode_id,revision,script)
   VALUES (${id}::uuid,3,${JSON.stringify(script)}::jsonb) ON CONFLICT DO NOTHING RETURNING revision`;
  assert.equal(staleInsert.length,0);
 }},{id,expectedTitle:'Lesson'});
 assert.equal(inspected,true);await db.close();
});

test('revision number exhaustion rolls back deletion before object cleanup',async()=>{
 const {db,sql}=await setup();let calls=0;
 await sql`INSERT INTO episode_revisions(episode_id,revision,script,status)
  VALUES (${id}::uuid,2147483647,${JSON.stringify(script)}::jsonb,'queued')`;
 await assert.rejects(permanentlyDeleteEpisode(sql,{async delete(){calls++}},{id,expectedTitle:'Lesson'}),/out of range/i);
 assert.equal(calls,0);
 assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 assert.equal((await sql`SELECT status FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=2147483647`)[0].status,'queued');
 await db.close();
});

test('invalid audio metadata is rejected before the episode is hidden',async()=>{
 const {db,sql}=await setup();let calls=0;
 await sql`UPDATE episode_revisions SET audio_key='unexpected/key.wav' WHERE episode_id=${id}::uuid AND revision=1`;
 await assert.rejects(permanentlyDeleteEpisode(sql,{async delete(){calls++}},{id,expectedTitle:'Lesson'}),/metadata is invalid/);
 assert.equal(calls,0);
 assert.equal((await sql`SELECT deleted_at FROM episodes WHERE id=${id}::uuid`)[0].deleted_at,null);
 await db.close();
});

test('MCP deletion retains exact-title confirmation and uses permanent cleanup',async()=>{
 const {db,sql}=await setup(),objects=[];
 const blocked=libraryOps(sql,{env:{VERCEL_ENV:'production'},storage:()=>{throw Error('must not access storage')}});
 await assert.rejects(blocked.delete_episode({id,confirm_title:'Lesson'}),/disabled outside Preview/);
 const ops=libraryOps(sql,{env:{VERCEL_ENV:'preview'},storage:()=>({delete:async key=>objects.push(key)})});
 await assert.rejects(ops.delete_episode({id,confirm_title:'Wrong title'}),/not found or title changed/);
 assert.equal(objects.length,0);
 const result=await ops.delete_episode({id,confirm_title:'Lesson'});
 assert.equal(result.deleted,true);
 assert.equal(objects.length,7);
 assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 await db.close();
});

test('Preview web DELETE requires same-origin JSON and permanently removes the episode',async()=>{
 const {db,sql}=await setup(),objects=new Set(),env={VERCEL_ENV:'preview',HIBIKI_WEB_ORIGIN:'https://hibiki.example.test'};
 const handler=createLibraryHandler({env,connect:()=>sql,storage:()=>({delete:async key=>objects.add(key)})});
 const respond=async({method='DELETE',headers={origin:env.HIBIKI_WEB_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin'},body={id,expected_title:'Lesson'},query={}}={})=>{
  const res={setHeader(){},status(code){this.code=code;return this},json(value){this.body=value;return this},end(){return this}};
 await handler({method,headers,body,query},res);return res;
 };
 assert.equal((await respond({headers:{origin:'https://other.example.test','content-type':'application/json'}})).code,403);
 assert.equal((await respond({headers:{'content-type':'application/json'}})).code,403);
 assert.equal((await respond({headers:{origin:env.HIBIKI_WEB_ORIGIN,'content-type':'text/plain'}})).code,403);
 assert.equal((await respond({headers:{origin:env.HIBIKI_WEB_ORIGIN,'content-type':'application/json','sec-fetch-site':'cross-site'}})).code,403);
 assert.equal((await respond({body:{id,unexpected:true}})).code,400);
 assert.equal((await respond({body:{id,expected_title:'Changed'}})).code,409);
 const disabled=await respond({});assert.equal(disabled.code,200);assert.equal(disabled.body.deleted,true);
 assert.equal(objects.size,7);
 assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
 const production=await createLibraryHandler({env:{VERCEL_ENV:'production'},connect:()=>{throw Error('must not connect')}});
 const hidden={status(code){this.code=code;return this},json(value){this.body=value;return this},end(){return this},setHeader(){}};
 await production({method:'DELETE',headers:{},body:{}},hidden);assert.equal(hidden.code,404);
 await db.close();
});

test('Preview web DELETE exposes retry state after partial cleanup and completes on retry',async()=>{
const {db,sql}=await setup();let fail=true;
const store={async delete(key){if(fail&&key===`episodes/${id}/1.wav`){fail=false;throw Error('storage unavailable')}}};
const env={VERCEL_ENV:'preview',HIBIKI_WEB_ORIGIN:'https://hibiki.example.test'};
const handler=createLibraryHandler({env,connect:()=>sql,storage:()=>store});
const makeResponse=()=>({setHeader(){},status(code){this.code=code;return this},json(value){this.body=value;return this},end(){return this}});
const request=async(method,query={})=>{const res=makeResponse();await handler({method,headers:{origin:env.HIBIKI_WEB_ORIGIN,'content-type':'application/json','sec-fetch-site':'same-origin'},body:{id,expected_title:'Lesson'},query},res);return res};
const failed=await request('DELETE');
assert.equal(failed.code,502);assert.equal(failed.body.deletionPending,true);
const hidden=await request('GET',{id});
assert.equal(hidden.code,200);assert.equal(hidden.body.deletionPending,true);assert.equal(hidden.body.metadataWritable,true);
const retried=await request('DELETE');
assert.equal(retried.code,200);assert.equal(retried.body.deleted,true);
assert.equal((await sql`SELECT id FROM episodes WHERE id=${id}::uuid`).length,0);
await db.close();
});
