import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utteranceSSML,renderAzure,renderAzureFragment,renderAzureFragments,planFragments,checkSpeechClip,LIMITS,MASHA_PROFILE} from '../src/azure-tts.mjs';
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

test('three fixed voices, standard Svetlana, Japanese reading/rate and escaped XML',()=>{
 const m=utteranceSSML(ru('a','Еду & <'));
 assert.match(m,/ru-RU-SvetlanaNeural/);
 assert.doesNotMatch(m,/express-as|MAI-Voice/);assert.match(m,/Еду &amp; &lt;/);assert.doesNotMatch(m,/prosody/);
 const n=utteranceSSML(ja('b','明日',{reading:'あした',rate:0.88}));
 assert.match(n,/ja-JP-NanamiNeural/);assert.match(n,/rate="-12%"/);assert.match(n,/あした/);assert.doesNotMatch(n,/明日|express-as/);
 assert.match(utteranceSSML(ja('c','質問',{voice:'speaker-b'})),/ja-JP-KeitaNeural/);
});
test('display furigana does not alter speech fragments or SSML',()=>{
 const plain={utterances:[ja('a','日本語を学びます。',{reading:'にほんごをまなびます。'})]};
 const annotated={utterances:[ja('a','日本語を学びます。',{reading:'にほんごをまなびます。',readingAnnotations:[
  {start:0,end:3,surface:'日本語',kana:'にほんご'}
 ]})]};
 assert.deepEqual(planFragments(annotated),planFragments(plain));
 assert.equal(utteranceSSML(annotated.utterances[0]),utteranceSSML(plain.utterances[0]));
 assert.match(utteranceSSML(annotated.utterances[0]),/にほんごをまなびます。/);
});
test('Masha profile uses one encouraging Russian voice while keeping Japanese SSML unchanged',()=>{
 const m=utteranceSSML(ru('a','Привет & <мир>'),MASHA_PROFILE);
 assert.match(m,/ru-RU-Masha:MAI-Voice-2\.1/);
 assert.match(m,/<mstts:express-as style="encouraging">Привет &amp; &lt;мир&gt;<\/mstts:express-as>/);
 assert.doesNotMatch(m,/Svetlana|ja-JP|Keita/);
 const n=utteranceSSML(ja('b','明日',{rate:.88}),MASHA_PROFILE);
 assert.match(n,/ja-JP-NanamiNeural/);
 assert.match(n,/rate="-12%"/);
 assert.doesNotMatch(n,/Masha|MAI|express-as/);
 const fragments=planFragments({utterances:[ru('r','Привет.'),ja('j','明日。',{rate:.88})]},LIMITS,MASHA_PROFILE);
 assert.deepEqual(fragments.map(f=>[f.locale,f.voice]),[['ru-RU','ru-RU-Masha:MAI-Voice-2.1'],['ja-JP','ja-JP-NanamiNeural']]);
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
test('REST groups annotated utterances without losing offsets or escaping canonical surfaces',()=>{
 const utterances=[
  ja('a','前。'),
  ja('b','人気 & は。',{ttsAnnotations:[
   {start:0,end:2,surface:'人気',ttsAlias:'ひとけ'},
   {start:3,end:6,surface:'& は',ttsAlias:'わ'}
  ]}),
  ja('c','後。',{ttsAnnotations:[{start:0,end:1,surface:'後',ipa:'ato'}]})
 ];
 const [fragment]=planFragments({utterances});
 assert.deepEqual(fragment.utteranceIds,['a','b','c']);
 assert.equal(fragment.text,'前。 人気 & は。 後。');
 const ssml=utteranceSSML(ru('r','Это замок.',{ttsAnnotations:[
  {start:4,end:9,surface:'замок',ipa:'ˈzamək'}
 ]}));
 assert.match(ssml,/<phoneme alphabet="ipa" ph="ˈzamək">замок<\/phoneme>/);
 const grouped=utteranceSSML({...ja('x',fragment.text),ttsAnnotations:fragment.ttsAnnotations});
 assert.match(grouped,/<sub alias="ひとけ">人気<\/sub> <sub alias="わ">&amp; は<\/sub>/);
 assert.match(grouped,/<phoneme alphabet="ipa" ph="ato">後<\/phoneme>/);
 assert.equal(utterances[1].ttsAnnotations[0].start,0);
 assert.throws(()=>planFragments({utterances:[ja('x','人気',{ttsAnnotations:[{start:0,end:1,surface:'人気',ttsAlias:'にんき'}]})]}),/Invalid pronunciation annotations/);
});
test('REST fragment grouping accounts for expanded annotation values',()=>{
 const annotated=ja('a','日'.repeat(300),{ttsAnnotations:[
  {start:0,end:1,surface:'日',ttsAlias:'に'.repeat(200)}
 ]});
 const fragments=planFragments({utterances:[annotated,ja('b','日'.repeat(200))]});
 assert.equal(fragments.length,2);
});
test('REST quality checks use the spoken alias instead of a longer canonical surface',async()=>{
 const fragment=planFragments({utterances:[ja('a','日'.repeat(80),{ttsAnnotations:[
  {start:0,end:80,surface:'日'.repeat(80),ttsAlias:'に'}
 ]})]})[0];
 const result=await renderAzureFragment(fragment,env,async()=>success(wav(400)));
 assert.equal(result.durationMs,400);
});
test('REST quality checks account for longer IPA pronunciation',async()=>{
 const fragment=planFragments({utterances:[ja('a','日',{ttsAnnotations:[
  {start:0,end:1,surface:'日',ipa:'a'.repeat(20)}
 ]})]})[0];
 await assert.rejects(renderAzureFragment(fragment,env,async()=>success(wav(100))),e=>e.statusCode==='audio_too_short');
});
test('zero-pause response cue stays at its utterance boundary in REST rendering',async()=>{
 const fragments=planFragments({utterances:[
  ru('cue','Вопрос.',{pauseAfterMs:0,responseCueBeforePause:true}),ru('answer','Ответ.')
 ]});
 assert.equal(fragments.length,2);
 let calls=0;
 const result=await renderAzureFragments(fragments,env,async()=>{calls++;return success(wav());},LIMITS,clock());
 assert.equal(calls,2);
 assert.equal(result.durationMs,2056);
 const data=readWav(result.bytes).data;
 assert.ok(data.subarray(24000*2,(24000+1344)*2).some(value=>value!==0));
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
 const cueLimits={...LIMITS,maxDurationMs:57};
 await assert.rejects(renderAzure({utterances:[ru('cue','Ответ.',{pauseAfterMs:1,responseCueBeforePause:true})]},env,()=>{throw Error('unexpected network');},cueLimits,clock()),/duration limit/);
});
test('Azure client fails closed when unconfigured',async()=>{
 await assert.rejects(renderAzure({utterances:[]},{},()=>{throw Error('unexpected network')}),/not configured/);
});
test('single-fragment synthesis validates the clip and never retries a provider failure',async()=>{
 const fragment=planFragments({utterances:[ru('a','Привет.')]})[0];
 let calls=0;
 const result=await renderAzureFragment(fragment,env,async(_url,options)=>{
  calls++;assert.match(options.body,/ru-RU-SvetlanaNeural/);
  return success(wav(10000,{quietFrom:2000,quietTo:6000}));
 });
 assert.equal(calls,1);assert.equal(result.durationMs,10000);
 assert.equal(result.warnings[0].longestQuietMs,4000);
 calls=0;
 await assert.rejects(renderAzureFragment(fragment,env,async()=>{calls++;return {ok:false,status:429};}),e=>e.statusCode===429);
 assert.equal(calls,1);
});
test('batch rendering can maintain pacing across a batch boundary',async()=>{
 const c=clock(),starts=[];
 const fragments=planFragments({utterances:[ru('a','Да.'),ja('b','日。')]});
 for(const fragment of fragments)
  await renderAzureFragments([fragment],env,async()=>{starts.push(c.now());return success(wav());},LIMITS,{...c,waitAfterLast:true});
 assert.deepEqual(starts,[0,3500]);
 assert.equal(c.now(),7000);
});
test('aborted REST rendering never submits the next fragment after a late response',async()=>{
 const fragments=planFragments({utterances:[ru('a','Да.'),ja('b','日。')]});
 const controller=new AbortController();
 let calls=0,release;
 const pending=renderAzureFragments(fragments,env,async()=>{
  calls++;
  return new Promise(resolve=>{release=()=>resolve(success(wav()));});
 },LIMITS,{...clock(),signal:controller.signal});
 controller.abort();
 release();
 await assert.rejects(pending,error=>error.statusCode==='render_deadline');
 assert.equal(calls,1);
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
test('Masha render sends separate language-specific requests and never retries',async()=>{
 const bodies=[];
 const script={utterances:[ru('r','Привет.',{pauseAfterMs:3000}),ja('j','明日。',{rate:.88})]};
 const grant={...LIMITS,profile:MASHA_PROFILE};
 const result=await renderAzure(script,env,async(_url,options)=>{bodies.push(options.body);return success(wav());},grant,clock());
 assert.equal(bodies.length,2);
 assert.match(bodies[0],/ru-RU-Masha:MAI-Voice-2\.1/);
 assert.match(bodies[0],/express-as style="encouraging"/);
 assert.doesNotMatch(bodies[0],/ja-JP|Nanami/);
 assert.match(bodies[1],/ja-JP-NanamiNeural/);
 assert.doesNotMatch(bodies[1],/Masha|MAI|express-as/);
 assert.equal(result.durationMs,5000);
});
test('render assembles response cue before the pause without sending it to Azure',async()=>{
 const bodies=[];
 const result=await renderAzure({utterances:[ru('r','Ответь.',{pauseAfterMs:4000,responseCueBeforePause:true})]},env,async(_url,options)=>{bodies.push(options.body);return success(wav());},LIMITS,clock());
 assert.equal(bodies.length,1);assert.doesNotMatch(bodies[0],/cue|932|responseCue/);
 assert.equal(result.durationMs,5056);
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
 assert.throws(()=>checkSpeechClip(spike,'Привет'),e=>e.statusCode==='audio_too_short');
 assert.equal(checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:6800}),'Привет'),10000);
 assert.throws(()=>checkSpeechClip(wav(100),'Это большой текст, который должен быть полностью прочитан.'),e=>e.statusCode==='audio_too_short');
 assert.equal(checkSpeechClip(wav(1000),'Привет'),1000);
});
test('gate passes realistic provider padding and sentence gaps; 4s boundary reports onset of the quiet run',()=>{
 // Shape measured on a real Azure 24 kHz clip: ~0.2s edges, sentence gaps 1.64s and 1.14s.
 assert.equal(checkSpeechClip(wav(9340,{gaps:[[0,180],[3000,4640],[6500,7640],[9120,9340]]}),'Это обычная фраза из трёх предложений.'),9340);
 assert.equal(checkSpeechClip(wav(1820,{gaps:[[0,300],[1380,1820]]}),'んです。'),1820);
 assert.equal(checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:5980}),'Привет'),10000);
 const warnings=[];
 assert.equal(checkSpeechClip(wav(10000,{quietFrom:2000,quietTo:6000}),'Привет',m=>warnings.push(m)),10000);
 assert.deepEqual(warnings,[{durationMs:10000,longestQuietMs:4000,longestQuietStartMs:2000,quietPercent:40}]);
 const drill=[];
 assert.equal(checkSpeechClip(wav(5300,{gaps:[[0,1000],[1600,2700],[3200,4300],[4800,5200]]}),'行きます。行く。行くんです。',m=>drill.push(m)),5300);
 assert.equal(drill.length,1);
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

test('explicit local grant can render past the default processing deadline',async()=>{
 const c=clock(),starts=[];
 const script={utterances:Array.from({length:66},(_,i)=>i%2?ja(String(i),'日。'):ru(String(i),'Да.'))};
 const grant={...LIMITS,maxUtterances:66,maxFragments:66,maxProcessingMs:null};
 await renderAzure(script,env,async()=>{starts.push(c.now());return success(wav());},grant,c);
 assert.equal(starts.length,66);
 assert.ok(starts.at(-1)>225000);
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=3500);
});

test('suspicious silence warns and render continues without retry',async()=>{
 const script={utterances:[ru('a','Привет'),ja('b','明日。'),ru('c','Пока.')]};
 let calls=0;
 const r=await renderAzure(script,env,async()=>success(++calls===2?wav(10000,{quietFrom:2000,quietTo:6800}):wav()),LIMITS,clock());
 assert.equal(calls,3);
 assert.deepEqual(r.warnings,[{fragmentIndex:2,durationMs:10000,longestQuietMs:4800,longestQuietStartMs:2000,quietPercent:48}]);
});
