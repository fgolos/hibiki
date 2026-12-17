import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { combineWav, readWav } from '../src/wav.mjs';
import { applyAdaptivePauses, assembleBookmarkedWav, bindRequestAudioTimeline, combineAudioTimelines, ticksToFrames, validateBookmarkEvents, validateRequestAudioTimeline } from '../src/audio-timeline.mjs';
import { planSdkRequests, renderSdkRequests, SDK_LIMITS } from '../src/azure-sdk-tts.mjs';

const env={AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'offline-test-key'};
const limits={maxDurationMs:2700000};
const script=()=>({version:1,title:'Timeline',categories:[],utterances:[
  {id:'cue',locale:'ru-RU',text:'Скажи ответ.',pauseAfterMs:4,responseCueBeforePause:true,expectedAnswerId:'answer'},
  {id:'answer',locale:'ja-JP',text:'答えです。',reading:'こたえです。'}
]});

function providerWav(frames=10000){
  const data=Buffer.alloc(frames*2);
  for(let i=0;i<frames;i++)data.writeInt16LE(i%2?1200:-1200,i*2);
  const wav=Buffer.alloc(44+data.length);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(data.length,40);data.copy(wav,44);
  return wav;
}

function ticks(frame){return Math.round(frame*10000000/24000);}
function makeEvents(request,frames=[100,2500,4000,8000]){
  return request.expectedBookmarks.map((id,index)=>({type:'bookmarkReached',id,ticks:ticks(frames[index])}));
}
function fakeSdk({mode='complete',frames,missingLast=false,closeNever=false,source=script()}={}){
  const state={submissions:[],instances:[]};
  class Synthesizer{
    constructor(){this.internalData={sendSsmlMessage:async(_connection,ssml)=>state.submissions.push(ssml)};state.instances.push(this);}
    speakSsmlAsync(ssml,success,error){
      state.success=success;
      void this.internalData.sendSsmlMessage(null,ssml).then(()=>{
        this.synthesisStarted?.(this,{result:{reason:'started'}});
        const audio=providerWav();
        state.audio=audio;
        this.synthesizing?.(this,{result:{reason:'chunk',audioData:audio}});
        if(mode==='pending')return;
        if(mode==='service-cancel'){
          this.SynthesisCanceled?.(this,{result:{reason:'cancelled'}});
          return;
        }
        const events=makeEvents(request,frames);
        for(const event of missingLast?events.slice(0,-1):events)
          this.bookmarkReached?.(this,{text:event.id,audioOffset:event.ticks});
        this.synthesisCompleted?.(this,{result:{reason:'completed'}});
        success({reason:'complete',audioData:audio});
      }).catch(error);
    }
    close(callback){this.closeCount=(this.closeCount??0)+1;if(!closeNever)setImmediate(callback);}
  }
  const request=planSdkRequests(source)[0];
  return {state,request,sdk:{
    SpeechConfig:{fromSubscription:()=>({})},
    SpeechSynthesisOutputFormat:{Riff24Khz16BitMonoPcm:'riff'},
    ResultReason:{SynthesizingAudioCompleted:'complete'},
    SpeechSynthesizer:Synthesizer
  }};
}

test('SDK quality checks use the spoken alias instead of a longer canonical surface',async()=>{
  const source={version:1,title:'Short alias',categories:[],utterances:[
    {id:'ja',locale:'ja-JP',text:'日'.repeat(80),ttsAnnotations:[
      {start:0,end:80,surface:'日'.repeat(80),ttsAlias:'に'}
    ]}
  ]};
  const {request,sdk}=fakeSdk({source});
  const result=await renderSdkRequests([request],env,limits,{sdk});
  assert.ok(result.durationMs>0);
});
test('SDK quality checks account for longer IPA pronunciation',async()=>{
  const source={version:1,title:'Long IPA',categories:[],utterances:[
    {id:'ja',locale:'ja-JP',text:'日',ttsAnnotations:[
      {start:0,end:1,surface:'日',ipa:'a'.repeat(30)}
    ]}
  ]};
  const {request,sdk}=fakeSdk({source});
  await assert.rejects(renderSdkRequests([request],env,limits,{sdk}),e=>e.statusCode==='audio_too_short');
});

