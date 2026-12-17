import { attemptKeys,validPublishedKey } from './render-keys.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DELETE_CONCURRENCY=24;

export async function permanentlyDeleteEpisode(sql,store,{id,expectedTitle}){
  if(typeof id!=='string'||!uuid.test(id)||typeof expectedTitle!=='string'||!expectedTitle.trim())
    throw Error('Invalid episode deletion request');
  id=id.toLowerCase();
  const [locked,,invalid,active,retained,marked,assets]=await sql.transaction([
    sql`SELECT id FROM episodes WHERE id=${id}::uuid AND title=${expectedTitle} FOR UPDATE`,
    sql`SELECT j.id FROM render_jobs j JOIN episodes e ON e.id=j.episode_id
      WHERE j.episode_id=${id}::uuid AND e.title=${expectedTitle} FOR UPDATE OF j`,
    sql`SELECT EXISTS(SELECT 1 FROM episodes e WHERE e.id=${id}::uuid AND e.audio_key IS NOT NULL
      AND e.audio_key !~ ('^episodes/'||e.id::text||'/([1-9][0-9]{0,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[.](wav|mp3)$')) AS invalid`,
    sql`SELECT EXISTS(SELECT 1 FROM episodes WHERE id=${id}::uuid AND status IN ('queued','running'))
      OR EXISTS(SELECT 1 FROM render_jobs WHERE episode_id=${id}::uuid AND
        (status IN ('queued','running') OR stage='unknown')) AS active`,
    sql`SELECT legacy_retained FROM episodes WHERE id=${id}::uuid`,
    sql`UPDATE episodes e SET deleted_at=coalesce(e.deleted_at,now()),updated_at=now()
      WHERE e.id=${id}::uuid AND e.title=${expectedTitle}
        AND NOT e.legacy_retained
        AND e.status NOT IN ('queued','running')
        AND NOT EXISTS(SELECT 1 FROM render_jobs j WHERE j.episode_id=e.id AND
          (j.status IN ('queued','running') OR j.stage='unknown'))
        AND (e.audio_key IS NULL OR e.audio_key ~
          ('^episodes/'||e.id::text||'/([1-9][0-9]{0,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[.](wav|mp3)$'))
      RETURNING e.id`,
    sql`SELECT e.audio_key,j.id AS job_id,j.batch_count,j.transport,j.cleanup_pending
      FROM episodes e LEFT JOIN render_jobs j ON j.episode_id=e.id WHERE e.id=${id}::uuid`
  ]);
  if(!locked.length)throw Error('Episode not found or title changed');
  if(retained[0]?.legacy_retained)throw Error('Episode deletion paused: retained legacy data requires separately approved cleanup');
  if(invalid[0]?.invalid)throw Error('Episode audio metadata is invalid; deletion paused');
  if(!marked.length){
    if(active[0]?.active)throw Error('Episode cannot be deleted while audio is rendering');
    throw Error('Episode deletion could not be started');
  }
  const row=assets[0],keys=new Set();
  if(row.audio_key){
    if(!validPublishedKey(id,row.audio_key))throw Error('Episode audio metadata is invalid; deletion paused');
    keys.add(row.audio_key);
  }
  if(row.job_id){
    const attempt=attemptKeys(id,row.job_id,Number(row.batch_count),row.transport);
    keys.add(attempt.candidate);
    keys.add(attempt.legacyCandidate);
    if(row.cleanup_pending)for(const key of attempt.parts)keys.add(key);
  }
  const failures=[],pending=[...keys];
  let next=0;
  await Promise.all(Array.from({length:Math.min(MAX_DELETE_CONCURRENCY,pending.length)},async()=>{
    while(next<pending.length){
      const key=pending[next++];
      try{await store.delete(key)}catch{failures.push(key)}
    }
  }));
  if(failures.length)throw Error(`Episode hidden, but ${failures.length} audio objects could not be removed; retry permanent deletion`);
  const [,deleted]=await sql.transaction([
    sql`DELETE FROM render_jobs WHERE episode_id=${id}::uuid`,
    sql`DELETE FROM episodes WHERE id=${id}::uuid AND deleted_at IS NOT NULL AND title=${expectedTitle} RETURNING id`
  ]);
  if(!deleted.length)throw Error('Audio was removed, but episode records remain; retry permanent deletion');
  return {id,deleted:true,removedObjects:keys.size};
}
