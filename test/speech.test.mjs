import test from 'node:test';
import assert from 'node:assert/strict';
import {renderGrant,renderSpeech,pcmToWav} from '../src/speech.mjs';
import {readWav} from '../src/wav.mjs';
import {utteranceSSML} from '../src/azure-tts.mjs';
const id='a',revision=1;
const grant=renderGrant({VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile:'openai-marin'}])},id,1);
test('sample grant strict ID, revision, environment and fixed limits',()=>{
 assert.deepEqual(grant,{sample:true,maxUtterances:1,maxCharacters:400,profile:'openai-marin'});
 for(const env of [{VERCEL_ENV:'production'},{VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:'bad'},{VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision:2,profile:'openai-marin'}])}])assert.equal(renderGrant(env,id,1),null);
});
test('OpenAI speech adapter sends exactly one sample with approved voice, PCM and unchanged text',async()=>{
 const script={utterances:[{locale:'ru-RU',text:'Завтра я еду в Японию.'}]};let calls=0;
 const result=await renderSpeech(script,{OPENAI_API_KEY:'test-key'},async(url,req)=>{
 calls++;assert.equal(url,'https://api.openai.com/v1/audio/speech');const b=JSON.parse(req.body);
 assert.equal(b.input,script.utterances[0].text);assert.equal(b.voice,'marin');assert.equal(b.response_format,'pcm');assert.equal(b.model,'gpt-4o-mini-tts');
 return {ok:true,arrayBuffer:async()=>new Uint8Array(4800).buffer};
 },grant);
 assert.equal(calls,1);assert.equal(result.durationMs,100);assert.equal(readWav(result.bytes).rate,24000);
 await assert.rejects(renderSpeech(script,{},()=>{throw Error('unexpected')},grant),/not configured/);
 assert.throws(()=>pcmToWav(new Uint8Array(3)),/Invalid PCM/);
});
test('Azure alternate Russian voice is explicit and does not alter Japanese voices',()=>{
 assert.match(utteranceSSML({locale:'ru-RU',text:'Привет'},'ru-RU-DmitryNeural'),/ru-RU-DmitryNeural/);
 assert.match(utteranceSSML({locale:'ja-JP',text:'日本語'},'ru-RU-DmitryNeural'),/ja-JP-NanamiNeural/);
});