test('SDK request uses monolingual selected voices and unique start/end bookmarks',()=>{
  const request=planSdkRequests(script())[0];
  assert.equal(request.voiceElements,2);
  assert.equal(request.expectedBookmarks.length,4);
  assert.match(request.ssml,/ru-RU-SvetlanaNeural/);
  assert.match(request.ssml,/ja-JP-NanamiNeural/);
  assert.match(request.ssml,/<bookmark mark="b_0_s"\/>/);
  assert.match(request.ssml,/<bookmark mark="b_1_e"\/>/);
  assert.doesNotMatch(request.ssml,/<lang\b/);
});

test('SDK SSML matches experiment C voice nesting for escaped Russian and Japanese reading/rate with Keita',()=>{
  const request=planSdkRequests({version:1,title:'Parity',categories:[],utterances:[
    {id:'ru',locale:'ru-RU',text:'Еду & <'},
    {id:'ja',locale:'ja-JP',text:'明日',reading:'あした',rate:0.88,voice:'speaker-b'}
  ]})[0];
  assert.equal(request.ssml,'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">'+
    '<voice name="ru-RU-SvetlanaNeural"><bookmark mark="b_0_s"/>Еду &amp; &lt;<bookmark mark="b_0_e"/></voice>'+
    '<voice name="ja-JP-KeitaNeural"><bookmark mark="b_1_s"/><prosody rate="-12%">あした</prosody><bookmark mark="b_1_e"/></voice>'+
    '</speak>');
});
test('display furigana does not alter SDK SSML with a whole-utterance reading',()=>{
  const plain={version:1,title:'Reading',categories:[],utterances:[
    {id:'ja',locale:'ja-JP',text:'日本語。',reading:'にほんご。'}
  ]};
  const annotated=structuredClone(plain);
  annotated.utterances[0].readingAnnotations=[{start:0,end:3,surface:'日本語',kana:'にほんご'}];
  assert.equal(planSdkRequests(annotated)[0].ssml,planSdkRequests(plain)[0].ssml);
  assert.match(planSdkRequests(annotated)[0].ssml,/にほんご。/);
});
test('SDK wraps pronunciation annotations inside unchanged utterance bookmarks',()=>{
  const s={version:1,title:'Pronunciation',categories:[],learnerProficiency:'beginner',utterances:[
    {id:'cue',locale:'ru-RU',text:'Это замок.',adaptiveDifficulty:'standard',expectedAnswerId:'answer',
      ttsAnnotations:[{start:4,end:9,surface:'замок',ttsAlias:'за́мок'}]},
    {id:'answer',locale:'ja-JP',text:'人気とは。',ttsAnnotations:[
      {start:0,end:2,surface:'人気',ttsAlias:'ひとけ'},
      {start:3,end:4,surface:'は',ttsAlias:'わ'}
    ]}
  ]};
  const request=planSdkRequests(s)[0];
  assert.deepEqual(request.expectedBookmarks,['b_0_s','b_0_e','b_1_s','b_1_e']);
  assert.match(request.ssml,/Это <sub alias="за́мок">замок<\/sub>\./);
  assert.match(request.ssml,/<sub alias="ひとけ">人気<\/sub>と<sub alias="わ">は<\/sub>/);
  assert.equal(request.utterances[1].text,'人気とは。');
});

test('tick conversion rounds to the nearest 24 kHz frame',()=>{
  assert.equal(ticksToFrames(208),0);
  assert.equal(ticksToFrames(209),1);
  assert.throws(()=>ticksToFrames(-1),/Invalid bookmark offset/);
  assert.equal(ticksToFrames(600000*10000),14400000);
  assert.throws(()=>ticksToFrames(600000*10000+1),/Invalid bookmark offset/);
});

