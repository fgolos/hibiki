import { neon } from '@neondatabase/serverless';
import { catalog } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';
import { renderTrial } from '../src/tts.mjs';
import { renderAzure } from '../src/azure-tts.mjs';
import script from '../examples/first-lesson.mjs';
// One protected Preview-only, fixed-input trial. Not a general rendering API.
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(process.env.VERCEL_ENV!=='preview')return res.status(404).end();
  if(req.method!=='GET')return res.status(405).end();
  const sql=neon(process.env.DATABASE_URL);
  const azure=process.env.HIBIKI_TTS_PROVIDER==='azure';
  const retry=azure&&req.query?.retry==='1';
  if(azure&&(!process.env.AZURE_SPEECH_KEY||!process.env.AZURE_SPEECH_REGION))return res.status(503).json({error:'Azure Speech not configured'});
  let episode;
  try {
    episode=await catalog(sql).create(script,'first-lesson-trial-v1');
    const claimed=await sql`UPDATE episode_revisions SET status='running',error_code=NULL,updated_at=now() WHERE episode_id=${episode.id} AND revision=1 AND (status='queued' OR (${retry} AND status='failed' AND error_code='403')) RETURNING revision`;
    if(!claimed.length)return res.status(200).json({id:episode.id,status:episode.status});
    const output=await (azure?renderAzure(script):renderTrial(script)),key='episodes/'+episode.id+'/1.wav';
    await audioStorage().put(key,output.bytes,'audio/wav');
    await sql.transaction([
      sql`UPDATE episode_revisions SET status='ready',audio_key=${key},duration_ms=${output.durationMs},updated_at=now() WHERE episode_id=${episode.id} AND revision=1 AND status='running'`,
      sql`UPDATE episodes SET active_revision=1,updated_at=now() WHERE id=${episode.id}`
    ]);
    return res.status(200).json({id:episode.id,status:'ready',durationMs:output.durationMs});
  }catch(e){
    const code=String(e?.statusCode??e?.name??'error').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40);
    if(episode)await sql`UPDATE episode_revisions SET status='failed',error_code=${code},updated_at=now() WHERE episode_id=${episode.id} AND revision=1 AND status='running'`;
    return res.status(502).json({id:episode?.id,status:'failed',code});
  }
}
