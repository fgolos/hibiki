import { neon } from '@neondatabase/serverless';
import { renderBatch,finalizeRender } from '../src/long-render-worker.mjs';

export async function longRender(id,jobId,batches){
  'use workflow';
  for(let i=0;i<batches;i++)await batch(id,jobId,i);
  return await finalize(id,jobId);
}

async function batch(id,jobId,index){
  'use step';
  if(!process.env.DATABASE_URL)throw Error('Database unavailable');
  return renderBatch(neon(process.env.DATABASE_URL),id,jobId,index);
}
batch.maxRetries=0;

async function finalize(id,jobId){
  'use step';
  if(!process.env.DATABASE_URL)throw Error('Database unavailable');
  return finalizeRender(neon(process.env.DATABASE_URL),id,jobId);
}
finalize.maxRetries=0;
