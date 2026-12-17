import { neon } from '@neondatabase/serverless';
import { catalog, listLibraryPage } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';
import { z } from 'zod';
import { permanentlyDeleteEpisode } from '../src/permanent-delete.mjs';

const metadataSchema=z.object({
  id:z.string().uuid(),
  title:z.string().trim().min(1).max(160),
  description:z.string().max(2000),
  categories:z.array(z.string().trim().min(1).max(80)).max(12),
  expected:z.object({
    title:z.string().max(160),description:z.string().max(2000),
    categories:z.array(z.string().max(80)).max(12)
  }).strict()
}).strict();
const deleteSchema=z.object({id:z.string().uuid(),expected_title:z.string().min(1).max(160)}).strict();
function sameOriginJson(req,env){
 return Boolean(env.HIBIKI_WEB_ORIGIN&&req.headers.origin===env.HIBIKI_WEB_ORIGIN&&
   /^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')&&
   (!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin'));
}

export function createLibraryHandler({env=process.env,connect=()=>neon(env.DATABASE_URL),storage=audioStorage}={}){
 return async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(env.VERCEL_ENV!=='preview')return res.status(404).end();
  if(req.method==='DELETE'){
    if(!sameOriginJson(req,env))return res.status(403).json({error:'Изменение запрещено'});
    const parsed=deleteSchema.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Не удалось подтвердить урок для удаления'});
    const {id,expected_title}=parsed.data;
    try{
      const result=await permanentlyDeleteEpisode(connect(),storage(),{id,expectedTitle:expected_title});
      return res.status(200).json(result);
    }catch(error){
      const message=error.message||'Не удалось удалить урок';
      if(message==='Episode not found or title changed')return res.status(409).json({error:'Урок изменился или недоступен. Обновите страницу.'});
      if(message==='Episode cannot be deleted while audio is rendering')return res.status(409).json({error:'Сначала дождитесь завершения озвучивания.'});
      if(message==='Episode deletion paused: retained legacy data requires separately approved cleanup')return res.status(409).json({error:'Удаление временно недоступно: сохранённые старые данные нужно отдельно очистить и проверить.'});
      if(message==='Episode audio metadata is invalid; deletion paused')return res.status(409).json({error:'Урок содержит некорректные данные аудио. Удаление не начато.'});
      const pending=/Episode hidden|episode records remain/.test(message);
      return res.status(pending?502:500).json({error:pending?'Урок скрыт, но не все аудиофайлы удалены. Повторите удаление.':'Не удалось завершить удаление. Проверьте состояние урока перед повторной попыткой.',deletionPending:pending});
    }
  }
  if(req.method==='PATCH'){
    if(!sameOriginJson(req,env))
      return res.status(403).json({error:'Изменение запрещено'});
    const parsed=metadataSchema.safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:'Проверьте название, описание и категории'});
    const {id,title,description,categories,expected}=parsed.data;
    try{
      const sql=connect();
      const rows=await sql`UPDATE episodes SET title=${title},description=${description},categories=${categories}::text[],updated_at=now()
        WHERE id=${id}::uuid AND deleted_at IS NULL AND title=${expected.title}
          AND description=${expected.description} AND categories=${expected.categories}::text[]
        RETURNING id,title,description,categories`;
      if(!rows.length)return res.status(409).json({error:'Урок изменился или недоступен. Обновите страницу перед повторной попыткой.'});
      return res.status(200).json(rows[0]);
    }catch{return res.status(500).json({error:'Не удалось сохранить изменения. Проверьте урок перед повторной попыткой.'});}
  }
  if(req.method!=='GET')return res.status(405).end();
  try {
    const c=catalog(connect());
    const id=req.query?.id;
    if(!id){
      const [page,categories]=await Promise.all([
        listLibraryPage(c,{search:req.query?.search??'',category:req.query?.category??'',sort:req.query?.sort??'newest',offset:req.query?.offset??0}),c.listCategories()
      ]);
      return res.status(200).json({...page,categories});
    }
    const progressOnly=req.query?.progress==='1';
    const episode=progressOnly?await c.getRenderProgress(id):await c.get(id);
    if(!episode){
      const hidden=await connect()`SELECT title FROM episodes WHERE id=${id}::uuid AND deleted_at IS NOT NULL`;
      if(hidden.length)return res.status(200).json({id,title:hidden[0].title,deletionPending:true,metadataWritable:true});
      return res.status(404).json({error:'Not found'});
    }
    if(progressOnly)return res.status(200).json(episode);
    const {audio_key,...data}=episode;
    const audioUrl=episode.status==='ready'&&audio_key?await storage().url(audio_key,3600):null;
    return res.status(200).json({...data,audioUrl,metadataWritable:true});
  }catch{return res.status(400).json({error:'Unable to read library'});}
 };
}
export default createLibraryHandler();
