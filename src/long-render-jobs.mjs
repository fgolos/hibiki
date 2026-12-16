import { hash } from './mcp-auth.mjs';

export async function claimRenderJob(sql,id,revision,script,plan){
  const payload=JSON.stringify(script),scriptHash=hash(payload);
  const planFingerprint=hash(JSON.stringify({id,revision,script,plan}));
  const rows=await sql`
    WITH eligible_episode AS MATERIALIZED (
      SELECT id FROM episodes WHERE id=${id}::uuid AND deleted_at IS NULL FOR UPDATE
    ), candidate AS (
      SELECT r.episode_id,r.revision FROM episode_revisions r
      JOIN eligible_episode e ON e.id=r.episode_id
      WHERE r.episode_id=${id}::uuid AND r.revision=${revision} AND r.status='queued'
        AND r.script=${payload}::jsonb
        AND r.revision=(SELECT max(r2.revision) FROM episode_revisions r2 WHERE r2.episode_id=r.episode_id)
      FOR UPDATE OF r
    ), job AS (
      INSERT INTO render_jobs(episode_id,revision,script_hash,profile,fragment_count,batch_count,transport,plan_fingerprint,progress_version)
      SELECT episode_id,revision,${scriptHash},${plan.profile},${plan.requests},${plan.batches},${plan.transport},${planFingerprint},1 FROM candidate
      ON CONFLICT DO NOTHING RETURNING episode_id,revision
    )
    UPDATE episode_revisions r SET status='running',error_code=NULL,updated_at=now()
    FROM job WHERE r.episode_id=job.episode_id AND r.revision=job.revision
    RETURNING r.episode_id AS id,r.revision`;
  if(!rows.length)throw Error('Render unavailable: revision changed or another render is running');
}

export async function updateRenderProgress(sql,id,revision,completedFragments,stage='synthesizing'){
  if(!Number.isInteger(completedFragments)||completedFragments<0)throw Error('Invalid completed fragment count');
  if(!['queued','synthesizing','assembling','uploading','activating','ready','failed','unknown'].includes(stage))
    throw Error('Invalid render stage');
  const rows=await sql`
    UPDATE render_jobs SET
      completed_fragments=GREATEST(completed_fragments,LEAST(${completedFragments},fragment_count)),
      stage=CASE
        WHEN ${stage}='unknown' THEN 'unknown'
        WHEN ${stage}='failed' THEN 'failed'
        WHEN stage='failed' OR stage='unknown' THEN stage
        WHEN CASE ${stage}
          WHEN 'synthesizing' THEN 1
          WHEN 'assembling' THEN 2
          WHEN 'uploading' THEN 3
          WHEN 'activating' THEN 4
          WHEN 'ready' THEN 5
          ELSE 0 END
          >= CASE stage
          WHEN 'synthesizing' THEN 1
          WHEN 'assembling' THEN 2
          WHEN 'uploading' THEN 3
          WHEN 'activating' THEN 4
          WHEN 'ready' THEN 5
          ELSE 0 END
          THEN ${stage}
        ELSE stage
      END,
      progress_version=progress_version+1,
      updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'
    RETURNING progress_version,completed_fragments,fragment_count,stage,status`;
  if(!rows.length)throw Error('Render progress could not be recorded');
  return rows[0];
}

export async function markRenderUnknown(sql,id,revision){
  const rows=await sql`
    UPDATE render_jobs SET stage='unknown',progress_version=progress_version+1,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'
    RETURNING progress_version,completed_fragments,fragment_count,stage,status`;
  if(!rows.length)throw Error('Unknown render outcome could not be recorded');
  return rows[0];
}

export async function claimRenderBatch(sql,id,revision,index){
  const rows=await sql`
    UPDATE render_jobs SET started_batch=${index},stage='synthesizing',
      progress_version=progress_version+1,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running' AND stage<>'unknown'
      AND started_batch IS NULL AND completed_batches=${index} AND completed_batches<batch_count
    RETURNING fragment_count,batch_count,duration_ms,script_hash,profile,transport,plan_fingerprint`;
  if(!rows.length)throw Error('Render batch unavailable: already claimed or job changed');
  return rows[0];
}

