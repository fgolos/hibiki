import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRenderApproval,verifyRenderApproval,longRenderPlan} from '../src/long-render-plan.mjs';
import {SPEECH_PROFILE} from '../src/azure-tts.mjs';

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

test('unsupported and over-limit plans fail before approval',()=>{
 assert.throws(()=>longRenderPlan({...script,utterances:[{id:'a',locale:'ru-RU',text:'日本語'}]}));
 assert.throws(()=>longRenderPlan({...script,utterances:Array.from({length:201},(_,i)=>({id:String(i),locale:'ru-RU',text:'Да.'}))}));
});
