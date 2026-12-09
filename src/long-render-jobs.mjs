import { hash } from './mcp-auth.mjs';

export async function claimRenderJob(sql,id,revision,script,plan){
  const payload=JSON.stringify(script),scriptHash=hash(payload);
  const rows=await sql`
    WITH candidate AS (
      SELECT r.episode_id,r.revision FROM episode_revisions r
      JOIN episodes e ON e.id=r.episode_id AND e.deleted_at IS NULL
      WHERE r.episode_id=${id}::uuid AND r.revision=${revision} AND r.status='queued'
        AND r.script=${payload}::jsonb
        AND r.revision=(SELECT max(r2.revision) FROM episode_revisions r2 WHERE r2.episode_id=r.episode_id)
      FOR UPDATE OF r
    ), job AS (
      INSERT INTO render_jobs(episode_id,revision,script_hash,profile,fragment_count,batch_count)
      SELECT episode_id,revision,${scriptHash},${plan.profile},${plan.requests},${plan.batches} FROM candidate
      ON CONFLICT DO NOTHING RETURNING episode_id,revision
    )
    UPDATE episode_revisions r SET status='running',error_code=NULL,updated_at=now()
    FROM job WHERE r.episode_id=job.episode_id AND r.revision=job.revision
    RETURNING r.episode_id AS id,r.revision`;
  if(!rows.length)throw Error('Render unavailable: revision changed or another render is running');
}

export async function claimRenderBatch(sql,id,revision,index){
  const rows=await sql`
    UPDATE render_jobs SET started_batch=${index},updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'
      AND started_batch IS NULL AND completed_batches=${index} AND completed_batches<batch_count
    RETURNING fragment_count,batch_count,duration_ms,script_hash,profile`;
  if(!rows.length)throw Error('Render batch unavailable: already claimed or job changed');
  return rows[0];
}

export async function completeRenderBatch(sql,id,revision,index,durationMs,maxDurationMs,warnings=[]){
  if(!Number.isInteger(durationMs)||durationMs<=0)throw Error('Invalid batch duration');
  const warningJson=JSON.stringify(warnings);
  const rows=await sql`
    UPDATE render_jobs SET completed_batches=completed_batches+1,started_batch=NULL,
      duration_ms=duration_ms+${durationMs},warnings=warnings||${warningJson}::jsonb,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'
      AND started_batch=${index} AND completed_batches=${index} AND duration_ms+${durationMs}<=${maxDurationMs}
    RETURNING completed_batches`;
  if(!rows.length)throw Error('Render batch unavailable or duration limit exceeded');
}

export async function claimRenderFinalization(sql,id,revision){
  const rows=await sql`
    UPDATE render_jobs SET started_batch=completed_batches,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'
      AND started_batch IS NULL AND completed_batches=batch_count
    RETURNING batch_count,duration_ms,warnings`;
  if(!rows.length)throw Error('Render finalization unavailable: already claimed or incomplete');
  return rows[0];
}

export async function completeRenderJob(sql,id,revision,key,durationMs,batchCount){
  const rows=await sql`
    WITH marked AS (
      UPDATE episode_revisions r SET status='ready',audio_key=${key},duration_ms=${durationMs},updated_at=now()
      FROM render_jobs j
      WHERE r.episode_id=${id}::uuid AND r.revision=${revision} AND r.status='running'
        AND j.episode_id=r.episode_id AND j.revision=r.revision AND j.status='running'
        AND j.started_batch=${batchCount} AND j.completed_batches=j.batch_count
        AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=r.episode_id AND e.deleted_at IS NULL)
      RETURNING r.episode_id,r.revision
    ), activated AS (
      UPDATE episodes e SET active_revision=marked.revision,updated_at=now()
      FROM marked WHERE e.id=marked.episode_id AND e.deleted_at IS NULL
        AND (e.active_revision IS NULL OR e.active_revision<marked.revision)
      RETURNING e.id
    )
    UPDATE render_jobs j SET status='ready',updated_at=now()
    FROM marked,activated
    WHERE j.episode_id=marked.episode_id AND j.revision=marked.revision AND activated.id=j.episode_id
    RETURNING j.revision`;
  if(!rows.length)throw Error('Render finalization could not be recorded');
}

export async function completeRenderCleanup(sql,id,revision){
  const rows=await sql`
    UPDATE render_jobs SET cleanup_pending=false,updated_at=now()
    WHERE episode_id=${id}::uuid AND revision=${revision} AND status='ready'
    RETURNING revision`;
  if(!rows.length)throw Error('Render cleanup could not be recorded');
}

export async function failRenderBatch(sql,id,revision,index,code){
  const safeCode=String(code).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,36)||'error';
  const rows=await sql`
    WITH failed AS (
      UPDATE render_jobs SET status='failed',updated_at=now()
      WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running' AND started_batch=${index}
      RETURNING episode_id,revision
    )
    UPDATE episode_revisions r SET status='failed',error_code=${safeCode},updated_at=now()
    FROM failed WHERE r.episode_id=failed.episode_id AND r.revision=failed.revision AND r.status='running'
    RETURNING r.revision`;
  if(!rows.length)throw Error('Render failure could not be recorded');
}
