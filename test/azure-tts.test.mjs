import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utteranceSSML,renderAzure,lessonSSML,renderAzureLesson} from '../src/azure-tts.mjs';
import {pcmToWav} from '../src/speech.mjs';
test('native Japanese voice, reading override, rate, escaped XML',()=>{
 const s=utteranceSSML({locale:'ja-JP',text:'明日',reading:'あした & <',voice:'speaker-b',rate:0.9});
 assert.match(s,/ja-JP-KeitaNeural/);assert.match(s,/rate="-10%"/);assert.match(s,/あした &amp; &lt;/);assert.ok(!s.includes('明日'));
});
test('Azure client fails closed without approved credentials',async()=>{
 await assert.rejects(renderAzure({utterances:[]},{},()=>{throw Error('unexpected network')}),/not configured/);
});

test('MAI voices use fixed friendly style and preserve supplied text; Dariya and Japanese remain standard',()=>{
 for(const voice of ['ru-RU-Masha:MAI-Voice-2.1','ru-RU-Lev:MAI-Voice-2.1']){
  const ssml=utteranceSSML({locale:'ru-RU',text:'Еду & <'},voice);
  assert.ok(ssml.includes('name="'+voice+'"'));assert.match(ssml,/mstts:express-as style="friendlycheerful"/);assert.match(ssml,/Еду &amp; &lt;/);
  assert.doesNotMatch(utteranceSSML({locale:'ja-JP',text:'日本語'},voice),/express-as/);
 }
 assert.match(utteranceSSML({locale:'ru-RU',text:'Привет'},'ru-RU-DariyaNeural'),/ru-RU-DariyaNeural/);
 assert.throws(()=>utteranceSSML({locale:'ru-RU',text:'Привет'},'unapproved'),/Unsupported/);
});

test('neutral MAI omits expressive styling without changing the text',()=>{
 for(const voice of ['ru-RU-Masha:MAI-Voice-2.1','ru-RU-Lev:MAI-Voice-2.1']){
  const ssml=utteranceSSML({locale:'ru-RU',text:'Еду & <'},voice,null);
  assert.ok(ssml.includes('name="'+voice+'"'));assert.doesNotMatch(ssml,/express-as|prosody/);assert.match(ssml,/Еду &amp; &lt;/);
 }
 assert.throws(()=>utteranceSSML({locale:'ru-RU',text:'Привет'},'ru-RU-Masha:MAI-Voice-2.1','unsupported'),/Unsupported/);
});

test('MAI audition styles use approved fixed values and preserve text',()=>{
 for(const [voice,style] of [['ru-RU-Masha:MAI-Voice-2.1','encouraging'],['ru-RU-Lev:MAI-Voice-2.1','caringempathy']]){
  const ssml=utteranceSSML({locale:'ru-RU',text:'Еду & <'},voice,style);
  assert.ok(ssml.includes('name="'+voice+'"'));assert.ok(ssml.includes('style="'+style+'"'));assert.match(ssml,/Еду &amp; &lt;/);
 }
});

test('one-request lesson preserves text, voices and puts pauses before the next Japanese voice',()=>{
 const script={utterances:[
  {locale:'ru-RU',text:'Question & <',pauseAfterMs:7000},
  {locale:'ja-JP',text:'明日',reading:'あした',rate:0.88},
  {locale:'ja-JP',text:'質問',voice:'speaker-b',rate:0.88}
 ]};
 const ssml=lessonSSML(script);
 assert.match(ssml,/<mstts:express-as style="encouraging">Question &amp; &lt;<\/mstts:express-as><\/voice><voice name="ja-JP-NanamiNeural"><break time="7000ms"\/><prosody rate="-12%">あした<\/prosody>/);
 assert.match(ssml,/<voice name="ja-JP-KeitaNeural"><prosody rate="-12%">質問<\/prosody>/);
 assert.doesNotMatch(ssml,/明日/);
 assert.throws(()=>lessonSSML({utterances:[{locale:'ru-RU',text:'a',pauseAfterMs:7000},{locale:'ru-RU',text:'b'}]}),/following Japanese/);
 assert.throws(()=>lessonSSML({utterances:[{locale:'ru-RU',text:'a',pauseAfterMs:20001},{locale:'ja-JP',text:'b'}]}),/Azure limit/);
 assert.throws(()=>lessonSSML({utterances:[{locale:'ru-RU',text:'a',pauseAfterMs:1}]}),/following Japanese/);
});

test('one-request lesson makes one bounded Azure call and rejects invalid output',async()=>{
 const script={utterances:[{locale:'ru-RU',text:'Hello'},{locale:'ja-JP',text:'日本語'}]};
 const env={AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'unit-test-key'};let calls=0;
 const request=async(url,options)=>{calls++;assert.equal(options.method,'POST');assert.equal(options.body,lessonSSML(script));return {ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800,1))};};
 assert.equal((await renderAzureLesson(script,env,request)).durationMs,100);assert.equal(calls,1);
 await assert.rejects(renderAzureLesson(script,env,async()=>({ok:false,status:429})),e=>e.statusCode===429);
 await assert.rejects(renderAzureLesson(script,env,async()=>({ok:true,arrayBuffer:async()=>Buffer.alloc(10)})),e=>e.statusCode==='lesson_audio_invalid');
 await assert.rejects(renderAzureLesson(script,env,async()=>({ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800))})),e=>e.statusCode==='lesson_audio_silent');
 await assert.rejects(renderAzureLesson(script,env,async()=>({ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(48000*590,1))})),e=>e.statusCode==='lesson_audio_may_be_truncated');
 assert.equal((await renderAzureLesson(script,env,async()=>({ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(48000*590-48,1))}))).durationMs,589999);
});

test('one-request lesson enforces voice, utterance and character limits before calling Azure',async()=>{
 const voices=n=>({utterances:Array.from({length:n},(_,i)=>({locale:i%2?'ja-JP':'ru-RU',text:'a'}))});
 assert.equal((lessonSSML(voices(50)).match(/<voice\b/g)||[]).length,50);
 assert.throws(()=>lessonSSML(voices(51)),/voice limit/);
 const env={AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'unit-test-key'};let calls=0;
 const request=async()=>{calls++;return {ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800,1))};};
 const repeated=n=>({utterances:Array.from({length:n},()=>({locale:'ru-RU',text:'a'}))});
 await renderAzureLesson(repeated(65),env,request);
 await assert.rejects(renderAzureLesson(repeated(66),env,request),/Trial limit/);
 const text=n=>({utterances:[{locale:'ru-RU',text:'a'.repeat(1500)},{locale:'ru-RU',text:'a'.repeat(n)}]});
 await renderAzureLesson(text(1500),env,request);
 await assert.rejects(renderAzureLesson(text(1501),env,request),/Trial limit/);
 assert.equal(calls,2);
});
