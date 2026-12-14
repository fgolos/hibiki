import { catalog } from './catalog.mjs';
import { validateScript } from './script.mjs';
import { renderSpeech,renderGrant,requireRenderGrant,validateRenderPlan } from './speech.mjs';
import { audioStorage } from './storage.mjs';
import { createRenderApproval,verifyRenderApproval } from './long-render-plan.mjs';
import { claimRenderJob,markRenderUnknown } from './long-render-jobs.mjs';

export function libraryOps(sql,{origin,env=process.env,render=renderSpeech,storage=audioStorage,authorizeRender=renderGrant,startLongRender}={}){
  const c=catalog(sql);
  const link=id=>origin+'/#'+id;
  const publicRow=row=>{const {audio_key,...safe}=row;return {...safe,url:link(row.id)};};
  return {
    async list_episodes(args){return (await c.list(args)).map(publicRow);},
    async get_episode({id}){
      const row=await c.get(id);if(!row)throw Error('Episode not found');
      return publicRow(row);
    },
    async create_episode({script,idempotency_key}){return publicRow(await c.create(script,idempotency_key));},
    async list_categories(){return sql`SELECT category,count(*)::int AS episodes FROM episodes CROSS JOIN LATERAL unnest(categories) AS category WHERE deleted_at IS NULL GROUP BY category ORDER BY category`;},
    async update_metadata({id,title,description,categories}){
      if(title===undefined&&description===undefined&&categories===undefined)throw Error('Provide metadata to change');
      const rows=await sql`UPDATE episodes SET title=coalesce(${title??null},title),description=coalesce(${description??null},description),categories=coalesce(${categories??null}::text[],categories),updated_at=now() WHERE id=${id}::uuid AND deleted_at IS NULL RETURNING id,title,description,categories`;
      if(!rows.length)throw Error('Episode not found');return publicRow(rows[0]);
    },
    async revise_episode({id,expected_revision,script}){
      const errors=validateScript(script);if(errors.length)throw Error('Invalid script: '+errors.join('; '));
      const payload=JSON.stringify(script);
      const rows=await sql`INSERT INTO episode_revisions(episode_id,revision,script)
      SELECT e.id,${expected_revision+1},${payload}::jsonb FROM episodes e
      WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND (SELECT max(revision) FROM episode_revisions WHERE episode_id=e.id)=${expected_revision}
      ON CONFLICT DO NOTHING RETURNING episode_id AS id,revision,status`;
      if(rows.length)return publicRow(rows[0]);
      const existing=await sql`SELECT e.id,r.revision,r.status FROM episodes e JOIN episode_revisions r ON r.episode_id=e.id WHERE e.id=${id}::uuid AND e.deleted_at IS NULL AND r.revision=${expected_revision+1} AND r.script=${payload}::jsonb AND r.revision=(SELECT max(revision) FROM episode_revisions WHERE episode_id=e.id)`;
      if(!existing.length)throw Error('Revision conflict: read the latest episode');return publicRow(existing[0]);
    },
    async delete_episode({id,confirm_title}){
      const rows=await sql`UPDATE episodes SET deleted_at=now(),updated_at=now() WHERE id=${id}::uuid AND title=${confirm_title} AND deleted_at IS NULL RETURNING id`;
      if(!rows.length)throw Error('Episode not found or title changed');return {id,deleted:true};
    },
    async prepare_render({id,revision,transport='rest'}){
      if(!startLongRender)throw Error('Rendering disabled: long rendering unavailable');
      const latest=await c.get(id);
      if(!latest||latest.revision!==revision)throw Error('Revision conflict: read the latest episode');
      if(latest.status!=='queued')throw Error('Render unavailable: revision is not queued');
      return createRenderApproval(env,id,revision,latest.script,transport);
    },
    async render_episode({id,revision,transport='rest',planFingerprint}){
      if(startLongRender){
        const latest=await c.get(id);
        if(!latest||latest.revision!==revision)throw Error('Revision conflict: read the latest episode');
        if(latest.status!=='queued')return publicRow(latest);
        const plan=verifyRenderApproval(env,planFingerprint,id,revision,latest.script,transport);
        requireRenderGrant(env,id,revision,plan.profile,authorizeRender);
        await claimRenderJob(sql,id,revision,latest.script,plan);
        try{await startLongRender(id,revision,plan.batches);}
        catch{
          await markRenderUnknown(sql,id,revision).catch(()=>{});
          throw Error('Render start outcome unknown; manual investigation required');
        }
        return {id,revision,status:'running',url:link(id),requests:plan.requests};
      }
      if(transport!=='rest')throw Error('Rendering disabled: selected transport requires long rendering');
      const grant=authorizeRender(env,id,revision);
      if(!grant)throw Error('Rendering disabled: owner must approve TTS budget');
      const latest=await c.get(id);if(!latest||latest.revision!==revision)throw Error('Revision conflict: read the latest episode');
      if(latest.status!=='queued')return publicRow(latest);
      const script=latest.script;
      if(validateScript(script).length)throw Error('Invalid script: structural validation failed');
      try{validateRenderPlan(script,grant);}catch(e){throw Error('Render exceeds current limits or unsupported script: '+e.message);}
      // Atomic claim: concurrent calls never synthesize the same revision twice.
      const claim=await sql`UPDATE episode_revisions r SET status='running',error_code=NULL,updated_at=now()
      WHERE r.episode_id=${id}::uuid AND r.revision=${revision} AND r.status='queued'
      AND EXISTS(SELECT 1 FROM episodes e WHERE e.id=r.episode_id AND e.deleted_at IS NULL)
      AND r.revision=(SELECT max(r2.revision) FROM episode_revisions r2 WHERE r2.episode_id=r.episode_id)
      RETURNING revision`;
      if(!claim.length){const row=await c.get(id);if(!row)throw Error('Episode not found');return publicRow(row);}
      try{
        const output=await render(script,env,undefined,grant),key='episodes/'+id+'/'+revision+'.wav';
        if(!Number.isInteger(output.durationMs)||output.durationMs<=0||output.durationMs>grant.maxDurationMs)throw Error('Invalid render duration');
        await storage(env).put(key,output.bytes,'audio/wav');
        await sql.transaction([
          sql`UPDATE episode_revisions SET status='ready',audio_key=${key},duration_ms=${output.durationMs},updated_at=now() WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'`,
          sql`UPDATE episodes SET active_revision=${revision},updated_at=now() WHERE id=${id}::uuid AND deleted_at IS NULL AND (active_revision IS NULL OR active_revision<${revision}) AND EXISTS(SELECT 1 FROM episode_revisions WHERE episode_id=${id}::uuid AND revision=${revision} AND status='ready')`
        ]);
        return {id,revision,status:'ready',durationMs:output.durationMs,url:link(id),...(output.warnings?.length?{warnings:output.warnings}:{})};
      }catch(e){
        const code=String(e?.statusCode??e?.name??'error').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,36);
        const fragmentIndex=Number.isInteger(e?.fragmentIndex)&&e.fragmentIndex>=1&&e.fragmentIndex<=grant.maxFragments?e.fragmentIndex:null;
        const errorCode=fragmentIndex?code+'_f'+fragmentIndex:code;
        const metrics=e?.audioMetrics;
        const metricKeys=['durationMs','longestQuietMs','longestQuietStartMs','quietPercent'];
        const diagnostic=fragmentIndex?{fragmentIndex,...(metrics&&metricKeys.every(k=>Number.isFinite(metrics[k]))?Object.fromEntries(metricKeys.map(k=>[k,metrics[k]])):{})}:null;
        await sql`UPDATE episode_revisions SET status='failed',error_code=${errorCode},updated_at=now() WHERE episode_id=${id}::uuid AND revision=${revision} AND status='running'`;
        return {id,revision,status:'failed',url:link(id),code,...(diagnostic?{diagnostic}:{})};
      }
    }
  };
}
