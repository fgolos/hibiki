const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DELETE_CONCURRENCY=24;

export async function permanentlyDeleteEpisode(sql,store,{id,expectedTitle}){
  if(typeof id!=='string'||!uuid.test(id)||typeof expectedTitle!=='string'||!expectedTitle.trim())
    throw Error('Invalid episode deletion request');
  // Legacy claims lock revisions, while legacy inserts take a foreign-key lock on the episode.
  // Reserve the next revision so an insert using a pre-deletion snapshot cannot create a queued row later.
  const [locked,,invalid,running,marked,assets]=await sql.transaction([
    sql`SELECT id FROM episodes WHERE id=${id}::uuid AND title=${expectedTitle} FOR UPDATE`,
    sql`SELECT r.revision FROM episode_revisions r
      JOIN episodes e ON e.id=r.episode_id
      WHERE r.episode_id=${id}::uuid AND e.title=${expectedTitle}
      ORDER BY r.revision FOR UPDATE OF r`,
    sql`SELECT EXISTS(
      SELECT 1 FROM episode_revisions r
      LEFT JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision
      WHERE r.episode_id=${id}::uuid AND (
        (r.audio_key IS NOT NULL AND r.audio_key<>'episodes/'||${id}||'/'||r.revision||'.wav')
        OR (j.cleanup_pending IS TRUE AND (j.batch_count IS NULL OR j.batch_count<0 OR j.batch_count>200))
      )
    ) AS invalid`,
    sql`SELECT EXISTS(SELECT 1 FROM episode_revisions WHERE episode_id=${id}::uuid AND status='running')
      OR EXISTS(SELECT 1 FROM render_jobs WHERE episode_id=${id}::uuid AND status='running') AS running`,
    sql`WITH marked AS (UPDATE episodes SET deleted_at=coalesce(deleted_at,now()),updated_at=now()
      WHERE id=${id}::uuid AND title=${expectedTitle}
        AND NOT EXISTS(SELECT 1 FROM episode_revisions WHERE episode_id=${id}::uuid AND status='running')
        AND NOT EXISTS(SELECT 1 FROM render_jobs WHERE episode_id=${id}::uuid AND status='running')
        AND NOT EXISTS(
          SELECT 1 FROM episode_revisions r
          LEFT JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision
          WHERE r.episode_id=${id}::uuid AND (
            (r.audio_key IS NOT NULL AND r.audio_key<>'episodes/'||${id}||'/'||r.revision||'.wav')
            OR (j.cleanup_pending IS TRUE AND (j.batch_count IS NULL OR j.batch_count<0 OR j.batch_count>200))
          )
        )
      RETURNING id), cancelled AS (
        UPDATE episode_revisions r SET status='failed',error_code='episode_deleted',updated_at=now()
        FROM marked WHERE r.episode_id=marked.id AND r.status='queued'
        RETURNING r.revision
      ), reserved AS (
        INSERT INTO episode_revisions(episode_id,revision,script,status,error_code)
        SELECT r.episode_id,r.revision+1,r.script,'failed','episode_deleted'
        FROM episode_revisions r JOIN marked ON marked.id=r.episode_id
        ORDER BY r.revision DESC LIMIT 1
        RETURNING revision
      )
      SELECT id FROM marked`,
    sql`SELECT r.revision,r.audio_key,j.batch_count,j.transport,j.cleanup_pending
      FROM episode_revisions r LEFT JOIN render_jobs j ON j.episode_id=r.episode_id AND j.revision=r.revision
      WHERE r.episode_id=${id}::uuid ORDER BY r.revision`,
  ]);
  if(!locked.length)throw Error('Episode not found or title changed');
  if(invalid[0]?.invalid)throw Error('Episode audio metadata is invalid; deletion paused');
  if(!marked.length){
    if(running[0]?.running)throw Error('Episode cannot be deleted while audio is rendering');
    throw Error('Episode deletion could not be started');
  }

  const keys=new Set();
  for(const row of assets){
    const revision=Number(row.revision);
    if(!Number.isSafeInteger(revision)||revision<1)throw Error('Episode audio metadata is invalid; deletion paused');
    const finalKey=`episodes/${id}/${revision}.wav`;
    if(row.audio_key&&row.audio_key!==finalKey)throw Error('Episode audio metadata is invalid; deletion paused');
    keys.add(finalKey);
    if(!row.cleanup_pending)continue;
    const batches=Number(row.batch_count)||0;
    if(!Number.isSafeInteger(batches)||batches<0||batches>200)throw Error('Episode render metadata is invalid; deletion paused');
    for(let index=0;index<batches;index++){
      keys.add(`render-parts/${id}/${revision}/${index}.wav`);
      if(row.transport==='speech-sdk'){
        keys.add(`render-parts/${id}/${revision}/${index}.json`);
        keys.add(`render-evidence/${id}/${revision}/${index}.bin`);
        keys.add(`render-evidence/${id}/${revision}/${index}.json`);
      }
    }
  }
  for(const row of assets)if(row.audio_key)keys.add(row.audio_key);

  const failures=[];
  const pending=[...keys];
  let next=0;
  await Promise.all(Array.from({length:Math.min(MAX_DELETE_CONCURRENCY,pending.length)},async()=>{
    while(next<pending.length){
      const key=pending[next++];
      try{await store.delete(key)}catch{failures.push(key)}
    }
  }));
  if(failures.length)throw Error(`Episode hidden, but ${failures.length} audio objects could not be removed; retry permanent deletion`);

  const [, , deleted]=await sql.transaction([
    sql`DELETE FROM render_jobs WHERE episode_id=${id}::uuid`,
    sql`DELETE FROM episode_revisions WHERE episode_id=${id}::uuid`,
    sql`DELETE FROM episodes WHERE id=${id}::uuid AND deleted_at IS NOT NULL AND title=${expectedTitle} RETURNING id`
  ]);
  if(!deleted.length)throw Error('Audio was removed, but episode records remain; retry permanent deletion');
  return {id,deleted:true,removedObjects:keys.size};
}
