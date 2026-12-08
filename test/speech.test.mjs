import test from 'node:test';
import assert from 'node:assert/strict';
import {renderGrant,renderSpeech,pcmToWav,renderRealtime} from '../src/speech.mjs';
import {readWav} from '../src/wav.mjs';
import {utteranceSSML} from '../src/azure-tts.mjs';
const id='a',revision=1;
const grant=renderGrant({VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile:'openai-marin'}])},id,1);
test('sample grant strict ID, revision, environment and fixed limits',()=>{
 assert.deepEqual(grant,{sample:true,maxUtterances:1,maxCharacters:400,profile:'openai-marin'});
 for(const env of [{VERCEL_ENV:'production'},{VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:'bad'},{VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision:2,profile:'openai-marin'}])}])assert.equal(renderGrant(env,id,1),null);
});
test('OpenAI adapter sends bounded sample with approved voice and unchanged text',async()=>{
 const script={utterances:[{locale:'ru-RU',text:'Завтра я еду в Японию.'}]};let calls=0;
 const result=await renderSpeech(script,{OPENAI_API_KEY:'test-key'},undefined,grant,async(text,voice,key,{maxBytes})=>{
 calls++;assert.equal(text,script.utterances[0].text);assert.equal(voice,'marin');assert.equal(key,'test-key');assert.equal(maxBytes,2160000);
 return Buffer.alloc(4800);
 });
 assert.equal(calls,1);assert.equal(result.durationMs,100);assert.equal(readWav(result.bytes).rate,24000);
 await assert.rejects(renderSpeech(script,{},undefined,grant,()=>{throw Error('unexpected')}),/not configured/);
 assert.throws(()=>pcmToWav(new Uint8Array(3)),/Invalid PCM/);
});
class FakeSocket extends EventTarget{
 sent=[];closed=false;
 send(raw){this.sent.push(JSON.parse(raw));}
 close(){this.closed=true;}
 emit(e){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(e)}));}
}
const text='Завтра я еду в Японию.';
function session(options={}){
 const ws=new FakeSocket(),promise=renderRealtime(text,'cedar','test-key',{connect:(url,opts)=>{
 assert.equal(url,'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');assert.equal(opts.headers.Authorization,'Bearer test-key');return ws;
 },...options});
 ws.emit({type:'session.created'});ws.emit({type:'session.created'});
 assert.equal(ws.sent.length,1);assert.equal(ws.sent[0].type,'response.create');
 const resp=ws.sent[0].response;
 assert.equal(resp.audio.output.voice,'cedar');assert.equal(resp.audio.output.format.rate,24000);assert.equal(resp.input[0].content[0].text,text);assert.equal(resp.max_output_tokens,2048);
 ws.emit({type:'response.created',response:{id:'response-a'}});
 return {ws,promise};
}
test('Realtime assembles one completed audio response with faithful transcript',async()=>{
 const {ws,promise}=session();
 for(let i=0;i<2;i++)ws.emit({type:'response.output_audio.delta',response_id:'response-a',delta:Buffer.alloc(2400,i).toString('base64')});
 ws.emit({type:'response.done',response:{id:'response-a',status:'completed',output:[{content:[{type:'output_audio',transcript:'Завтра я еду в Японию!'}]}]}});
 assert.equal((await promise).length,4800);assert.equal(ws.closed,true);
});
test('Realtime rejects rewritten text and incomplete responses',async()=>{
 for(const [status,transcript,code] of [['completed','Привет!', 'realtime_transcript_mismatch'],['incomplete',text,'realtime_incomplete']]){
 const {ws,promise}=session();ws.emit({type:'response.output_audio.delta',response_id:'response-a',delta:Buffer.alloc(2400).toString('base64')});
 ws.emit({type:'response.done',response:{id:'response-a',status,output:[{content:[{type:'output_audio',transcript}]}]}});
 await assert.rejects(promise,e=>e.statusCode===code);assert.equal(ws.closed,true);
 }
});
test('Realtime bounds output and suppresses raw errors',async()=>{
 const {ws,promise}=session({maxBytes:2});ws.emit({type:'response.output_audio.delta',response_id:'response-a',delta:Buffer.alloc(4).toString('base64')});
 await assert.rejects(promise,e=>e.statusCode==='realtime_duration_limit');assert.equal(ws.closed,true);
 const s=session();s.ws.emit({type:'error',error:{code:'permission_denied',message:'do not expose raw provider message'}});
 await assert.rejects(s.promise,e=>e.statusCode==='permission_denied'&&!e.message.includes('raw'));
});
test('Realtime timeout closes without retry',async()=>{
 const {ws,promise}=session({timeoutMs:10});
 await assert.rejects(promise,e=>e.statusCode==='realtime_timeout');assert.equal(ws.closed,true);assert.equal(ws.sent.length,1);
});
test('Azure alternate Russian voice is explicit and does not alter Japanese voices',()=>{
 assert.match(utteranceSSML({locale:'ru-RU',text:'Привет'},'ru-RU-DmitryNeural'),/ru-RU-DmitryNeural/);
 assert.match(utteranceSSML({locale:'ja-JP',text:'日本語'},'ru-RU-DmitryNeural'),/ja-JP-NanamiNeural/);
});

