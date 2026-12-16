import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {claimRenderJob,claimRenderBatch,completeRenderBatch,claimRenderFinalization,
  completeRenderJob,failRenderBatch,markRenderUnknown,updateRenderProgress} from '../src/long-render-jobs.mjs';
import {longRenderPlan} from '../src/long-render-plan.mjs';

const ready='00000000-0000-4000-8000-000000000001';
const draft='00000000-0000-4000-8000-000000000002';
const digest='a'.repeat(64);
const migration=await readFile(new URL('../db/006_single_episode.sql',import.meta.url),'utf8');

async function setup(){
  const db=new PGlite();
  for(const name of ['001_initial.sql','003_long_render.sql','004_render_progress.sql','005_revision_audio_timeline.sql']){
    const source=await readFile(new URL(`../db/${name}`,import.meta.url),'utf8');
    await db.exec(name==='001_initial.sql'?source.replaceAll('\\n','\n'):source);
  }
  await db.query(`INSERT INTO episodes(id,title,description,categories,idempotency_key,created_at,updated_at)
    VALUES ($1,'Title','Description',ARRAY['Grammar'],'one','2026-01-01','2026-01-02'),
           ($2,'Draft','',ARRAY[]::text[],'two','2026-01-03','2026-01-04')`,[ready,draft]);
  await db.query(`INSERT INTO episode_revisions(episode_id,revision,script,status,audio_key,duration_ms,audio_timeline,updated_at)
    VALUES ($1,1,'{"version":1,"title":"active"}','ready','old/active.wav',1234,$3::jsonb,'2026-01-05'),
           ($1,2,'{"version":1,"title":"newer"}','failed',NULL,NULL,NULL,'2026-01-06'),
           ($2,1,'{"version":1,"title":"draft"}','queued',NULL,NULL,NULL,'2026-01-07')`,
    [ready,draft,JSON.stringify({version:1,audioSha256:digest,segments:[]})]);
  await db.query('UPDATE episodes SET active_revision=1 WHERE id=$1',[ready]);
  await db.exec(`CREATE TEMP TABLE hibiki_verified_artifacts (
    episode_id uuid,script jsonb,audio_key text,duration_ms bigint,audio_timeline jsonb,audio_sha256 text
  )`);
  await db.exec('CREATE TEMP TABLE hibiki_quarantine (episode_id uuid,reason text)');
  await db.query(`INSERT INTO hibiki_verified_artifacts
    SELECT episode_id,script,audio_key,duration_ms,audio_timeline,$2
    FROM episode_revisions WHERE episode_id=$1 AND revision=1`,[ready,digest]);
  return db;
}

test('migration copies only the verified active ready row and quarantines unpublished episodes',async()=>{
  const db=await setup();
  try{
    await db.exec(migration);
    const [active]=(await db.query('SELECT * FROM episodes WHERE id=$1',[ready])).rows;
    assert.equal(active.status,'ready');
    assert.equal(active.legacy_retained,true);
    assert.equal(active.script.title,'active');
    assert.equal(active.title,'Title');
    assert.equal(active.audio_key,'old/active.wav');
    assert.equal(Number(active.duration_ms),1234);
    assert.equal(active.audio_sha256,digest);
    assert.deepEqual(active.audio_timeline,{version:1,audioSha256:digest,segments:[]});
    assert.equal(active.legacy_resume_key,JSON.stringify([ready,1]));
    assert.equal(new Date(active.created_at).toISOString(),'2026-01-01T00:00:00.000Z');
    assert.equal(new Date(active.updated_at).toISOString(),'2026-01-02T00:00:00.000Z');
    assert.equal(new Date(active.generated_at).toISOString(),'2026-01-05T00:00:00.000Z');
    const [unpublished]=(await db.query('SELECT status,script,audio_key,legacy_retained FROM episodes WHERE id=$1',[draft])).rows;
    assert.deepEqual(unpublished,{status:'recovery_required',script:null,audio_key:null,legacy_retained:true});
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM legacy_episode_revisions')).rows[0].n),3);
    await db.query(`UPDATE episodes SET title='New title' WHERE id=$1`,[ready]);
    await assert.rejects(db.query(`UPDATE episodes SET script='{"version":1}' WHERE id=$1`,[ready]),/immutable/);
    await assert.rejects(db.query(`UPDATE episodes SET status='failed' WHERE id=$1`,[ready]),/immutable/);
    await assert.rejects(db.query(`UPDATE episodes SET audio_timeline=NULL WHERE id=$1`,[ready]),/immutable/);
    await assert.rejects(db.query(`UPDATE episodes SET audio_key='episodes/changed/00000000-0000-4000-8000-000000000001.wav' WHERE id=$1`,[ready]),/immutable/);
    await assert.rejects(db.query(`UPDATE episodes SET audio_sha256='${'b'.repeat(64)}' WHERE id=$1`,[ready]),/immutable/);
    await assert.rejects(db.query(`UPDATE episodes SET duration_ms=1235 WHERE id=$1`,[ready]),/immutable/);
  }finally{await db.close()}
});

test('mismatched manifest aborts without altering the legacy schema',async()=>{
  const db=await setup();
  try{
    await db.exec("UPDATE hibiki_verified_artifacts SET audio_key='wrong.wav'");
    await assert.rejects(db.exec(migration),/manifest/);
    await db.exec('ROLLBACK');
    const row=(await db.query('SELECT active_revision FROM episodes WHERE id=$1',[ready])).rows[0];
    assert.equal(row.active_revision,1);
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM episode_revisions')).rows[0].n),3);
  }finally{await db.close()}
});

