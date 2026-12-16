import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {longRenderPlan} from '../src/long-render-plan.mjs';
import {claimRenderJob,claimRenderBatch,completeRenderBatch,claimRenderFinalization,
  completeRenderJob,markRenderUnknown,updateRenderProgress} from '../src/long-render-jobs.mjs';
import {permanentlyDeleteEpisode} from '../src/permanent-delete.mjs';
import {libraryOps} from '../src/mcp-library.mjs';

const enabled=process.env.HIBIKI_PG_CONCURRENCY_CONFIRM==='isolated-local';
const script={version:1,title:'Fixture',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'}]};
const plan=longRenderPlan(script);

function targetConfig(env){
 const {PGHOST:host,PGPORT:port,PGDATABASE:database,PGUSER:user}=env;
 if(!['127.0.0.1','::1'].includes(host)||database!=='hibiki_concurrency_test'||
   user!=='hibiki_concurrency_test'||!/^[1-9]\d{0,4}$/.test(port??'')||Number(port)>65535)
  throw Error('Refusing target: use the dedicated loopback test host, database and role');
 return {host,port:Number(port),database,user,password:env.PGPASSWORD,connectionTimeoutMillis:5000};
}

test('PostgreSQL concurrency target guard rejects non-isolated configuration without connecting',()=>{
 const good={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'hibiki_concurrency_test',PGUSER:'hibiki_concurrency_test'};
 assert.equal(targetConfig(good).database,'hibiki_concurrency_test');
 for(const change of [{PGHOST:'localhost'},{PGHOST:'example.test'},{PGDATABASE:'hibiki'},
  {PGUSER:'postgres'},{PGPORT:'0'},{PGPORT:'65536'}, {PGPORT:undefined}])
  assert.throws(()=>targetConfig({...good,...change}),/Refusing target/);
});

function adapter(client){
 const execute=(query,values)=>client.query(query,values).then(result=>result.rows);
 const sql=(parts,...values)=>{
  const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
  return {query,values,then(resolve,reject){return execute(query,values).then(resolve,reject)}};
 };
 sql.query=execute;
 sql.transaction=async queries=>{
  await client.query('BEGIN');
  try{
   const results=[];
   for(const query of queries)results.push(await execute(query.query,query.values));
   await client.query('COMMIT');
   return results;
  }catch(error){await client.query('ROLLBACK');throw error}
 };
 return sql;
}

test('real PostgreSQL lifecycle interleavings on an isolated local target',{skip:!enabled},async t=>{
 const config=targetConfig(process.env);
 const {database,user}=config;
 const clients=[new pg.Client(config),new pg.Client(config),new pg.Client(config)];
 const schema='hibiki_test_'+randomUUID().replaceAll('-','');
 let created=false;
 try{
  for(const client of clients){
   await client.connect();
   const {rows:[target]}=await client.query(`SELECT current_database() AS database,current_user AS role,
     inet_server_addr()::text AS server_address,current_setting('hibiki.test_only_identity',true) AS identity`);
   if(target.database!==database||target.role!==user||!['127.0.0.1/32','::1/128','127.0.0.1','::1'].includes(target.server_address)||
     target.identity!=='hibiki-isolated-concurrency-test')
    throw Error('Refusing unverified PostgreSQL target');
  }
  const [admin,a,b]=clients;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  created=true;
  for(const client of clients)await client.query(`SET search_path TO "${schema}"`);
  for(const name of ['001_initial.sql','003_long_render.sql','004_render_progress.sql','005_revision_audio_timeline.sql']){
   const text=await readFile(new URL(`../db/${name}`,import.meta.url),'utf8');
   await admin.query(name==='001_initial.sql'?text.replaceAll('\\n','\n'):text);
  }
  await admin.query(`CREATE TEMP TABLE hibiki_verified_artifacts
   (episode_id uuid,script jsonb,audio_key text,duration_ms bigint,audio_timeline jsonb,audio_sha256 text)`);
  await admin.query('CREATE TEMP TABLE hibiki_quarantine (episode_id uuid,reason text)');
  await admin.query(await readFile(new URL('../db/006_single_episode.sql',import.meta.url),'utf8'));
  const sa=adapter(a),sb=adapter(b);
  const pids=await Promise.all([a,b].map(async client=>(await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid));
  const waitBlocked=async expected=>{
   const deadline=Date.now()+5000;
   while(Date.now()<deadline){
    await admin.query('SELECT pg_stat_clear_snapshot()');
    const {rows}=await admin.query(`SELECT pid FROM pg_stat_activity
     WHERE pid=ANY($1::int[]) AND wait_event_type='Lock'`,[expected]);
    if(rows.length===expected.length)return;
    await new Promise(resolve=>setTimeout(resolve,20));
   }
   throw Error('Concurrent sessions did not reach the lock barrier');
  };
  const race=async(lockQuery,parameters,operations)=>{
   await admin.query('BEGIN');
   let results;
   try{
    await admin.query(lockQuery,parameters);
    results=Promise.allSettled(operations.map(operation=>operation()));
    await waitBlocked(pids);
    await admin.query('COMMIT');
   }catch(error){
    await admin.query('ROLLBACK');
    if(results)await results;
    throw error;
   }
   return results;
  };
  const insert=async(id,status='draft')=>admin.query(
   `INSERT INTO episodes(id,title,idempotency_key,script,status) VALUES ($1::uuid,'Fixture',$1::text,$2::jsonb,$3)`,
   [id,JSON.stringify(script),status]);
  const clear=async()=>{await admin.query('DELETE FROM render_jobs');await admin.query('DELETE FROM episodes')};
  const storage={async delete(){}};
  t.afterEach(clear);

  await t.test('simultaneous render starts share one global slot',async()=>{
   const first=randomUUID(),second=randomUUID();await insert(first);await insert(second);
   const results=await race('SELECT id FROM episodes WHERE id=ANY($1::uuid[]) FOR UPDATE',[[first,second]],[
    ()=>claimRenderJob(sa,first,randomUUID(),script,plan),()=>claimRenderJob(sb,second,randomUUID(),script,plan)]);
   assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
   assert.equal((await admin.query(`SELECT count(*)::int AS n FROM render_jobs WHERE status='queued'`)).rows[0].n,1);
  });
  await t.test('render start versus deletion cannot leave a deleted episode with a job',async()=>{
   const id=randomUUID();await insert(id);
   const results=await race('SELECT id FROM episodes WHERE id=$1 FOR UPDATE',[id],[
    ()=>claimRenderJob(sa,id,randomUUID(),script,plan),
    ()=>permanentlyDeleteEpisode(sb,storage,{id,expectedTitle:'Fixture'})]);
   assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
   const {rows:[row]}=await admin.query(`SELECT count(*)::int AS n FROM render_jobs j
    LEFT JOIN episodes e ON e.id=j.episode_id WHERE e.id IS NULL OR e.deleted_at IS NOT NULL`);
   assert.equal(row.n,0);
  });
  await t.test('worker completion versus deletion cannot publish after deletion',async()=>{
   const id=randomUUID(),job=randomUUID();await insert(id);
   await claimRenderJob(sa,id,job,script,plan);await claimRenderBatch(sa,id,job,0);
   await completeRenderBatch(sa,id,job,0,1000,900000,[],plan.requests);
   const final=await claimRenderFinalization(sa,id,job);
   const results=await race('SELECT id FROM episodes WHERE id=$1 FOR UPDATE',[id],[
    ()=>completeRenderJob(sa,id,job,`episodes/${id}/${job}.wav`,1000,final.batch_count,final.fragment_count,null,script,'a'.repeat(64)),
    ()=>permanentlyDeleteEpisode(sb,storage,{id,expectedTitle:'Fixture'})]);
   assert.equal(results[0].status,'fulfilled');
   const {rows}=await admin.query('SELECT status,deleted_at FROM episodes WHERE id=$1',[id]);
   if(rows.length){assert.equal(rows[0].status,'ready');assert.equal(rows[0].deleted_at,null)}
   else assert.equal(results[1].status,'fulfilled');
  });
  await t.test('stale worker cannot mutate a new explicit retry',async()=>{
   const id=randomUUID(),old=randomUUID(),fresh=randomUUID();await insert(id);
   await claimRenderJob(sa,id,old,script,plan);await claimRenderBatch(sa,id,old,0);
   await admin.query('BEGIN');
   let stale;
   try{
    await admin.query('SELECT id FROM episodes WHERE id=$1 FOR UPDATE',[id]);
    await admin.query('SELECT id FROM render_jobs WHERE id=$1 FOR UPDATE',[old]);
    stale=Promise.allSettled([updateRenderProgress(sb,id,old,1)]);
    await waitBlocked([pids[1]]);
    await admin.query(`UPDATE render_jobs SET status='failed',stage='failed',cleanup_pending=false WHERE id=$1`,[old]);
    await admin.query(`UPDATE episodes SET status='failed' WHERE id=$1`,[id]);
    await admin.query('COMMIT');
   }catch(error){
    await admin.query('ROLLBACK');
    if(stale)await stale;
    throw error;
   }
   const retry=claimRenderJob(sa,id,fresh,script,plan,{retry:true});
   assert.equal((await stale)[0].status,'rejected');
   await retry;await claimRenderBatch(sa,id,fresh,0);
   await assert.rejects(completeRenderBatch(sb,id,old,0,1000,900000,[],plan.requests),/unavailable/);
   const {rows:[row]}=await admin.query('SELECT id,completed_batches FROM render_jobs WHERE episode_id=$1',[id]);
   assert.equal(row.id,fresh);assert.equal(row.completed_batches,0);
  });
  await t.test('batch and finalization claims are each unique',async()=>{
   const id=randomUUID(),job=randomUUID();await insert(id);await claimRenderJob(sa,id,job,script,plan);
   const batches=await race('SELECT id FROM render_jobs WHERE id=$1 FOR UPDATE',[job],[
    ()=>claimRenderBatch(sa,id,job,0),()=>claimRenderBatch(sb,id,job,0)]);
   assert.equal(batches.filter(result=>result.status==='fulfilled').length,1);
   await completeRenderBatch(sa,id,job,0,1000,900000,[],plan.requests);
   const finals=await race('SELECT id FROM render_jobs WHERE id=$1 FOR UPDATE',[job],[
    ()=>claimRenderFinalization(sa,id,job),()=>claimRenderFinalization(sb,id,job)]);
   assert.equal(finals.filter(result=>result.status==='fulfilled').length,1);
  });
  await t.test('unknown outcomes retain the global lock',async()=>{
   const first=randomUUID(),second=randomUUID(),job=randomUUID();await insert(first);await insert(second);
   await claimRenderJob(sa,first,job,script,plan);await markRenderUnknown(sa,first,job);
   await assert.rejects(claimRenderJob(sb,second,randomUUID(),script,plan),error=>error.code==='23505');
   await assert.rejects(permanentlyDeleteEpisode(sb,storage,{id:first,expectedTitle:'Fixture'}),/while audio is rendering/);
   assert.equal((await admin.query('SELECT stage FROM render_jobs WHERE id=$1',[job])).rows[0].stage,'unknown');
  });
  await t.test('concurrent metadata and script edits retain both changes',async()=>{
   const id=randomUUID();await insert(id);
   const token=(await admin.query('SELECT script_token FROM episodes WHERE id=$1',[id])).rows[0].script_token;
   const edited={...script,utterances:[{...script.utterances[0],text:'新しい文章'}]};
   const oa=libraryOps(sa,{origin:'https://example.test'}),ob=libraryOps(sb,{origin:'https://example.test'});
   const results=await race('SELECT id FROM episodes WHERE id=$1 FOR UPDATE',[id],[
    ()=>oa.update_metadata({id,title:'Renamed'}),()=>ob.update_script({id,expected_script_token:token,script:edited})]);
   assert.ok(results.every(result=>result.status==='fulfilled'));
   const {rows:[row]}=await admin.query('SELECT title,script FROM episodes WHERE id=$1',[id]);
   assert.equal(row.title,'Renamed');assert.deepEqual(row.script,edited);
  });
  await t.test('database rejects published-script changes but permits metadata edits',async()=>{
   const id=randomUUID();
   await admin.query(`INSERT INTO episodes(id,title,idempotency_key,script,status,audio_key,duration_ms,audio_sha256,generated_at)
    VALUES ($1::uuid,'Fixture',$1::text,$2::jsonb,'ready',$3,1000,$4,now())`,
    [id,JSON.stringify(script),`episodes/${id}/${randomUUID()}.wav`,'a'.repeat(64)]);
   await assert.rejects(admin.query(`UPDATE episodes SET script='{}'::jsonb WHERE id=$1`,[id]),/immutable/);
    await assert.rejects(admin.query(`UPDATE episodes SET audio_key='episodes/${id}/${randomUUID()}.wav' WHERE id=$1`,[id]),/immutable/);
    await assert.rejects(admin.query(`UPDATE episodes SET audio_sha256=$2 WHERE id=$1`,[id,'b'.repeat(64)]),/immutable/);
    await assert.rejects(admin.query(`UPDATE episodes SET duration_ms=2000 WHERE id=$1`,[id]),/immutable/);
   await admin.query(`UPDATE episodes SET title='Renamed' WHERE id=$1`,[id]);
   assert.equal((await admin.query('SELECT title FROM episodes WHERE id=$1',[id])).rows[0].title,'Renamed');
  });
 }finally{
  try{if(created)await clients[0].query(`DROP SCHEMA "${schema}" CASCADE`)}
  finally{await Promise.all(clients.map(client=>client.end()))}
 }
});