test('bookmark validation rejects missing, duplicate, reordered and out-of-range events',()=>{
  const utterances=[{id:'one',planIndex:0},{id:'two',planIndex:1}];
  const expected=[
    {type:'bookmarkReached',id:'b_0_s',ticks:ticks(0)},
    {type:'bookmarkReached',id:'b_0_e',ticks:ticks(100)},
    {type:'bookmarkReached',id:'b_1_s',ticks:ticks(200)},
    {type:'bookmarkReached',id:'b_1_e',ticks:ticks(300)}
  ];
  assert.equal(validateBookmarkEvents(utterances,expected,500).length,4);
  for(const events of [
    expected.slice(0,3),
    [expected[0],expected[1],expected[2],{...expected[3],id:'b_1_s'}],
    [expected[1],expected[0],expected[2],expected[3]],
    [expected[0],expected[1],expected[2],{...expected[3],ticks:-1}],
    [expected[0],{...expected[1],ticks:ticks(1400)},{...expected[2],ticks:ticks(199)},{...expected[3],ticks:ticks(1500)}],
    [expected[0],expected[1],expected[2],{...expected[3],ticks:NaN}],
    [expected[0],expected[1],expected[2],{...expected[3],ticks:ticks(2001)}]
  ])assert.throws(()=>validateBookmarkEvents(utterances,events,2000));
});

test('50 ms adjacent bookmark overlap preserves PCM, authored pause and validated timeline',()=>{
  const request=planSdkRequests(script())[0],raw=providerWav();
  const events=makeEvents(request,[100,4000,2800,8000]);
  const assembled=assembleBookmarkedWav(raw,request.utterances,events,0);
  const metadata={episodeId:'episode',jobId:'job',requestIndex:0,planFingerprint:'plan'};
  const timeline=bindRequestAudioTimeline(assembled.timeline,assembled.bytes,metadata);
  validateRequestAudioTimeline(timeline,assembled.bytes,request.utterances,metadata);
  assert.equal(timeline.segments[1].providerStartTicks,events[2].ticks);
  assert.equal(timeline.segments[1].providerStartFrame,4000);
  const insertedFrames=1344+96,output=readWav(assembled.bytes).data;
  assert.deepEqual(Buffer.concat([output.subarray(0,8000),output.subarray((4000+insertedFrames)*2)]),readWav(raw).data);
  assert.equal(timeline.segments[1].startFrame,4000+insertedFrames);
  assert.throws(()=>validateBookmarkEvents(request.utterances,makeEvents(request,[100,4000,2799,8000]),10000));
  assert.throws(()=>validateBookmarkEvents(request.utterances,makeEvents(request,[100,4000,2800,3900]),10000));
  const tampered=structuredClone(timeline);
  tampered.segments[1].providerStartTicks=events[2].ticks-1;
  assert.throws(()=>validateRequestAudioTimeline(tampered,assembled.bytes,request.utterances,metadata));
});

test('bookmarked assembly inserts cue and pause at estimated frames without changing provider samples',()=>{
  const s=script(),request=planSdkRequests(s)[0],raw=providerWav();
  const assembled=assembleBookmarkedWav(raw,request.utterances,makeEvents(request),0);
  const source=readWav(raw).data,output=readWav(assembled.bytes).data;
  const insertedFrames=1344+96;
  assert.equal(assembled.timeline.totalFrames,10000+insertedFrames);
  assert.deepEqual(Buffer.concat([output.subarray(0,2500*2),output.subarray((2500+insertedFrames)*2)]),source);
  assert.ok(output.subarray(2500*2,(2500+1344)*2).some(value=>value!==0));
  assert.ok(output.subarray((2500+1344)*2,(2500+insertedFrames)*2).every(value=>value===0));
  assert.equal(assembled.timeline.segments[0].cueEndFrame,2500+1344);
  assert.equal(assembled.timeline.segments[0].endFrame,2500+insertedFrames);
});

