import { neon } from '@neondatabase/serverless';
import { catalog } from '../src/catalog.mjs';
import { audioStorage } from '../src/storage.mjs';
export default async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(process.env.VERCEL_ENV!=='preview')return res.status(404).end();
  if(req.method!=='GET')return res.status(405).end();
  try {
    const c=catalog(neon(process.env.DATABASE_URL));
    const id=req.query?.id;
    if(!id)return res.status(200).json({episodes:await c.list()});
    const episode=await c.get(id);
    if(!episode)return res.status(404).json({error:'Not found'});
    const {audio_key,...data}=episode;
    const audioUrl=audio_key?await audioStorage().url(audio_key,3600):null;
    return res.status(200).json({...data,audioUrl});
  }catch{return res.status(400).json({error:'Unable to read library'});}
}