export async function completeRenderBatch(sql,id,revision,index,durationMs,maxDurationMs,warnings=[],completedFragments=null){
  if(!Number.isInteger(durationMs)||durationMs<=0)throw Error('Invalid batch duration');
  const warningJson=JSON.stringify(warnings);
  const fragmentProgress=Number.isInteger(completedFragments)?completedFragments:0;
  const rows=await sql`
    UPDATE render_jobs SET completed_batches=completed_batches+1,started_batch=NULL,
      completed_fragments=GREATEST(completed_fragments,${fragmentProgress}),
      stage=CASE WHEN completed_batches+1>=batch_count THEN 'assembling' ELSE 'synthesizing' END,
      duration_ms=duration_ms+${durationMs},warnings=warnings||${warningJson}::jsonb,
      progress_version=progress_version+1,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running' AND stage<>'unknown'
      AND started_batch=${index} AND completed_batches=${index} AND duration_ms+${durationMs}<=${maxDurationMs}
    RETURNING completed_batches`;
  if(!rows.length)throw Error('Render batch unavailable or duration limit exceeded');
}

export async function claimRenderFinalization(sql,id,revision){
  const rows=await sql`
    UPDATE render_jobs j SET started_batch=completed_batches,stage='assembling',
      progress_version=progress_version+1,updated_at=now()
    FROM episode_revisions r
    WHERE j.episode_id=${id}::uuid AND j.revision=${revision} AND j.status='running'
      AND j.started_batch IS NULL AND j.completed_batches=j.batch_count
      AND r.episode_id=j.episode_id AND r.revision=j.revision
    RETURNING j.batch_count,j.fragment_count,j.duration_ms,j.warnings,j.transport,j.plan_fingerprint,r.script`;
  if(!rows.length)throw Error('Render finalization unavailable: already claimed or incomplete');
  return rows[0];
}

export async function completeRenderJob(sql,id,revision,key,durationMs,batchCount,fragmentCount,timeline=null){
  if(timeline!==null&&(!timeline||typeof timeline!=='object'||Array.isArray(timeline)))throw Error('Invalid audio timeline');
  const timelineJson=timeline===null?null:JSON.stringify(timeline);
  const rows=await sql`
    WITH marked AS (
      UPDATE episode_revisions r SET status='ready',audio_key=${key},duration_ms=${durationMs},
        audio_timeline=${timelineJson}::jsonb,updated_at=now()
      FROM render_jobs j
      WHERE r.episode_id=${id}::uuid AND r.revision=${revision} AND r.status='running'
        AND j.episode_id=r.episode_id AND j.revision=r.revision AND j.status='running'
        AND (j.transport='rest' OR ${timelineJson}::jsonb IS NOT NULL)
        AND j.started_batch=${batchCount} AND j.completed_batches=j.batch_count
        AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=r.episode_id AND e.deleted_at IS NULL)
      RETURNING r.episode_id,r.revision
    ), activated AS (
      UPDATE episodes e SET active_revision=marked.revision,updated_at=now()
      FROM marked WHERE e.id=marked.episode_id AND e.deleted_at IS NULL
        AND (e.active_revision IS NULL OR e.active_revision<marked.revision)
      RETURNING e.id
    )
    UPDATE render_jobs j SET status='ready',stage='ready',
      completed_fragments=${fragmentCount},
      progress_version=progress_version+1,updated_at=now()
    FROM marked,activated
    WHERE j.episode_id=marked.episode_id AND j.revision=marked.revision AND activated.id=j.episode_id
    RETURNING j.revision`;
  if(!rows.length)throw Error('Render finalization could not be recorded');
}

export async function completeRenderCleanup(sql,id,revision){
  const rows=await sql`
    UPDATE render_jobs SET cleanup_pending=false,stage='ready',
      completed_fragments=fragment_count,progress_version=progress_version+1,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='ready'
    RETURNING revision`;
  if(!rows.length)throw Error('Render cleanup could not be recorded');
}

export async function failRenderBatch(sql,id,revision,index,code){
  const safeCode=String(code).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,36)||'error';
  const rows=await sql`
    WITH failed AS (
      UPDATE render_jobs SET status='failed',stage='failed',
        progress_version=progress_version+1,updated_at=now()
      WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running' AND started_batch=${index}
      RETURNING episode_id,revision
    )
    UPDATE episode_revisions r SET status='failed',error_code=${safeCode},updated_at=now()
    FROM failed WHERE r.episode_id=failed.episode_id AND r.revision=failed.revision AND r.status='running'
    RETURNING r.revision`;
  if(!rows.length)throw Error('Render failure could not be recorded');
}
