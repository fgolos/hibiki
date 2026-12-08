import {test} from 'node:test';
import assert from 'node:assert/strict';
import {utteranceSSML,renderAzure} from '../src/azure-tts.mjs';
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
