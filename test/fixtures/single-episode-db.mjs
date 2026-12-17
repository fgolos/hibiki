import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

export async function setupSingleEpisodeDb(){
  const db=new PGlite();
  for(const name of ['001_initial.sql','003_long_render.sql','004_render_progress.sql','005_revision_audio_timeline.sql']){
    const text=await readFile(new URL(`../../db/${name}`,import.meta.url),'utf8');
    await db.exec(name==='001_initial.sql'?text.replaceAll('\\n','\n'):text);
  }
  await db.exec(`CREATE TEMP TABLE hibiki_verified_artifacts
    (episode_id uuid,script jsonb,audio_key text,duration_ms bigint,audio_timeline jsonb,audio_sha256 text)`);
  await db.exec('CREATE TEMP TABLE hibiki_quarantine (episode_id uuid,reason text)');
  await db.exec(await readFile(new URL('../../db/006_single_episode.sql',import.meta.url),'utf8'));
  const execute=async(query,values)=>(await db.query(query,values)).rows;
  const sql=(parts,...values)=>{
    const query=parts.reduce((text,part,index)=>text+(index?'$'+index:'')+part,'');
    return {query,values,then(resolve,reject){return execute(query,values).then(resolve,reject)}};
  };
  sql.query=execute;
  sql.transaction=async queries=>{
    await db.exec('BEGIN');const results=[];
    try{for(const query of queries)results.push(await execute(query.query,query.values));await db.exec('COMMIT');return results}
    catch(error){await db.exec('ROLLBACK');throw error}
  };
  const objects=new Map(),contentTypes=new Map();
  const store=()=>({
    async put(key,value,contentType){objects.set(key,Buffer.from(value));if(contentType)contentTypes.set(key,contentType)},
    async get(key){if(!objects.has(key))throw Error('Missing fixture object');return objects.get(key)},
    async delete(key){objects.delete(key);contentTypes.delete(key)}
  });
  return {db,sql,objects,contentTypes,store};
}
