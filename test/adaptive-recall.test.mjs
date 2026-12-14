import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAdaptivePauseMs,
  adaptiveRecallPlan,
  isAdaptiveRecallCue
} from '../src/adaptive-recall.mjs';
import { validateScript } from '../src/script.mjs';
import { longRenderPlan } from '../src/long-render-plan.mjs';
import { SDK_TRANSPORT } from '../src/azure-sdk-tts.mjs';
import { planFragments } from '../src/azure-tts.mjs';

function adaptiveScript(){
  return {
    version:1,
    title:'Recall',
    categories:[],
    learnerProficiency:'intermediate',
    utterances:[
      {id:'cue',locale:'ru-RU',text:'Скажи ответ.',adaptiveDifficulty:'standard',expectedAnswerId:'answer'},
      {id:'answer',locale:'ja-JP',text:'答えです。'}
    ]
  };
}

test('adaptive pause uses answer duration, proficiency, difficulty, and deterministic bounds',()=>{
  assert.equal(calculateAdaptivePauseMs(9600,'easy','advanced'),2000);
  assert.equal(calculateAdaptivePauseMs(64800,'standard','intermediate'),5500);
  assert.equal(calculateAdaptivePauseMs(64800,'hard','beginner'),8000);
  assert.equal(calculateAdaptivePauseMs(240000,'hard','beginner'),9000);
  assert.throws(()=>calculateAdaptivePauseMs(0,'standard','intermediate'),/answer frame span/);
});

test('adaptive recall requires a forward-linked answer and proficiency',()=>{
  const script=adaptiveScript();
  assert.deepEqual(validateScript(script),[]);
  assert.equal(isAdaptiveRecallCue(script.utterances[0]),true);
  assert.equal(adaptiveRecallPlan(script).cues.length,1);
  assert.deepEqual(longRenderPlan(script,SDK_TRANSPORT).assemblyPlan[0].adaptivePause,{
    difficulty:'standard',proficiency:'intermediate',minPauseMs:2000,maxPauseMs:10000
  });

  const missingProficiency=adaptiveScript();
  delete missingProficiency.learnerProficiency;
  assert.ok(validateScript(missingProficiency).some(error=>error.includes('learnerProficiency')));

  const backwardLink=adaptiveScript();
  backwardLink.utterances.reverse();
  assert.ok(validateScript(backwardLink).some(error=>error.includes('answer must follow its cue')));
});

test('explicit authored pause, including zero, takes precedence over adaptive timing',()=>{
  const script=adaptiveScript();
  script.utterances[0].pauseAfterMs=0;
  assert.deepEqual(validateScript(script),[]);
  assert.equal(isAdaptiveRecallCue(script.utterances[0]),false);
  const plan=longRenderPlan(script,SDK_TRANSPORT);
  assert.equal(plan.adaptivePauseBudgetMs,undefined);
  assert.equal(plan.assemblyPlan[0].pauseFrames,0);
  assert.equal(plan.assemblyPlan[0].adaptivePause,undefined);
});

test('adaptive timing is rejected for REST transport',()=>{
  assert.throws(()=>longRenderPlan(adaptiveScript(),'rest'),/requires Speech SDK bookmark timelines/);
  assert.throws(()=>planFragments(adaptiveScript()),/requires Speech SDK bookmark timelines/);
});
