import { hash } from './mcp-auth.mjs';

export async function claimRenderJob(sql,id,jobId,script,plan,{retry=false}={}){
  const payload=JSON.stringify(script),scriptHash=hash(payload);
  const planFingerprint=hash(JSON.stringify({id,jobId,script,plan}));
  const rows=await sql`
    WITH eligible AS MATERIALIZED (
      SELECT e.id FROM episodes e
      WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND e.script=${payload}::jsonb
        AND ((e.status='draft' AND ${!retry}) OR (e.status='failed' AND ${retry}))
      FOR UPDATE OF e
    ), job AS (
      INSERT INTO render_jobs(id,episode_id,script_hash,profile,fragment_count,batch_count,transport,plan_fingerprint,status,stage,progress_version)
      SELECT ${jobId}::uuid,id,${scriptHash},${plan.profile},${plan.requests},${plan.batches},
        ${plan.transport},${planFingerprint},'queued','queued',1 FROM eligible
      ON CONFLICT (episode_id) DO UPDATE SET
        id=EXCLUDED.id,script_hash=EXCLUDED.script_hash,profile=EXCLUDED.profile,
        fragment_count=EXCLUDED.fragment_count,batch_count=EXCLUDED.batch_count,
        transport=EXCLUDED.transport,plan_fingerprint=EXCLUDED.plan_fingerprint,
        completed_batches=0,started_batch=NULL,completed_fragments=0,duration_ms=0,
        warnings='[]'::jsonb,cleanup_pending=true,status='queued',stage='queued',
        progress_version=1,error_code=NULL,failure_diagnostic=NULL,created_at=now(),updated_at=now()
      WHERE render_jobs.status='failed' AND render_jobs.stage='failed' AND NOT render_jobs.cleanup_pending
      RETURNING episode_id,id
    )
    UPDATE episodes e SET status='queued',error_code=NULL,updated_at=now()
    FROM job WHERE e.id=job.episode_id RETURNING e.id,job.id AS job_id`;
  if(!rows.length)throw Error('Render unavailable: episode changed or previous attempt needs cleanup');
  return rows[0];
}

export async function updateRenderProgress(sql,id,jobId,completedFragments,stage='synthesizing'){
  if(!Number.isInteger(completedFragments)||completedFragments<0)throw Error('Invalid completed fragment count');
  if(!['queued','synthesizing','assembling','uploading','activating'].includes(stage))
    throw Error('Invalid render stage');
  const rows=await sql`
    UPDATE render_jobs j SET
      completed_fragments=GREATEST(j.completed_fragments,LEAST(${completedFragments},j.fragment_count)),
      stage=CASE WHEN
        array_position(ARRAY['queued','synthesizing','assembling','uploading','activating'],${stage})
        >= array_position(ARRAY['queued','synthesizing','assembling','uploading','activating'],j.stage)
        THEN ${stage} ELSE j.stage END,
      progress_version=j.progress_version+1,updated_at=now()
    WHERE j.episode_id=${id}::uuid AND j.id=${jobId}::uuid AND j.status='running' AND j.stage<>'unknown'
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=j.episode_id AND e.deleted_at IS NULL AND e.status='running')
    RETURNING progress_version,completed_fragments,fragment_count,stage,status`;
  if(!rows.length)throw Error('Render progress could not be recorded');
  return rows[0];
}

export async function markRenderUnknown(sql,id,jobId){
  const rows=await sql`
    UPDATE render_jobs j SET stage='unknown',progress_version=j.progress_version+1,updated_at=now()
    WHERE j.episode_id=${id}::uuid AND j.id=${jobId}::uuid AND j.status IN ('queued','running')
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=j.episode_id AND e.deleted_at IS NULL AND e.status IN ('queued','running'))
    RETURNING progress_version,completed_fragments,fragment_count,stage,status`;
  if(!rows.length)throw Error('Unknown render outcome could not be recorded');
  return rows[0];
}

export async function claimRenderBatch(sql,id,jobId,index){
  const rows=await sql`
    WITH eligible AS MATERIALIZED (
      SELECT id FROM episodes WHERE id=${id}::uuid AND deleted_at IS NULL
        AND status IN ('queued','running') FOR UPDATE
    ), claimed AS (
      UPDATE render_jobs j SET started_batch=${index},status='running',stage='synthesizing',
        progress_version=j.progress_version+1,updated_at=now()
      FROM eligible e
      WHERE j.episode_id=e.id AND j.id=${jobId}::uuid AND j.status IN ('queued','running')
        AND j.stage<>'unknown' AND j.started_batch IS NULL
        AND j.completed_batches=${index} AND j.completed_batches<j.batch_count
      RETURNING j.episode_id,j.fragment_count,j.batch_count,j.duration_ms,j.script_hash,j.profile,j.transport,j.plan_fingerprint
    ), running AS (
      UPDATE episodes e SET status='running',updated_at=now()
      FROM claimed c WHERE e.id=c.episode_id RETURNING e.id
    )
    SELECT c.* FROM claimed c JOIN running r ON r.id=c.episode_id`;
  if(!rows.length)throw Error('Render batch unavailable: already claimed or job changed');
  return rows[0];
}

