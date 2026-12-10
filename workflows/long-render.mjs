import { neon } from '@neondatabase/serverless';
import { renderBatch,finalizeRender } from '../src/long-render-worker.mjs';

export async function longRender(id,revision,batches){
  'use workflow';
  for(let i=0;i<batches;i++)await batch(id,revision,i);
  return await finalize(id,revision);
}

async function batch(id,revision,index){
  'use step';
  if(!process.env.DATABASE_URL)throw Error('Database unavailable');
  return renderBatch(neon(process.env.DATABASE_URL),id,revision,index);
}
batch.maxRetries=0;

async function finalize(id,revision){
  'use step';
  if(!process.env.DATABASE_URL)throw Error('Database unavailable');
  return finalizeRender(neon(process.env.DATABASE_URL),id,revision);
}
finalize.maxRetries=0;