test('adaptive pause inserts silence after the cue and preserves provider PCM and answer offsets',()=>{
  const s=script();
  s.learnerProficiency='intermediate';
  s.utterances[0]={...s.utterances[0],pauseAfterMs:undefined,adaptiveDifficulty:'standard'};
  const request=planSdkRequests(s)[0];
  const base=assembleBookmarkedWav(providerWav(),request.utterances,makeEvents(request),request.index);
  const pauseFrames=2000*24;
  const result=applyAdaptivePauses(base.bytes,base.timeline,new Map([['cue',2000]]));
  const basePcm=readWav(base.bytes).data,updatedPcm=readWav(result.bytes).data;
  const insertAt=base.timeline.segments[0].endFrame*2;
  assert.deepEqual(updatedPcm.subarray(0,insertAt),basePcm.subarray(0,insertAt));
  assert.deepEqual(updatedPcm.subarray(insertAt,insertAt+pauseFrames*2),Buffer.alloc(pauseFrames*2));
  assert.deepEqual(updatedPcm.subarray(insertAt+pauseFrames*2),basePcm.subarray(insertAt));
  assert.equal(result.timeline.segments[0].endFrame,base.timeline.segments[0].endFrame+pauseFrames);
  assert.equal(result.timeline.segments[1].startFrame,base.timeline.segments[1].startFrame+pauseFrames);
  const combined=combineAudioTimelines([result.timeline],s,result.timeline.totalFrames,result.bytes);
  assert.equal(combined.answerSpans[0].frames,4000);
});

test('adaptive pause rejects authored timing and unknown utterances',()=>{
  const request=planSdkRequests(script())[0];
  const base=assembleBookmarkedWav(providerWav(),request.utterances,makeEvents(request),request.index);
  assert.throws(()=>applyAdaptivePauses(base.bytes,base.timeline,new Map([['cue',2000]])),/conflicts with authored timing/);
  const adaptive=script();
  adaptive.learnerProficiency='intermediate';
  adaptive.utterances[0]={...adaptive.utterances[0],pauseAfterMs:undefined,adaptiveDifficulty:'standard'};
  const adaptiveRequest=planSdkRequests(adaptive)[0];
  const adaptiveBase=assembleBookmarkedWav(providerWav(),adaptiveRequest.utterances,makeEvents(adaptiveRequest),adaptiveRequest.index);
  assert.throws(()=>applyAdaptivePauses(adaptiveBase.bytes,adaptiveBase.timeline,new Map([['missing',2000]])),/unknown utterance/);
});

test('final timeline links an already-synthesized answer span across requests',()=>{
  const s=script(),request=planSdkRequests(s)[0],assembled=assembleBookmarkedWav(providerWav(),request.utterances,makeEvents(request),0);
  const final=combineAudioTimelines([assembled.timeline],s,assembled.timeline.totalFrames,assembled.bytes);
  assert.deepEqual(final.answerSpans.map(({cueUtteranceId,answerUtteranceId,startFrame,endFrame,frames})=>({
    cueUtteranceId,answerUtteranceId,startFrame,endFrame,frames
  })),[{cueUtteranceId:'cue',answerUtteranceId:'answer',startFrame:4000+1440,endFrame:8000+1440,frames:4000}]);
  assert.equal(final.audioSha256.length,64);
});
test('answer span offsets include prior request PCM and authored insertions',()=>{
  const [cue,answer]=planSdkRequests(script())[0].utterances;
  const first=assembleBookmarkedWav(providerWav(),[cue],[
    {type:'bookmarkReached',id:'b_0_s',ticks:ticks(100)},
    {type:'bookmarkReached',id:'b_0_e',ticks:ticks(2500)}
  ],0);
  const second=assembleBookmarkedWav(providerWav(),[{...answer,planIndex:1}],[
    {type:'bookmarkReached',id:'b_1_s',ticks:ticks(400)},
    {type:'bookmarkReached',id:'b_1_e',ticks:ticks(8000)}
  ],1);
  const assembled=combineWav([{bytes:first.bytes},{bytes:second.bytes}]);
  const totalFrames=readWav(assembled.bytes).data.length/2;
  const final=combineAudioTimelines([first.timeline,second.timeline],script(),totalFrames,assembled.bytes);
  assert.equal(final.answerSpans[0].startFrame,first.timeline.totalFrames+400);
  assert.equal(final.answerSpans[0].endFrame,first.timeline.totalFrames+8000);
  assert.equal(final.answerSpans[0].frames,7600);
  assert.equal(final.segments[1].requestIndex,1);
});

