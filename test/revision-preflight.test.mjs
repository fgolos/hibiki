import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const first='00000000-0000-4000-8000-000000000001';
const second='00000000-0000-4000-8000-000000000002';
const third='00000000-0000-4000-8000-000000000003';
const query=await readFile(new URL('../scripts/revision-preflight.sql',import.meta.url),'utf8');

async function setup(){
  const db=new PGlite();
  for(const name of ['001_initial.sql','003_long_render.sql','004_render_progress.sql','005_revision_audio_timeline.sql']){
    const source=await readFile(new URL(`../db/${name}`,import.meta.url),'utf8');
    await db.exec(name==='001_initial.sql'?source.replaceAll('\\n','\n'):source);
  }
  await db.query(`INSERT INTO episodes(id,title,idempotency_key) VALUES
    ($1,'First','one'),($2,'Second','two'),($3,'Third','three')`,[first,second,third]);
  await db.query(`INSERT INTO episode_revisions(episode_id,revision,script,status,audio_key,duration_ms,audio_timeline)
    VALUES ($1,1,'{"version":1,"title":"selected"}','ready','old/selected.wav',1234,'{"version":1,"segments":[]}'),
           ($1,2,'{"version":1,"title":"newer"}','failed',NULL,NULL,NULL),
           ($2,1,'{"version":1}','queued',NULL,NULL,NULL),
           ($3,1,'{"version":1}','ready','other.wav',300,NULL)`,[first,second,third]);
  await db.query(`UPDATE episodes SET active_revision=1 WHERE id IN ($1,$2)`,[first,second]);
  await db.query(`INSERT INTO render_jobs
    (episode_id,revision,script_hash,profile,fragment_count,batch_count,transport,status,stage,cleanup_pending)
    VALUES ($1,2,'hash','profile',2,2,'speech-sdk','running','unknown',true)`,[first]);
  return db;
}

test('preflight inventories exact active content, history, unresolved jobs and known keys without changing rows',async()=>{
  const db=await setup();
  try{
    const before=(await db.query('SELECT to_jsonb(e) AS row FROM episodes e ORDER BY id')).rows;
    const rows=(await db.query(query)).rows;
    const selected=rows.find(row=>row.episode.id===first);
    assert.equal(selected.classification,'active_ready_candidate');
    assert.equal(selected.active_revision.revision,1);
    assert.equal(selected.active_revision.script.title,'selected');
    assert.deepEqual(selected.active_revision.audio_timeline,{version:1,segments:[]});
    assert.equal(selected.active_revision.audio_key,'old/selected.wav');
    assert.equal(Number(selected.active_revision.duration_ms),1234);
    assert.deepEqual(selected.revisions.map(row=>row.revision),[1,2]);
    assert.equal(selected.render_jobs[0].stage,'unknown');
    assert.equal(selected.has_unresolved_job,true);
    assert.deepEqual(selected.referenced_audio_keys,['old/selected.wav']);
    assert.ok(selected.candidate_object_keys.includes(`episodes/${first}/2.wav`));
    assert.ok(selected.candidate_object_keys.includes(`episodes/${first}/2.mp3`));
    assert.ok(selected.candidate_object_keys.includes(`render-parts/${first}/2/0.wav`));
    assert.ok(selected.candidate_object_keys.includes(`render-evidence/${first}/2/1.json`));
    assert.equal(selected.candidate_object_keys.length,12);
    assert.equal(selected.has_running_revision,false);
    assert.equal(rows.find(row=>row.episode.id===second).classification,'active_not_ready');
    const missing=rows.find(row=>row.episode.id===third);
    assert.equal(missing.classification,'no_active_revision');
    assert.equal(missing.active_revision,null);
    assert.equal(missing.revisions[0].status,'ready');
    assert.deepEqual((await db.query('SELECT to_jsonb(e) AS row FROM episodes e ORDER BY id')).rows,before);
  }finally{await db.close()}
});

test('preflight does not certify malformed or hidden active artifacts as candidates',async()=>{
  const db=await setup();
  try{
    await db.query(`UPDATE episode_revisions SET audio_key='' WHERE episode_id=$1 AND revision=1`,[first]);
    await db.query('UPDATE episodes SET deleted_at=now() WHERE id=$1',[third]);
    const rows=(await db.query(query)).rows;
    assert.equal(rows.find(row=>row.episode.id===first).classification,'active_metadata_invalid');
    assert.equal(rows.find(row=>row.episode.id===third).classification,'deletion_pending_review');
  }finally{await db.close()}
});

test('preflight flags a running revision even if no job record exists',async()=>{
  const db=await setup();
  try{
    await db.query(`UPDATE episode_revisions SET status='running' WHERE episode_id=$1 AND revision=1`,[second]);
    const row=(await db.query(query)).rows.find(item=>item.episode.id===second);
    assert.equal(row.has_running_revision,true);
    assert.equal(row.has_unresolved_job,false);
    assert.deepEqual(row.render_jobs,[]);
  }finally{await db.close()}
});
