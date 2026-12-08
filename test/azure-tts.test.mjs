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