test('SDK retains PCM and events before rejecting invalid bookmarks',async()=>{
  const {state,request,sdk}=fakeSdk({missingLast:true});
  const evidence=[];
  await assert.rejects(renderSdkRequests([request],env,limits,{
    sdk,waitAfterLast:false,onEvidence:async value=>evidence.push(value)
  }),error=>error.statusCode==='audio_bookmark_validation');
  assert.equal(evidence.length,1);
  assert.equal(evidence[0].complete,true);
  assert.equal(readWav(evidence[0].bytes).data.length,20000);
  assert.equal(evidence[0].events.filter(event=>event.type==='bookmarkReached').length,3);
  assert.equal(state.submissions.length,1);
  assert.equal(state.instances[0].closeCount,1);
});

test('SDK timeout closes the connection, retains partial events and never resubmits',async()=>{
  const {state,request,sdk}=fakeSdk({mode:'pending'}),evidence=[];
  await assert.rejects(renderSdkRequests([request],env,limits,{
    sdk,timeoutMs:10,waitAfterLast:false,onEvidence:async value=>evidence.push(value)
  }),error=>error.statusCode==='sdk_unknown'&&/timed out/.test(error.message));
  assert.equal(state.submissions.length,1);
  assert.equal(state.instances[0].closeCount,1);
  assert.equal(evidence.length,1);
  assert.equal(evidence[0].complete,false);
  assert.ok(evidence[0].bytes.length>0);
  assert.equal(evidence[0].signal.aborted,false);
});

test('SDK abort closes the active synthesizer and retains the partial attempt',async()=>{
  const {state,request,sdk}=fakeSdk({mode:'pending'}),controller=new AbortController(),evidence=[];
  const result=renderSdkRequests([request],env,limits,{
    sdk,signal:controller.signal,timeoutMs:1000,waitAfterLast:false,onEvidence:async value=>evidence.push(value)
  });
  await new Promise(resolve=>setImmediate(resolve));
  controller.abort();
  await assert.rejects(result,error=>error.statusCode==='sdk_unknown'&&/cancelled/.test(error.message));
  assert.equal(state.submissions.length,1);
  assert.equal(state.instances[0].closeCount,1);
  assert.equal(evidence[0].complete,false);
});
test('SDK cancellation event fails closed and closes the active synthesizer',async()=>{
  const {state,request,sdk}=fakeSdk({mode:'service-cancel'}),evidence=[];
  await assert.rejects(renderSdkRequests([request],env,limits,{
    sdk,timeoutMs:1000,waitAfterLast:false,onEvidence:async value=>evidence.push(value)
  }),error=>error.statusCode==='sdk_unknown'&&/cancelled/.test(error.message));
  assert.equal(state.submissions.length,1);
  assert.equal(state.instances[0].closeCount,1);
  assert.equal(evidence[0].complete,false);
  assert.ok(evidence[0].events.some(event=>event.type==='synthesisCanceled'));
});

test('SDK cleanup timeout bounds a synthesizer whose close callback never returns',async()=>{
  const {state,request,sdk}=fakeSdk({mode:'pending',closeNever:true});
  const started=Date.now();
  await assert.rejects(renderSdkRequests([request],env,limits,{
    sdk,timeoutMs:10,cleanupTimeoutMs:20,waitAfterLast:false
  }),error=>error.statusCode==='sdk_unknown'&&/cleanup failed/.test(error.message));
  assert.ok(Date.now()-started<250);
  assert.equal(state.instances[0].closeCount,1);
});

