import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { catalog, listLibraryPage } from '../src/catalog.mjs';
const script = JSON.parse(await readFile(new URL('../examples/lesson-26.json', import.meta.url)));
const result = { id: 'b6b9eee4-1746-4e73-a0f6-e92cf08bb41d', script_token:'b6b9eee4-1746-4e73-a0f6-e92cf08bb42d', status: 'draft' };
test('valid create passes bound values and returns stable id', async () => {
  const calls = [];
  const c = catalog(async (strings, ...values) => {
    calls.push(values);
    return [result];
  });
  assert.deepEqual(await c.create(script, 'fixture-key'), result);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('fixture-key'));
  assert.ok(calls[0].includes(JSON.stringify(script)));
});
test('identical retry returns original episode; different script conflicts', async () => {
  let calls = 0;
  const c = catalog(async () => ++calls === 1 ? [] : [{ ...result, same: true }]);
  assert.deepEqual(await c.create(script, 'fixture-key'), result);
  const conflict = catalog(async () => []);
  await assert.rejects(conflict.create(script, 'fixture-key'), /conflict/);
});
test('validation rejects malformed inputs before doing SQL', async () => {
  const c = catalog(() => { throw new Error('Unexpected SQL call'); });
  await assert.rejects(c.create({}, 'fixture-key'));
  await assert.rejects(c.create(script, 'bad key'), /idempotency/);
  await assert.rejects(c.get('bad id'), /episode ID/);
  await assert.rejects(c.list({ limit: 1000 }), /Invalid search/);
  await assert.rejects(c.list({ offset: -1 }), /Invalid search/);
  await assert.rejects(c.list({ offset: Number.MAX_SAFE_INTEGER + 1 }), /Invalid search/);
  await assert.rejects(c.list({ sort: 'invalid' }), /Invalid search/);
});

test('list and detail read the single episode and current job',async()=>{
  const calls=[];
  const c=catalog(async (parts)=>{calls.push(parts.join(' '));return [];});
  await c.list();await c.get(result.id);
  for(const query of calls){
    assert.match(query,/e\.duration_ms/);
    assert.match(query,/e\.generated_at/);
    assert.doesNotMatch(query,/episode_revisions/);
    assert.doesNotMatch(query,/legacy_active_revision/);
    assert.match(query,/e\.legacy_resume_key/);
  }
  assert.match(calls[1],/e\.audio_timeline/);
  assert.match(calls[1],/jsonb_build_object/);
  assert.match(calls[1],/LEFT JOIN render_jobs j/);
  assert.match(calls[1],/'warnings',j\.warnings/);
  assert.match(calls[1],/'cleanup_pending',j\.cleanup_pending/);
});