test('explicit quarantine preserves an unverified active row without publishing it',async()=>{
  const db=await setup();
  try{
    await db.query('DELETE FROM hibiki_verified_artifacts WHERE episode_id=$1',[ready]);
    await db.query(`INSERT INTO hibiki_quarantine VALUES ($1,'requires owner review')`,[ready]);
    await db.exec(migration);
    const row=(await db.query('SELECT status,script,audio_key,legacy_retained FROM episodes WHERE id=$1',[ready])).rows[0];
    assert.deepEqual(row,{status:'recovery_required',script:null,audio_key:null,legacy_retained:true});
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM legacy_episode_revisions WHERE episode_id=$1',[ready])).rows[0].n),2);
  }finally{await db.close()}
});

test('an active candidate missing from both inventories aborts the cutover',async()=>{
  const db=await setup();
  try{
    await db.query('DELETE FROM hibiki_verified_artifacts WHERE episode_id=$1',[ready]);
    await assert.rejects(db.exec(migration),/manifest/);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('SELECT active_revision FROM episodes WHERE id=$1',[ready])).rows[0].active_revision,1);
  }finally{await db.close()}
});

test('migration refuses unresolved rendering',async()=>{
  const db=await setup();
  try{
    await db.query(`UPDATE episode_revisions SET status='running' WHERE episode_id=$1 AND revision=1`,[draft]);
    await assert.rejects(db.exec(migration),/unresolved/);
    await db.exec('ROLLBACK');
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM episode_revisions')).rows[0].n),3);
  }finally{await db.close()}
});

test('attempt IDs fence stale workers after an explicit failed retry',async()=>{
  const db=await setup();
  const sql=async(strings,...values)=>(await db.query(strings.reduce((text,part,index)=>text+(index?'$'+index:'')+part,''),values)).rows;
  const id='00000000-0000-4000-8000-000000000003';
  const one='10000000-0000-4000-8000-000000000001',two='10000000-0000-4000-8000-000000000002';
  const script={version:1,title:'New',categories:[],utterances:[{id:'a',locale:'ja-JP',text:'日本語'}]};
  try{
    await db.exec(migration);
    await sql`INSERT INTO episodes(id,title,idempotency_key,script,status)
      VALUES (${id}::uuid,'New','new',${JSON.stringify(script)}::jsonb,'draft')`;
    const stored=(await sql`SELECT script FROM episodes WHERE id=${id}::uuid`)[0].script;
    const plan=longRenderPlan(stored);
    await claimRenderJob(sql,id,one,stored,plan);
    await claimRenderBatch(sql,id,one,0);
    await failRenderBatch(sql,id,one,0,'audio_invalid');
    await assert.rejects(claimRenderJob(sql,id,two,stored,plan,{retry:true}),/cleanup/);
    await sql`UPDATE render_jobs SET cleanup_pending=false WHERE id=${one}::uuid`;
    await claimRenderJob(sql,id,two,stored,plan,{retry:true});
    await assert.rejects(updateRenderProgress(sql,id,one,1),/could not be recorded/);
    await assert.rejects(claimRenderBatch(sql,id,one,0),/unavailable/);
    await claimRenderBatch(sql,id,two,0);
    await completeRenderBatch(sql,id,two,0,1000,900000,[],plan.requests);
    const final=await claimRenderFinalization(sql,id,two);
    await completeRenderJob(sql,id,two,`episodes/${id}/${two}.wav`,1000,final.batch_count,
      final.fragment_count,null,stored,digest);
    assert.equal((await sql`SELECT status FROM episodes WHERE id=${id}::uuid`)[0].status,'ready');
    await assert.rejects(markRenderUnknown(sql,id,one),/could not be recorded/);
  }finally{await db.close()}
});

test('unknown outcome keeps the global render lock',async()=>{
  const db=await setup();
  const sql=async(strings,...values)=>(await db.query(strings.reduce((text,part,index)=>text+(index?'$'+index:'')+part,''),values)).rows;
  const a='00000000-0000-4000-8000-000000000003',b='00000000-0000-4000-8000-000000000004';
  const job='10000000-0000-4000-8000-000000000001';
  const script={version:1,title:'New',categories:[],utterances:[{id:'a',locale:'ja-JP',text:'日本語'}]};
  try{
    await db.exec(migration);
    for(const id of [a,b])await sql`INSERT INTO episodes(id,title,idempotency_key,script,status)
      VALUES (${id}::uuid,'New',${id},${JSON.stringify(script)}::jsonb,'draft')`;
    const stored=(await sql`SELECT script FROM episodes WHERE id=${a}::uuid`)[0].script;
    const plan=longRenderPlan(stored);
    await claimRenderJob(sql,a,job,stored,plan);
    await markRenderUnknown(sql,a,job);
    await assert.rejects(claimRenderBatch(sql,a,job,0),/unavailable/);
    await assert.rejects(claimRenderJob(sql,b,'10000000-0000-4000-8000-000000000002',stored,plan),/duplicate key/);
    assert.equal((await sql`SELECT stage FROM render_jobs WHERE id=${job}::uuid`)[0].stage,'unknown');
  }finally{await db.close()}
});
