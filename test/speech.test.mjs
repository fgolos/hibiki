import test from 'node:test';
import assert from 'node:assert/strict';
import {renderGrant,renderSpeech,requireRenderGrant,validateRenderPlan} from '../src/speech.mjs';
import {LIMITS,SPEECH_PROFILE,MASHA_PROFILE} from '../src/azure-tts.mjs';

const id='test-episode',revision=2;
const approved={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:String(revision),HIBIKI_RENDER_PROFILE:SPEECH_PROFILE};
test('new profile requires freshly authorized exact episode/revision on Preview only',()=>{
 assert.deepEqual(renderGrant(approved,id,revision),{...LIMITS,profile:SPEECH_PROFILE});
 assert.deepEqual(renderGrant({...approved,HIBIKI_RENDER_PROFILE:MASHA_PROFILE},id,revision),{...LIMITS,profile:MASHA_PROFILE});
 for(const env of [{...approved,VERCEL_ENV:'production'},{...approved,HIBIKI_RENDER_PROFILE:undefined},{...approved,HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging-single'},{...approved,HIBIKI_RENDER_PROFILE:'azure-svetlana'},{...approved,HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging'}])assert.equal(renderGrant(env,id,revision),null);
 assert.equal(renderGrant(approved,'other',revision),null);
 assert.equal(renderGrant(approved,id,1),null);
 assert.equal(renderGrant({VERCEL_ENV:'preview',HIBIKI_VOICE_SAMPLE_GRANTS:JSON.stringify([{id,revision,profile:'azure-masha-mai-encouraging'}])},id,revision),null);
});
test('required grant must match the requested render profile',()=>{
 assert.equal(requireRenderGrant(approved,id,revision,SPEECH_PROFILE).profile,SPEECH_PROFILE);
 assert.throws(()=>requireRenderGrant({...approved,HIBIKI_RENDER_PROFILE:MASHA_PROFILE},id,revision,SPEECH_PROFILE),/exact Preview render grant unavailable/);
 assert.throws(()=>requireRenderGrant(approved,id,revision,MASHA_PROFILE),/exact Preview render grant unavailable/);
});
test('renderer requires explicit new grant and rejects unsupported scripts without provider calls',async()=>{
 const script={utterances:[{id:'1',locale:'ru-RU',text:'Привет'}]};
 await assert.rejects(renderSpeech(script,{},()=>{throw Error('unexpected network')}),/Rendering disabled/);
 const grant=renderGrant(approved,id,revision);
 assert.equal(validateRenderPlan(script,grant).length,1);
 await assert.rejects(renderSpeech({utterances:[{id:'1',locale:'ru-RU',text:'Привет 日本語'}]},{},()=>{throw Error('unexpected network')},grant),/must not contain Japanese/);
});
