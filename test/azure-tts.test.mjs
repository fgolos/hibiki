import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utteranceSSML,renderAzure,planFragments,checkSpeechClip,LIMITS} from '../src/azure-tts.mjs';
import {readWav} from '../src/wav.mjs';

function wav(ms=1000,{amplitude=3000,rate=24000,quietFrom=Infinity,quietTo=Infinity,gaps=[]}={}){
 const samples=Math.round(ms*rate/1000), bytes=Buffer.alloc(44+samples*2);
 bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
 bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
 bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
 bytes.write('data',36);bytes.writeUInt32LE(samples*2,40);
 for(let i=0;i<samples;i++){
  const t=i/rate*1000;
  if((t<quietFrom||t>=quietTo)&&!gaps.some(([a,b])=>t>=a&&t<b))bytes.writeInt16LE(i%2?amplitude:-amplitude,44+i*2);
 }
 return bytes;
}
const env={AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'fake-unit-test-key'};
const u=(id,locale,text,extra={})=>({id,locale,text,...extra});
const ru=(id,text,extra)=>u(id,'ru-RU',text,extra);
const ja=(id,text,extra)=>u(id,'ja-JP',text,extra);
const clock=()=>{let t=0;return {now:()=>t,wait:async ms=>{t+=ms;},advance:ms=>{t+=ms;}};};
const success=bytes=>({ok:true,arrayBuffer:async()=>bytes});