export async function completeRenderBatch(sql,id,jobId,index,durationMs,maxDurationMs,warnings=[],completedFragments=null){
  if(!Number.isInteger(durationMs)||durationMs<=0)throw Error('Invalid batch duration');
  const warningJson=JSON.stringify(warnings);
  const fragmentProgress=Number.isInteger(completedFragments)?completedFragments:0;
  const rows=await sql`
    UPDATE render_jobs j SET completed_batches=j.completed_batches+1,started_batch=NULL,
      completed_fragments=GREATEST(j.completed_fragments,LEAST(${fragmentProgress},j.fragment_count)),
      stage=CASE WHEN j.completed_batches+1>=j.batch_count THEN 'assembling' ELSE 'synthesizing' END,
      duration_ms=j.duration_ms+${durationMs},warnings=j.warnings||${warningJson}::jsonb,
      progress_version=j.progress_version+1,updated_at=now()
    WHERE j.episode_id=${id}::uuid AND j.id=${jobId}::uuid AND j.status='running' AND j.stage<>'unknown'
      AND j.started_batch=${index} AND j.completed_batches=${index} AND j.duration_ms+${durationMs}<=${maxDurationMs}
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=j.episode_id AND e.deleted_at IS NULL AND e.status='running')
    RETURNING completed_batches`;
  if(!rows.length)throw Error('Render batch unavailable or duration limit exceeded');
}

export async function claimRenderFinalization(sql,id,jobId){
  const rows=await sql`
    UPDATE render_jobs j SET started_batch=j.completed_batches,stage='assembling',
      progress_version=j.progress_version+1,updated_at=now()
    FROM episodes e
    WHERE j.episode_id=${id}::uuid AND j.id=${jobId}::uuid AND j.status='running' AND j.stage<>'unknown'
      AND j.started_batch IS NULL AND j.completed_batches=j.batch_count
      AND e.id=j.episode_id AND e.deleted_at IS NULL AND e.status='running'
    RETURNING j.batch_count,j.fragment_count,j.duration_ms,j.warnings,j.transport,j.plan_fingerprint,j.script_hash,e.script`;
  if(!rows.length)throw Error('Render finalization unavailable: already claimed or incomplete');
  return rows[0];
}

export async function completeRenderJob(sql,id,jobId,key,durationMs,batchCount,fragmentCount,timeline,script,audioSha256){
  if(timeline!==null&&(!timeline||typeof timeline!=='object'||Array.isArray(timeline)))throw Error('Invalid audio timeline');
  if(!/^[a-f0-9]{64}$/.test(audioSha256))throw Error('Invalid audio hash');
  const timelineJson=timeline===null?null:JSON.stringify(timeline),payload=JSON.stringify(script);
  const rows=await sql`
    WITH eligible AS MATERIALIZED (
      SELECT id FROM episodes WHERE id=${id}::uuid AND deleted_at IS NULL AND status='running'
        AND script=${payload}::jsonb FOR UPDATE
    ), finished AS (
      UPDATE render_jobs j SET status='ready',stage='ready',completed_fragments=${fragmentCount},
        progress_version=j.progress_version+1,updated_at=now()
      FROM eligible e WHERE j.episode_id=e.id AND j.id=${jobId}::uuid AND j.status='running'
        AND j.stage<>'unknown' AND j.script_hash=${hash(payload)}
        AND (j.transport='rest' OR ${timelineJson}::jsonb IS NOT NULL)
        AND j.started_batch=${batchCount} AND j.completed_batches=j.batch_count
        AND j.fragment_count=${fragmentCount}
      RETURNING j.episode_id
    )
    UPDATE episodes e SET status='ready',audio_key=${key},duration_ms=${durationMs},
      audio_sha256=${audioSha256},audio_timeline=${timelineJson}::jsonb,
      generated_at=now(),updated_at=now()
    FROM finished WHERE e.id=finished.episode_id RETURNING e.id`;
  if(!rows.length)throw Error('Render finalization could not be recorded');
}

export async function completeRenderCleanup(sql,id,jobId){
  const rows=await sql`
    UPDATE render_jobs j SET cleanup_pending=false,progress_version=j.progress_version+1,updated_at=now()
    WHERE j.episode_id=${id}::uuid AND j.id=${jobId}::uuid AND j.status='ready'
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=j.episode_id AND e.deleted_at IS NULL AND e.status='ready')
    RETURNING j.id`;
  if(!rows.length)throw Error('Render cleanup could not be recorded');
}

export async function failRenderBatch(sql,id,jobId,index,code,diagnostic=null){
  const safeCode=String(code).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,36)||'error';
  const diagnosticJson=diagnostic===null?null:JSON.stringify(diagnostic);
  const rows=await sql`
    WITH eligible AS MATERIALIZED (
      SELECT id FROM episodes WHERE id=${id}::uuid AND deleted_at IS NULL
        AND status IN ('queued','running') FOR UPDATE
    ), failed AS (
      UPDATE render_jobs j SET status='failed',stage='failed',error_code=${safeCode},failure_diagnostic=${diagnosticJson}::jsonb,
        progress_version=j.progress_version+1,updated_at=now()
      FROM eligible e WHERE j.episode_id=e.id AND j.id=${jobId}::uuid AND j.status='running'
        AND j.stage<>'unknown' AND j.started_batch=${index} RETURNING j.episode_id
    )
    UPDATE episodes e SET status='failed',error_code=${safeCode},updated_at=now()
    FROM failed WHERE e.id=failed.episode_id RETURNING e.id`;
  if(!rows.length)throw Error('Render failure could not be recorded');
}