test('render progress reads retain the job projection without episode payloads',async()=>{
  const {PGlite}=await import('@electric-sql/pglite');
  const db=new PGlite();
  const id='00000000-0000-4000-8000-000000000001';
  try{
    await db.exec(`
      CREATE TABLE episodes(
        id uuid PRIMARY KEY,title text,description text,categories text[],created_at timestamptz,updated_at timestamptz,
        script jsonb,script_token uuid,status text,error_code text,audio_key text,duration_ms int,audio_sha256 text,
        audio_timeline jsonb,generated_at timestamptz,legacy_resume_key text,deleted_at timestamptz
      );
      CREATE TABLE render_jobs(
        id uuid,episode_id uuid,status text,stage text,completed_fragments int,fragment_count int,
        completed_batches int,batch_count int,progress_version int,updated_at timestamptz,warnings jsonb,
        cleanup_pending boolean,failure_diagnostic jsonb
      );
    `);
    const script={version:1,title:'Lesson',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'.repeat(1000)}]};
    const timeline={segments:Array(100).fill({startMs:0,endMs:1})};
    await db.query(`INSERT INTO episodes VALUES
      ($1,'Lesson','','{}',now(),now(),$2::jsonb,$3::uuid,'running',NULL,NULL,NULL,NULL,$4::jsonb,NULL,NULL,NULL)`,
      [id,JSON.stringify(script),id,JSON.stringify(timeline)]);
    await db.query(`INSERT INTO render_jobs VALUES
      ($1::uuid,$2::uuid,'running','synthesizing',10,100,0,1,7,now(),'[]',false,NULL)`,[id,id]);
    const c=catalog(async(parts,...values)=>{
      const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
      return (await db.query(query,values)).rows;
    });
    const detail=await c.get(id);
    const progress=await c.getRenderProgress(id);
    assert.deepEqual(progress,{id,status:'running',render_progress:detail.render_progress});
    assert.deepEqual(Object.keys(progress),['id','status','render_progress']);
    assert.ok(Buffer.byteLength(JSON.stringify(progress))<Buffer.byteLength(JSON.stringify(detail))/2);
    await assert.rejects(c.getRenderProgress('bad id'),/Invalid episode ID/);
  }finally{await db.close()}
});

test('list binds search and category together and categories include all undeleted episodes',async()=>{
  const calls=[];
  const c=catalog(async (parts,...values)=>{calls.push({query:parts.join(' '),values});return [];});
  await c.list({search:'lesson 26',category:'Grammar'});
  await c.list();
  await c.listCategories();
  assert.ok(calls[0].values.includes('lesson 26'));
  assert.ok(calls[0].values.includes('Grammar'));
  assert.ok(calls[1].values.includes(''));
  assert.match(calls[2].query,/unnest\(categories\).*deleted_at IS NULL.*GROUP BY category ORDER BY category/);
});

test('library pagination uses lookahead and stops exactly at the final page',async()=>{
  const calls=[];
  const rows=Array.from({length:101},(_,id)=>({id}));
  const c={async list(options){calls.push(options);return rows.slice(options.offset,options.offset+options.limit)}};
  const options={search:'lesson',category:'Grammar',sort:'title'};
  const first=await listLibraryPage(c,options);
  const second=await listLibraryPage(c,{...options,offset:String(first.nextOffset)});
  const last=await listLibraryPage(c,{...options,offset:second.nextOffset});
  assert.deepEqual([...first.episodes,...second.episodes,...last.episodes],rows);
  assert.deepEqual([first.nextOffset,second.nextOffset,last.nextOffset],[50,100,null]);
  assert.deepEqual(calls.map(call=>call.offset),[0,50,100]);
  for(const call of calls)assert.deepEqual(call,{...options,includeDescriptionAndCategories:false,limit:51,offset:call.offset});
  rows.length=50;
  assert.equal((await listLibraryPage(c)).nextOffset,null);
  assert.deepEqual(await listLibraryPage(c,{offset:50}),{episodes:[],nextOffset:null});
  for(const offset of [-1,1.5,'','bad','1e2',[],Number.MAX_SAFE_INTEGER]){
    await assert.rejects(listLibraryPage(c,{offset}),/Invalid library offset/);
  }
});

test('sorting is deterministic and applied before pagination with combined filters',async()=>{
  const {PGlite}=await import('@electric-sql/pglite');
  const db=new PGlite();
  try{
    await db.exec(`
      CREATE TABLE episodes(id uuid PRIMARY KEY,title text,description text,categories text[],created_at timestamptz,legacy_resume_key text,deleted_at timestamptz,status text DEFAULT 'ready',duration_ms int DEFAULT 1000,generated_at timestamptz);
      CREATE TABLE render_jobs(episode_id uuid,stage text);
      INSERT INTO episodes VALUES
        ('00000000-0000-4000-8000-000000000001','Zebra','practice',ARRAY['Grammar'],'2026-01-01',NULL,NULL,'ready',1000,'2026-01-01'),
        ('00000000-0000-4000-8000-000000000002','Alpha','practice',ARRAY['Grammar'],'2026-02-01',NULL,NULL,'ready',1000,'2026-02-01'),
        ('00000000-0000-4000-8000-000000000003','Alpha','practice',ARRAY['Grammar'],'2026-02-01',NULL,NULL,'ready',1000,'2026-02-01'),
        ('00000000-0000-4000-8000-000000000004','Other','practice',ARRAY['Other'],'2026-03-01',NULL,NULL,'ready',1000,'2026-03-01');
    `);
    const c=catalog(async(parts,...values)=>{
      const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
      return (await db.query(query,values)).rows;
    });
    const ids=async(sort,offset=0)=>(await c.list({sort,search:'practice',category:'Grammar',limit:2,offset})).map(row=>row.id.slice(-1));
    assert.deepEqual(await ids('newest'),['3','2']);
    assert.deepEqual(await ids('oldest'),['1','2']);
    assert.deepEqual(await ids('title'),['3','2']);
    assert.deepEqual(await ids('title',2),['1']);
    assert.deepEqual(await ids('oldest',2),['3']);
    const full=(await c.list({search:'practice',category:'Grammar'}))[0];
    const reduced=(await c.list({search:'practice',category:'Grammar',includeDescriptionAndCategories:false}))[0];
    assert.equal(full.description,'practice');
    assert.deepEqual(full.categories,['Grammar']);
    assert.equal(reduced.description,null);
    assert.equal(reduced.categories,null);
    assert.ok((await c.list({search:'practice',includeDescriptionAndCategories:false})).length>0);
  }finally{await db.close()}
});
