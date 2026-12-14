import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRenderApproval,verifyRenderApproval,longRenderPlan} from '../src/long-render-plan.mjs';
import {SPEECH_PROFILE} from '../src/azure-tts.mjs';
import {SDK_TRANSPORT} from '../src/azure-sdk-tts.mjs';

const env={VERCEL_ENV:'preview',HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const script={version:1,title:'Lesson',categories:[],utterances:[
  {id:'a',locale:'ru-RU',text:'Скажи.',pauseAfterMs:4000,responseCueBeforePause:true},
  {id:'b',locale:'ja-JP',text:'日本語。',reading:'にほんご。'}
]};

test('approval binds the exact revision, script, profile and calculated limits',()=>{
 const p=createRenderApproval(env,id,2,script);
 assert.equal(p.requests,2);assert.equal(p.profile,SPEECH_PROFILE);
 assert.equal(p.spokenUtf16Units,'Скажи.'.length+'にほんご。'.length);
 assert.ok(p.ssmlUtf16Units>p.spokenUtf16Units);
 assert.equal(p.pauseMs,4000);assert.equal(p.cues,1);
 assert.equal(verifyRenderApproval(env,p.planFingerprint,id,2,script).requests,2);
 for(const [e,t,i,r,s] of [
  [env,p.planFingerprint,id,3,script],
  [env,p.planFingerprint,id,2,{...script,title:'Different'}],
  [env,p.planFingerprint+'x',id,2,script],
  [{...env,VERCEL_ENV:'production'},p.planFingerprint,id,2,script]
 ])assert.throws(()=>verifyRenderApproval(e,t,i,r,s),/Rendering disabled/);
});
test('unannotated fingerprints stay stable and annotations bind both render transports',()=>{
 assert.equal(createRenderApproval(env,id,2,script).planFingerprint,'ifz-LB8H0y_8QBcOQscrXtfPYKWojDvkImL9opZRleQ');
 assert.equal(createRenderApproval(env,id,2,script,SDK_TRANSPORT).planFingerprint,'KvH7AC_fAVljQtoWs86e0IeJfKQ3HtABTPOMhVY3wpA');
 const annotated={...script,utterances:[
  {id:'a',locale:'ru-RU',text:'Это замок.',ttsAnnotations:[{start:4,end:9,surface:'замок',ipa:'ˈzamək'}]},
  {id:'b',locale:'ja-JP',text:'人気。',ttsAnnotations:[{start:0,end:2,surface:'人気',ttsAlias:'ひとけ'}]}
 ]};
 for(const transport of ['rest',SDK_TRANSPORT]){
  const approval=createRenderApproval(env,id,2,annotated,transport);
  const changed=structuredClone(annotated);
  changed.utterances[1].ttsAnnotations[0].ttsAlias='にんき';
  assert.throws(()=>verifyRenderApproval(env,approval.planFingerprint,id,2,changed,transport),/plan changed/);
  assert.notEqual(createRenderApproval(env,id,2,changed,transport).planFingerprint,approval.planFingerprint);
 }
});
test('pronunciation values count conservatively toward plan character limits',()=>{
 const annotated={version:1,title:'Length',categories:[],utterances:[
  {id:'a',locale:'ja-JP',text:'日',ttsAnnotations:[{start:0,end:1,surface:'日',ttsAlias:'にちようび'}]}
 ]};
 for(const transport of ['rest',SDK_TRANSPORT])
  assert.equal(longRenderPlan(annotated,transport).spokenUtf16Units,'にちようび'.length);
});

test('unsupported and over-limit plans fail before approval',()=>{
 assert.throws(()=>longRenderPlan({...script,utterances:[{id:'a',locale:'ru-RU',text:'日本語'}]}));
 assert.throws(()=>longRenderPlan({...script,utterances:Array.from({length:201},(_,i)=>({id:String(i),locale:'ru-RU',text:'Да.'}))}));
});

test('explicit SDK approval plans all 22 utterances as one bounded bookmarked request',()=>{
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
 const approval=createRenderApproval(env,id,2,many,SDK_TRANSPORT);
 assert.equal(verifyRenderApproval(env,approval.planFingerprint,id,2,many,SDK_TRANSPORT).transport,SDK_TRANSPORT);
 assert.throws(()=>verifyRenderApproval(env,approval.planFingerprint,id,2,many),/Rendering disabled/);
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
