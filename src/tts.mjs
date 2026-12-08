import { generateSpeech } from 'ai';
import { gateway } from '@ai-sdk/gateway';
import { combineWav } from './wav.mjs';
// Temporary evaluation only: Vercel's explicitly free Fish Audio endpoint.
// No paid fallback. Fail closed after the published promotion ends.
export async function renderTrial(script) {
  if(Date.now()>=Date.parse('2027-01-01T00:00:00Z')) throw Error('Free trial expired');
  if(script.utterances.length>8||script.utterances.reduce((n,u)=>n+u.text.length,0)>1200) throw Error('Trial limit');
  const model=gateway.speechModel('fish-audio/s3-pro-free');
  const clips=[];
  // Limit concurrency, preserve order. No automatic retries or text rewriting.
  for(let i=0;i<script.utterances.length;i+=2){
    const group=await Promise.all(script.utterances.slice(i,i+2).map(async u=>{
      const result=await generateSpeech({model,text:u.reading??u.text,voice:'933563129e564b19a115bedd57b7406a',outputFormat:'wav',maxRetries:0,abortSignal:AbortSignal.timeout(45000)});
      return {bytes:result.audio.uint8Array,pauseAfterMs:u.pauseAfterMs};
    }));
    clips.push(...group);
  }
  return combineWav(clips);
}