test('three fixed voices, natural Masha encouraging, Japanese reading/rate and escaped XML',()=>{
 const m=utteranceSSML(ru('a','Еду & <'));
 assert.match(m,/ru-RU-Masha:MAI-Voice-2\.1/);
 assert.match(m,/style="encouraging"/);assert.match(m,/Еду &amp; &lt;/);assert.doesNotMatch(m,/prosody/);
 const n=utteranceSSML(ja('b','明日',{reading:'あした',rate:0.88}));
 assert.match(n,/ja-JP-NanamiNeural/);assert.match(n,/rate="-12%"/);assert.match(n,/あした/);assert.doesNotMatch(n,/明日|express-as/);
 assert.match(utteranceSSML(ja('c','質問',{voice:'speaker-b'})),/ja-JP-KeitaNeural/);
});
test('group compatible adjacent utterances, never cross explicit pauses, voice, language or rate boundaries',()=>{
 const script={utterances:[ru('a','Вопрос.'),ru('b','Слушай.',{pauseAfterMs:7000}),ru('c','Ответ.'),
 ja('d','明日。',{reading:'あした。',rate:.88}),ja('e','行きます。',{rate:.88,translation:'Не озвучивать'}),
 ja('f','質問。',{voice:'speaker-b',rate:.88}),ja('g','答え。',{voice:'speaker-b',rate:1,pauseAfterMs:500})]};
 const p=planFragments(script);
 assert.deepEqual(p.map(f=>[f.utteranceIds,f.text,f.pauseAfterMs]),[
 [['a','b'],'Вопрос. Слушай.',7000],[['c'],'Ответ.',0],[['d','e'],'あした。 行きます。',0],
 [['f'],'質問。',0],[['g'],'答え。',500]]);
 assert.equal(script.utterances[4].text,'行きます。');
});
test('preflight refuses mixed speech, unavailable voices/rates and oversized fragments before any provider request',async()=>{
 const invalid=[
  [ru('a','Сегодня ～んです.')],[ja('a','日本語 и русский')],[ru('a','Привет',{rate:.9})],
  [ru('a','Привет',{voice:'speaker-b'})],[ja('a','日本語',{voice:'unknown'})],[u('a','en-US','Hi')],
  [ru('a','а'.repeat(601))],Array.from({length:46},(_,i)=>i%2?ja(String(i),'日'):ru(String(i),'Да.')),
  Array.from({length:6},(_,i)=>ru(String(i),'а'.repeat(550),{pauseAfterMs:1})),
  Array.from({length:31},(_,i)=>ru(String(i),'Да.',{pauseAfterMs:30000}))
 ];
 for(const utterances of invalid)await assert.rejects(renderAzure({utterances},env,()=>{throw Error('unexpected network');},LIMITS,clock()),e=>e.message!=='unexpected network');
});
test('Azure client fails closed when unconfigured',async()=>{
 await assert.rejects(renderAzure({utterances:[]},{},()=>{throw Error('unexpected network')}),/not configured/);
});
test('sequential F0-paced requests preserve order, one voice per request, local pauses including Russian-to-Russian and final',async()=>{
 const c=clock(),starts=[],bodies=[];
 const script={utterances:[ru('a','Вопрос.',{pauseAfterMs:7000}),ru('b','Ответ.'),ja('c','明日。',{pauseAfterMs:500}),ja('d','答え。',{voice:'speaker-b',rate:.88,pauseAfterMs:1000})]};
 const result=await renderAzure(script,env,async(url,options)=>{
  starts.push(c.now());bodies.push(options.body);assert.equal(options.method,'POST');
  assert.equal((options.body.match(/<voice\b/g)||[]).length,1);assert.doesNotMatch(options.body,/<break/);
  return success(wav());
 },LIMITS,c);
 assert.deepEqual(starts,[0,3500,7000,10500]);assert.match(bodies[0],/Вопрос/);assert.match(bodies[1],/Ответ/);
 assert.match(bodies[2],/Nanami/);assert.match(bodies[3],/Keita/);
 assert.equal(result.durationMs,12500);
 const pcm=readWav(result.bytes).data;
 assert.ok(pcm.subarray(48000,48000*8).every(b=>b===0));
 assert.notEqual(pcm.readInt16LE(48000*8),0);
 assert.ok(pcm.subarray(-48000).every(b=>b===0));
});
test('rate limit holds across a long mock render; no retries or parallelism',async()=>{
 const c=clock(),starts=[];let inflight=0;
 const script={utterances:Array.from({length:40},(_,i)=>i%2?ja(String(i),'日。'):ru(String(i),'Да.'))};
 await renderAzure(script,env,async()=>{starts.push(c.now());assert.equal(++inflight,1);c.advance(100);inflight--;return success(wav());},LIMITS,c);
 assert.equal(starts.length,40);
 for(const t of starts)assert.ok(starts.filter(s=>s>t-60000&&s<=t).length<=18);
});
test('reject malformed, wrong-format, near-silent, overlong silence and implausibly short provider audio',()=>{
 assert.throws(()=>checkSpeechClip(Buffer.alloc(10),'Привет'),e=>e.statusCode==='audio_invalid');
 assert.throws(()=>checkSpeechClip(wav(1000,{rate:16000}),'Привет'),e=>e.statusCode==='audio_format');
 const spike=wav(30000,{amplitude:0});spike.writeInt16LE(3000,44);
 assert.throws(()=>checkSpeechClip(spike,'Привет'),e=>e.statusCode==='audio_excess_silence');
 assert.throws(()=>checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:6800}),'Привет'),e=>e.statusCode==='audio_excess_silence');
 assert.throws(()=>checkSpeechClip(wav(100),'Это большой текст, который должен быть полностью прочитан.'),e=>e.statusCode==='audio_too_short');
 assert.equal(checkSpeechClip(wav(1000),'Привет'),1000);
});
test('gate passes realistic provider padding and sentence gaps; 4s boundary reports onset of the quiet run',()=>{
 // Shape measured on a real Azure 24 kHz clip: ~0.2s edges, sentence gaps 1.64s and 1.14s.
 assert.equal(checkSpeechClip(wav(9340,{gaps:[[0,180],[3000,4640],[6500,7640],[9120,9340]]}),'Это обычная фраза из трёх предложений.'),9340);
 assert.equal(checkSpeechClip(wav(1820,{gaps:[[0,300],[1380,1820]]}),'んです。'),1820);
 assert.equal(checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:5980}),'Привет'),10000);
 assert.throws(()=>checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:6000}),'Привет'),e=>{
  assert.equal(e.statusCode,'audio_excess_silence');
  assert.deepEqual(e.audioMetrics,{durationMs:10000,longestQuietMs:4000,longestQuietStartMs:2000,quietPercent:40});
  return true;
 });
});
test('provider rejection, malformed or silent fragment immediately stops the render without retry',async()=>{
 for(const response of [{ok:false,status:429},success(Buffer.alloc(10)),success(wav(1000,{amplitude:0}))]){
  let calls=0;
  await assert.rejects(renderAzure({utterances:[ru('a','Привет'),ja('b','日')]},env,async()=>{calls++;return response;},LIMITS,clock()));
  assert.equal(calls,1);
 }
});
test('bounded deadline and total duration stop before succeeding or issuing further calls',async()=>{
 const script={utterances:[ru('a','Привет'),ja('b','日')]};
 let calls=0;
 await assert.rejects(renderAzure(script,env,async()=>{calls++;return success(wav());},{...LIMITS,maxDurationMs:500},clock()),e=>e.statusCode==='audio_duration_limit');
 assert.equal(calls,1);
 const c=clock();calls=0;
 await assert.rejects(renderAzure(script,env,async()=>{calls++;c.advance(225001);return success(wav());},LIMITS,c),e=>e.statusCode==='render_deadline');
 assert.equal(calls,1);
});

test('failed clip identifies request ordinal and safe numeric silence measurements; stops before later calls',async()=>{
 const script={utterances:[ru('a','Привет'),ja('b','明日。'),ru('c','Пока.')]};
 let calls=0;
 await assert.rejects(renderAzure(script,env,async()=>{
  ++calls;return success(calls===1?wav():wav(10000,{quietFrom:2000,quietTo:6800}));
 },LIMITS,clock()),e=>{
  assert.equal(e.statusCode,'audio_excess_silence');
  assert.equal(e.fragmentIndex,2);
  assert.deepEqual(e.audioMetrics,{durationMs:10000,longestQuietMs:4800,longestQuietStartMs:2000,quietPercent:48});
  return true;
 });
 assert.equal(calls,2);
});
