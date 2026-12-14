import {test} from 'node:test';
import assert from 'node:assert/strict';
import {episodeDurationLimit,longRenderPlan} from '../src/long-render-plan.mjs';
import {SPEECH_PROFILE} from '../src/azure-tts.mjs';
import {SDK_TRANSPORT} from '../src/azure-sdk-tts.mjs';
import {hash} from '../src/mcp-auth.mjs';

const env={VERCEL_ENV:'preview',HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const script={version:1,title:'Lesson',categories:[],utterances:[
  {id:'a',locale:'ru-RU',text:'Скажи.',pauseAfterMs:4000,responseCueBeforePause:true},
  {id:'b',locale:'ja-JP',text:'日本語。',reading:'にほんご。'}
]};
const fingerprint=(s,transport='rest')=>hash(JSON.stringify({id,revision:2,script:s,plan:longRenderPlan(s,transport,env)}));

test('render plan reports profile and calculated limits',()=>{
 const p=longRenderPlan(script,'rest',env);
 assert.equal(p.requests,2);assert.equal(p.profile,SPEECH_PROFILE);
 assert.equal(p.spokenUtf16Units,'Скажи.'.length+'にほんご。'.length);
 assert.ok(p.ssmlUtf16Units>p.spokenUtf16Units);
 assert.equal(p.pauseMs,4000);assert.equal(p.cues,1);
});
test('unannotated fingerprints stay stable and annotations bind both render transports',()=>{
 assert.equal(fingerprint(script),'ifz-LB8H0y_8QBcOQscrXtfPYKWojDvkImL9opZRleQ');
 assert.equal(fingerprint(script,SDK_TRANSPORT),'KvH7AC_fAVljQtoWs86e0IeJfKQ3HtABTPOMhVY3wpA');
 const annotated={...script,utterances:[
  {id:'a',locale:'ru-RU',text:'Это замок.',ttsAnnotations:[{start:4,end:9,surface:'замок',ipa:'ˈzamək'}]},
  {id:'b',locale:'ja-JP',text:'人気。',ttsAnnotations:[{start:0,end:2,surface:'人気',ttsAlias:'ひとけ'}]}
 ]};
 for(const transport of ['rest',SDK_TRANSPORT]){
  const original=fingerprint(annotated,transport);
  const changed=structuredClone(annotated);
  changed.utterances[1].ttsAnnotations[0].ttsAlias='にんき';
  assert.notEqual(fingerprint(changed,transport),original);
 }
});
test('pronunciation values count conservatively toward plan character limits',()=>{
 const annotated={version:1,title:'Length',categories:[],utterances:[
  {id:'a',locale:'ja-JP',text:'日',ttsAnnotations:[{start:0,end:1,surface:'日',ttsAlias:'にちようび'}]}
 ]};
 for(const transport of ['rest',SDK_TRANSPORT])
  assert.equal(longRenderPlan(annotated,transport).spokenUtf16Units,'にちようび'.length);
});

test('unsupported and over-limit plans fail before rendering',()=>{
 assert.throws(()=>longRenderPlan({...script,utterances:[{id:'a',locale:'ru-RU',text:'日本語'}]}));
 assert.throws(()=>longRenderPlan({...script,utterances:Array.from({length:201},(_,i)=>({id:String(i),locale:'ru-RU',text:'Да.'}))}));
});

test('SDK plans all 22 utterances as one bounded bookmarked request',()=>{
 const many={...script,utterances:Array.from({length:22},(_,i)=>({
  id:`u${i}`,locale:i%2?'ja-JP':'ru-RU',text:i%2?'日本語。':'Ответ.'
 }))};
 const plan=longRenderPlan(many,SDK_TRANSPORT);
 assert.equal(plan.transport,SDK_TRANSPORT);
 assert.equal(plan.profile,SPEECH_PROFILE);
 assert.equal(plan.requests,1);assert.equal(plan.batches,1);
 assert.equal(plan.requestPlan[0].voiceElements,22);
 assert.equal(plan.requestPlan[0].expectedBookmarks.length,44);
 assert.ok(plan.requestPlan[0].ssmlBytes<=plan.maxSsmlBytesPerRequest);
 assert.ok(plan.estimatedFinalAudioMs<=plan.maxDurationMs);
 assert.equal(plan.requestsPerWorkflowStep,1);
 assert.equal(longRenderPlan(many).transport,'rest');
});

test('episode duration configuration is bounded, validated and applied to both transports',()=>{
 assert.equal(episodeDurationLimit({}),2700000);
 const limited={HIBIKI_MAX_EPISODE_DURATION_MS:'4000'};
 assert.equal(episodeDurationLimit(limited),4000);
 for(const transport of ['rest',SDK_TRANSPORT])
  assert.throws(()=>longRenderPlan(script,transport,limited),/duration limit/);
 for(const value of ['', '0', '-1', '1.5', '2700001', 'Infinity', ' 1000', '9007199254740992'])
  assert.throws(()=>episodeDurationLimit({HIBIKI_MAX_EPISODE_DURATION_MS:value}),/Invalid HIBIKI_MAX_EPISODE_DURATION_MS/);
});

test('SDK plan rejects estimated total output beyond the episode duration cap',()=>{
 const large={...script,utterances:Array.from({length:50},(_,i)=>({
  id:`u${i}`,locale:'ru-RU',text:'а'.repeat(600)
 }))};
 assert.throws(()=>longRenderPlan(large,SDK_TRANSPORT),/estimated duration limit/);
});

test('SDK plan fingerprints exact cue, pause and cross-utterance answer assembly',()=>{
 const linked={...script,utterances:[
  {id:'cue',locale:'ru-RU',text:'Ответь.',pauseAfterMs:1250,responseCueBeforePause:true,expectedAnswerId:'answer'},
  {id:'answer',locale:'ja-JP',text:'回答。',speaker:'a'}
 ]};
 const plan=longRenderPlan(linked,SDK_TRANSPORT);
 assert.deepEqual(plan.assemblyPlan,[
  {utteranceId:'cue',requestIndex:1,startBookmark:'b_0_s',endBookmark:'b_0_e',cueFrames:1344,pauseFrames:30000,expectedAnswerId:'answer'},
  {utteranceId:'answer',requestIndex:1,startBookmark:'b_1_s',endBookmark:'b_1_e',cueFrames:0,pauseFrames:0}
 ]);
});