test('three new Azure profiles are one-shot, Russian-only, duration bounded',async()=>{
 const env={VERCEL_ENV:'preview',AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'test-key'};
 for(const [profile,name] of [['azure-masha-mai','ru-RU-Masha:MAI-Voice-2.1'],['azure-lev-mai','ru-RU-Lev:MAI-Voice-2.1'],['azure-dariya','ru-RU-DariyaNeural']]){
  const g=renderGrant({...env,HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile}])},id,revision);
  const script={utterances:[{locale:'ru-RU',text:'Завтра я еду в Японию.'}]};let calls=0;
  const request=async(url,options)=>{calls++;assert.equal(options.method,'POST');assert.ok(options.body.includes(name));return {ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800))};};
  assert.equal((await renderSpeech(script,env,request,g)).durationMs,100);assert.equal(calls,1);
  await assert.rejects(renderSpeech(script,env,request,{profile}),/approved/);
  await assert.rejects(renderSpeech({utterances:[{locale:'ja-JP',text:'日本語'}]},env,request,g),/approved/);assert.equal(calls,1);
  await assert.rejects(renderSpeech(script,env,async()=>({ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(48000*46))}),g),/duration limit/);
 }
});

test('neutral MAI profiles render one approved Russian sample without expressive styling',async()=>{
 const env={VERCEL_ENV:'preview',AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'test-key'};
 for(const [profile,name] of [['azure-masha-mai-neutral','ru-RU-Masha:MAI-Voice-2.1'],['azure-lev-mai-neutral','ru-RU-Lev:MAI-Voice-2.1']]){
  const g=renderGrant({...env,HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile}])},id,revision);
  let calls=0;
  const request=async(url,options)=>{calls++;assert.ok(options.body.includes(name));assert.doesNotMatch(options.body,/express-as/);return {ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800))};};
  const script={utterances:[{locale:'ru-RU',text:'Завтра я еду в Японию.'}]};
  assert.equal((await renderSpeech(script,env,request,g)).durationMs,100);assert.equal(calls,1);
  await assert.rejects(renderSpeech(script,env,request,{profile}),/approved/);
 }
});

test('MAI style profiles render one approved Russian sample with the selected style',async()=>{
 const env={VERCEL_ENV:'preview',AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'test-key'};
 for(const [profile,name,style] of [['azure-masha-mai-encouraging','ru-RU-Masha:MAI-Voice-2.1','encouraging'],['azure-lev-mai-caringempathy','ru-RU-Lev:MAI-Voice-2.1','caringempathy']]){
  const g=renderGrant({...env,HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile}])},id,revision);
  let calls=0;
  const request=async(url,options)=>{calls++;assert.ok(options.body.includes(name));assert.ok(options.body.includes('style="'+style+'"'));return {ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800))};};
  const script={utterances:[{locale:'ru-RU',text:'Завтра я еду в Японию.'}]};
  assert.equal((await renderSpeech(script,env,request,g)).durationMs,100);assert.equal(calls,1);
  await assert.rejects(renderSpeech(script,env,request,{profile}),/approved/);
 }
});

test('unsupported full Masha lesson profile fails closed',()=>{
 const env={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'1',HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging'};
 assert.equal(renderGrant(env,id,revision),null);
 assert.equal(renderGrant({...env,VERCEL_ENV:'production'},id,revision),null);
 assert.equal(renderGrant(env,'other',revision),null);
 assert.equal(renderGrant(env,id,2),null);
 assert.equal(renderGrant({...env,HIBIKI_RENDER_PROFILE:'unknown'},id,revision),null);
 assert.deepEqual(renderGrant({...env,HIBIKI_RENDER_PROFILE:''},id,revision),{maxUtterances:30,maxCharacters:3000,profile:'azure-svetlana'});
});

test('one-request lesson grant is preview-only and limited to the exact episode and revision',()=>{
 const env={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'1',HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging-single'};
 assert.deepEqual(renderGrant(env,id,revision),{maxUtterances:65,maxCharacters:3000,profile:'azure-masha-mai-encouraging',singleRequest:true});
 assert.equal(renderGrant({...env,VERCEL_ENV:'production'},id,revision),null);
 assert.equal(renderGrant(env,'other',revision),null);
 assert.equal(renderGrant(env,id,2),null);
});