test('SDK timeout aborts a stalled evidence write and ignores late completion and cancellation',async()=>{
  const {state,request,sdk}=fakeSdk({mode:'pending'}),evidence=[];
  let evidenceSignal;
  const result=renderSdkRequests([request],env,limits,{
    sdk,timeoutMs:15,partialEvidenceTimeoutMs:20,waitAfterLast:false,
    onEvidence:value=>{
      evidence.push(value);
      evidenceSignal=value.signal;
      return new Promise(()=>{});
    }
  });
  await assert.rejects(result,error=>error.statusCode==='sdk_unknown'&&/outcome unknown/.test(error.message));
  assert.equal(evidence.length,1);
  assert.equal(evidence[0].complete,false);
  assert.equal(evidenceSignal.aborted,true);
  state.success({reason:'complete',audioData:state.audio});
  state.instances[0].SynthesisCanceled?.(state.instances[0],{result:{reason:'late cancellation'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(evidence.length,1);
  assert.equal(state.submissions.length,1);
});

test('SDK plan stays within payload, voice/audio element, audio and workflow budgets',()=>{
  const payloadHeavy={version:1,title:'Limits',categories:[],utterances:Array.from({length:30},(_,i)=>({
    id:`u${i}`,locale:'ru-RU',text:'&'.repeat(599)+'a'
  }))};
  const payloadRequests=planSdkRequests(payloadHeavy);
  assert.ok(payloadRequests.length>1);
  assert.ok(payloadRequests.every(request=>request.ssmlBytes<=SDK_LIMITS.maxSsmlBytes));
  const many={version:1,title:'Limits',categories:[],utterances:Array.from({length:156},(_,i)=>({
    id:`u${i}`,locale:i%2?'ja-JP':'ru-RU',text:i%2?'日本語。':'Ответ.'
  }))};
  const manyRequests=planSdkRequests(many);
  assert.equal(manyRequests.length,4);
  assert.ok(manyRequests.every(request=>request.voiceElements<=SDK_LIMITS.maxVoiceElements));
  assert.ok(manyRequests.every(request=>request.estimatedProviderAudioMs<=SDK_LIMITS.maxEstimatedAudioMs));
  assert.equal(SDK_LIMITS.requestTimeoutMs+SDK_LIMITS.partialEvidenceTimeoutMs+SDK_LIMITS.cleanupTimeoutMs+SDK_LIMITS.failureCooldownMs+3500+SDK_LIMITS.reservedStepOverheadMs,SDK_LIMITS.workflowStepBudgetMs);
  assert.ok(SDK_LIMITS.workflowStepBudgetMs<SDK_LIMITS.hobbyFunctionCapMs);
});

test('pinned real SDK transport reconnects without a second SSML submission',async()=>{
  const require=createRequire(import.meta.url);
  const sdk=require('microsoft-cognitiveservices-speech-sdk'),original=globalThis.WebSocket;
  const originalClose=sdk.SpeechSynthesizer.prototype.close;
  assert.equal(require('microsoft-cognitiveservices-speech-sdk/package.json').version,'1.53.0');
  const paths=[];let connections=0,closeCalls=0;
  sdk.SpeechSynthesizer.prototype.close=function(...args){
    closeCalls++;
    return originalClose.apply(this,args);
  };
  class OfflineSocket{
    constructor(){connections++;this.OPEN=1;this.readyState=1;queueMicrotask(()=>this.onopen());}
    send(message){
      const path=typeof message==='string'?/^Path:\s*(\S+)\s*$/im.exec(message)?.[1]:null;
      if(path)paths.push({connection:connections,path});
      if(path==='ssml')queueMicrotask(()=>{this.readyState=3;this.onclose({code:1006,reason:'offline test drop'});});
    }
    close(){this.readyState=3;queueMicrotask(()=>this.onclose({code:1000,reason:'closed'}));}
  }
  globalThis.WebSocket=OfflineSocket;
  try{
    const request=planSdkRequests(script())[0];
    await assert.rejects(renderSdkRequests([request],env,limits,{
      timeoutMs:1000,waitAfterLast:false
    }),error=>error.statusCode==='sdk_unknown');
    assert.ok(connections>=2);
    assert.ok(closeCalls>=1);
    assert.deepEqual(paths.filter(message=>message.path==='ssml').map(({connection,path})=>({connection,path})),[
      {connection:1,path:'ssml'}
    ]);
  }finally{
    globalThis.WebSocket=original;
    sdk.SpeechSynthesizer.prototype.close=originalClose;
  }
});
