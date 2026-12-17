import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createLibraryHandler } from '../api/library.mjs';

const id='00000000-0000-4000-8000-000000000001';
const origin='https://hibiki.example.test';
const env={VERCEL_ENV:'preview',HIBIKI_WEB_ORIGIN:origin};
const body={id,title:' Updated ',description:'Description',categories:[' Grammar '],
  expected:{title:'Original',description:'Original description',categories:['Old']}};
function response(){
  return {headers:{},setHeader(name,value){this.headers[name]=value},status(code){this.code=code;return this},
    json(value){this.body=value;return this},end(){return this}};
}
async function call(handler,overrides={}){
  const res=response();
  await handler({method:'PATCH',headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin'},body,...overrides},res);
  return res;
}

test('metadata writes require Preview, trusted origin, JSON and valid bounded input',async()=>{
  let calls=0;
  const connect=()=>{calls++;throw Error('must not connect')};
  const handler=createLibraryHandler({env,connect});
  assert.equal((await call(createLibraryHandler({env:{VERCEL_ENV:'production'},connect}))).code,404);
  assert.equal((await call(handler,{headers:{origin:'https://other.example.test','content-type':'application/json'}})).code,403);
  assert.equal((await call(handler,{headers:{origin,'content-type':'text/plain'}})).code,403);
  assert.equal((await call(handler,{headers:{origin,'content-type':'application/json','sec-fetch-site':'cross-site'}})).code,403);
  assert.equal((await call(createLibraryHandler({env:{VERCEL_ENV:'preview'},connect}))).code,403);
  for(const invalid of [{...body,title:' '},{...body,categories:Array(13).fill('x')},{...body,script:{}},{...body,id:'bad'}])
    assert.equal((await call(handler,{body:invalid})).code,400);
  assert.equal(calls,0);
});

test('metadata update is atomic, preserves audio and rejects stale edits',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE episodes(id uuid PRIMARY KEY,title text NOT NULL,description text NOT NULL,
      categories text[] NOT NULL,updated_at timestamptz,deleted_at timestamptz,audio_key text);
      INSERT INTO episodes VALUES ('${id}','Original','Original description',ARRAY['Old'],now(),NULL,'keep-audio');`);
    const sql=async(parts,...values)=>{
      const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
      return (await db.query(query,values)).rows;
    };
    const handler=createLibraryHandler({env,connect:()=>sql});
    const result=await call(handler);
    assert.equal(result.code,200);
    assert.deepEqual(result.body,{id,title:'Updated',description:'Description',categories:['Grammar']});
    assert.equal((await call(handler)).code,409);
    const row=(await db.query('SELECT title,description,categories,audio_key FROM episodes')).rows[0];
    assert.deepEqual(row,{title:'Updated',description:'Description',categories:['Grammar'],audio_key:'keep-audio'});
  }finally{await db.close()}
});

test('render progress request returns only its lightweight projection',async()=>{
  const progress={id,status:'running',render_progress:{
    job_id:id,status:'running',stage:'synthesizing',completed_fragments:4,fragment_count:12,
    progress_version:5,updated_at:'2026-12-16T00:00:00.000Z'
  }};
  const queries=[];
  const connect=()=>async(parts,...values)=>{
    const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
    queries.push(query);
    return [progress];
  };
  const res=response();
  await createLibraryHandler({env,connect})({method:'GET',headers:{},query:{id,progress:'1'}},res);
  assert.equal(res.code,200);
  assert.deepEqual(res.body,progress);
  assert.equal(queries.length,1);
  assert.doesNotMatch(queries[0],/e\.script|e\.audio_timeline/);
});
