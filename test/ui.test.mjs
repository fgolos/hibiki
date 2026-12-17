import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from '../ui.mjs';
import {transcriptAtTime} from '../ui.mjs';
for(const immediate of [true,false]) test(`audio errors appear next to the player (${immediate?'immediate':'asynchronous'} failure)`, async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const script=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
   .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
     'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={}}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes??={};this.attributes[name]=value}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event){for(const handler of [...(this.listeners[event]||[])])handler()}
  set src(value){if(immediate)this.emit('error')}
  play(){return Promise.resolve()}
 }
 const host=new Element('section'),playerHost=new Element('section');
 let calls=0;
 runInNewContext(script,{
  document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag)},
  window:{addEventListener(){}},location:{hash:'#episode'},
  fetch:async()=>{if(calls++)throw Error('offline');return {ok:true,json:async()=>({id:'episode',status:'ready',audio_sha256:'a'.repeat(64),title:'Episode',categories:[],audioUrl:'/audio',script:{utterances:[]}})}},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 playerHost.children.find(child=>child.className==='player-controls').children[1].children[1].onclick();
 const player=playerHost.children.find(child=>child.tag==='audio');
 if(!immediate)player.emit('error');
 await new Promise(resolve=>setImmediate(resolve));
 const notice=playerHost.children.find(child=>child.tag==='p');
 assert.match(notice.textContent,/Не удалось воспроизвести аудио/);
});
test('ready audio duration rounds to seconds, including numeric strings',()=>{
  assert.equal(formatDuration('343815'),'5:44');
  assert.equal(formatDuration('66550'),'1:07');
  assert.equal(formatDuration(null),'');
  assert.equal(formatDuration('bad'),'');
  assert.equal(formatGeneratedAt(null),'');
  assert.ok(formatGeneratedAt('2026-12-08T09:04:00Z').includes('2026'));
});
test('render progress ignores stale or regressing snapshots',()=>{
 const first={job_id:'attempt',status:'running',stage:'synthesizing',completed_fragments:10,fragment_count:31,progress_version:4};
 const stale={...first,progress_version:3,completed_fragments:9};
 const regressing={...first,progress_version:5,completed_fragments:8};
 assert.deepEqual(mergeRenderProgress(first,stale),first);
 assert.equal(mergeRenderProgress(first,regressing).completed_fragments,10);
 assert.equal(mergeRenderProgress(first,{...first,progress_version:5,completed_fragments:12}).completed_fragments,12);
 assert.equal(formatRenderProgress(first).percent,32);
 assert.equal(formatRenderProgress({...first,status:'ready',stage:'ready',completed_fragments:31}).percent,100);
 assert.equal(formatRenderProgress({...first,status:'running',stage:'assembling'}).indeterminate,true);
 assert.equal(formatRenderProgress({...first,status:'running',stage:'unknown'}).indeterminate,true);
 assert.deepEqual(formatRenderProgress({job_id:'attempt',status:'queued',stage:'queued',completed_fragments:0,fragment_count:10}),{indeterminate:true,label:'В очереди'});
 assert.equal(formatRenderProgress({job_id:'attempt',status:'running',stage:'synthesizing',completed_fragments:0,fragment_count:0}).indeterminate,true);
 assert.doesNotMatch(formatRenderProgress({job_id:'attempt',status:'running',stage:'synthesizing',completed_fragments:0,fragment_count:null}).label,/0 из 0|0%/);
 const style={};
 setProgressBarWidth({style},37);
 assert.equal(style.width,'37%');
 setProgressBarWidth({style},150);
 assert.equal(style.width,'100%');
});
test('serial progress poller stops after navigation and bounds repeated failures',async()=>{
 let resolveOld;
 let stoppedUpdates=0;
 let timer;
 const oldPoller=createRenderProgressPoller({
 episodeId:'episode-a',initialProgress:{job_id:'one',status:'running',stage:'synthesizing'},readDetail:()=>new Promise(resolve=>resolveOld=resolve),
 onUpdate:()=>{stoppedUpdates++},setTimer:fn=>{timer=fn;return 1},clearTimer(){},
 intervalMs:10
 });
 const oldRun=oldPoller.poll();
 oldPoller.stop();
 resolveOld({id:'episode-a',status:'running',render_progress:null});
 await oldRun;
 assert.equal(stoppedUpdates,0);

 let updates=[];
 let errors=[];
 let scheduled;
 const running=createRenderProgressPoller({
 episodeId:'episode-a',initialProgress:{job_id:'one',status:'running',stage:'synthesizing'},
 readDetail:async()=>({id:'episode-a',status:'running',render_progress:{job_id:'one',status:'running',stage:'synthesizing'}}),
 onUpdate:(data,snapshot)=>updates.push([data.status,snapshot.job_id,snapshot.stage]),
 onPollError:error=>errors.push(error.message),
 setTimer:fn=>{scheduled=fn;return 2},clearTimer(){},intervalMs:10
 });
 await running.poll();
 running.stop();
 assert.deepEqual(updates,[['running','one','synthesizing']]);

 let limited=false;
 const failing=createRenderProgressPoller({
 episodeId:'episode-a',initialProgress:{job_id:'one',status:'running',stage:'synthesizing'},
 readDetail:async()=>{throw Error('offline')},maxPolls:2,onPollLimit:()=>{limited=true},
 onPollError:error=>errors.push(error.message),
 setTimer:fn=>{scheduled=fn;return 3},clearTimer(){},intervalMs:10
 });
 await failing.poll();
 await failing.poll();
 assert.ok(errors.includes('offline'));
 assert.equal(limited,true);
});
test('ready and unknown episodes never start polling',async()=>{
 for(const [status,stage] of [['ready','ready'],['running','unknown'],['failed','failed']]){
  let scheduled=0,reads=0;
  const poller=createRenderProgressPoller({
   episodeId:'episode-a',initialProgress:{job_id:'one',status,stage},
   readDetail:async()=>{reads++},setTimer:()=>{scheduled++;return 1},clearTimer(){}
  });
  await poller.poll();
  assert.equal(scheduled,0);assert.equal(reads,0);
 }
});
test('merge only adjacent identical translations, keeping explanation and original script',()=>{
 const ja={id:'ja',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра еду в Японию.'};
 const ru={id:'ru',locale:'ru-RU',text:'Завтра еду в Японию. Просто сообщаю о планах.'};
 const script=[ja,ru,{locale:'ru-RU',text:'Завтра еду в Японию.'},ja,{locale:'ru-RU',text:'Завтра я еду в Японию.'}];
 const before=JSON.stringify(script), out=transcriptBlocks(script);
 assert.equal(out.length,4);assert.equal(out[0].explanation,'Просто сообщаю о планах.');
 assert.deepEqual(out[0].utteranceIds,['ja','ru']);
 assert.equal(out[1].text,'Завтра еду в Японию.');
 assert.equal(out[3].text,'Завтра я еду в Японию.');
 assert.equal(JSON.stringify(script),before);
 assert.equal(transcriptBlocks([ja,{locale:'ru-RU',text:ja.translation}]).length,1);
});
test('hide only an immediately preceding duplicate Russian prompt from a Japanese translation',()=>{
 const first={id:'first',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const repeated={id:'repeated',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const answer={id:'answer',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра еду в Японию.'};
 const script=[first,repeated,answer], before=JSON.stringify(script);
 const out=transcriptBlocks(script);
 assert.deepEqual(out.map(row=>row.id),['first','repeated','answer']);
 assert.equal(out[0].text,first.text);
 assert.equal(out[1].text,repeated.text);
 assert.equal(out[2].text,answer.text);
 assert.equal(out[2].translation,undefined);
 assert.equal(JSON.stringify(script),before);
});
test('preserve a nonmatching Russian prompt and Japanese translation',()=>{
 const prompt={id:'prompt',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const answer={id:'answer',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра лечу в Японию.'};
 const out=transcriptBlocks([prompt,answer]);
 assert.equal(out[1].translation,answer.translation);
});

function timedEpisode(){
 const utterances=[
  {id:'ja',locale:'ja-JP',text:'日本語',translation:'Перевод.'},
  {id:'ru',locale:'ru-RU',text:'Перевод. Объяснение.'},
  {id:'next',locale:'ja-JP',text:'次'}
 ];
 return {id:'episode',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/audio',
  script:{utterances},
  audio_timeline:{version:1,sampleRate:100,totalFrames:500,audioSha256:'a'.repeat(64),segments:[
   {utteranceId:'ja',startFrame:10,speechEndFrame:100,cueEndFrame:110,endFrame:150},
   {utteranceId:'ru',startFrame:160,speechEndFrame:200,cueEndFrame:200,endFrame:200},
   {utteranceId:'next',startFrame:200,speechEndFrame:300,cueEndFrame:300,endFrame:350}
  ]}};
}
test('timeline boundaries include cue and pause, but not gaps or the following utterance',()=>{
 const episode=timedEpisode(), timeline=transcriptTimeline(episode);
 assert.ok(timeline);
 assert.deepEqual(transcriptBlocks(episode.script.utterances)[0].utteranceIds,['ja','ru']);
 for(const [time,id] of [[0,null],[.1,'ja'],[1,'ja'],[1.1,'ja'],[1.499,'ja'],[1.5,null],[1.6,'ru'],[2,'next'],[3.5,null],[5,null]]){
  assert.equal(transcriptAtTime(timeline,time),id,`at ${time}`);
 }
});
test('timeline navigation rejects missing, malformed, incomplete or stale timing',()=>{
 const mutations=[
  e=>{e.audio_timeline=null},
  e=>{e.audioUrl=null},
  e=>{e.status='running'},
  e=>{e.audio_timeline.episodeId='another'},
  e=>{e.script=null},
  e=>{e.audio_timeline.audioSha256='bad'},
  e=>{e.audio_timeline.sampleRate=0},
  e=>{e.audio_timeline.codecPaddingFrames=-1},
  e=>{e.audio_timeline.codecPaddingFrames=1},
  e=>{e.audio_timeline.segments.pop()},
  e=>{e.audio_timeline.segments[0].utteranceId='wrong'},
  e=>{e.audio_timeline.segments[0].speechEndFrame=9},
  e=>{e.audio_timeline.segments[1].startFrame=149},
  e=>{e.audio_timeline.segments[2].endFrame=501},
  e=>{e.script.utterances[1].id='ja'}
 ];
 for(const mutate of mutations){const episode=timedEpisode();mutate(episode);assert.equal(transcriptTimeline(episode),null)}
});
test('navigation seeks, highlights while paused, follows, suspends and cleans up',async()=>{
 class Target {
  constructor(){this.listeners={};this.attributes={};this.hidden=true;this.disabled=false;this.scrolls=[]}
  addEventListener(type,handler){(this.listeners[type]??=[]).push(handler)}
  removeEventListener(type,handler){this.listeners[type]=(this.listeners[type]||[]).filter(fn=>fn!==handler)}
  emit(type,event={}){for(const handler of [...(this.listeners[type]||[])])handler(event)}
  setAttribute(key,value){this.attributes[key]=value}
  removeAttribute(key){delete this.attributes[key]}
  getBoundingClientRect(){return {top:900,bottom:950}}
  scrollIntoView(options){this.scrolls.push(options)}
 }
 const episode=timedEpisode(),timeline=transcriptTimeline(episode);
 const buttons=new Map(timeline.segments.map(segment=>[segment.utteranceId,new Target()]));
 const audio=new Target();Object.assign(audio,{currentTime:0,duration:NaN,paused:true,play(){this.paused=false;this.emit('play');return Promise.resolve()}});
 const window=new Target();Object.assign(window,{innerHeight:500,document:{documentElement:{},body:{}}});
 const follow=new Target(),failures=[];
 const navigation=configureTranscriptNavigation({audio,timeline,buttons,window,follow,onFailure:reason=>failures.push(reason)});
 assert.equal(follow.disabled,true);
 assert.ok([...buttons.values()].every(button=>button.disabled));
 buttons.get('ru').emit('click');
 assert.equal(audio.currentTime,0);
 audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(follow.disabled,false);
 assert.equal(follow.checked,true);
 assert.ok([...buttons.values()].every(button=>!button.disabled));
 buttons.get('ru').emit('click');
 assert.equal(audio.currentTime,1.6);
 assert.equal(buttons.get('ru').attributes['aria-current'],'true');
 assert.deepEqual(buttons.get('ru').scrolls,[{block:'nearest',behavior:'auto'}]);
 window.emit('keydown',{key:' ',defaultPrevented:true,target:{tagName:'BODY'}});
 assert.equal(follow.checked,true);
 window.emit('touchmove');
 assert.equal(follow.checked,false);
 audio.currentTime=2;audio.emit('timeupdate');
 assert.equal(buttons.get('ru').attributes['aria-current'],undefined);
 assert.equal(buttons.get('next').attributes['aria-current'],'true');
 assert.equal(buttons.get('next').scrolls.length,0);
 follow.checked=true;follow.emit('change');
 assert.equal(follow.checked,true);
 assert.equal(buttons.get('next').scrolls.length,1);
 audio.paused=true;audio.currentTime=1.1;audio.emit('seeking');
 assert.equal(buttons.get('ja').attributes['aria-current'],'true');
 assert.equal(buttons.get('ja').scrolls.length,0);
 follow.checked=false;follow.emit('change');
 follow.checked=true;follow.emit('change');
 assert.equal(buttons.get('ja').scrolls.length,1);
 audio.duration=6;audio.emit('loadedmetadata');
 assert.deepEqual(failures,['timing-unavailable']);
 assert.ok([...buttons.values()].every(button=>button.disabled));
 assert.equal(buttons.get('ja').attributes['aria-current'],undefined);
 window.emit('wheel');
 assert.equal(follow.disabled,true);
 navigation.clear();
 assert.ok(Object.values(window.listeners).every(list=>list.length===0));
});

test('transcript following keeps the active line above the dock',()=>{
 class Target {
  constructor(){this.listeners={};this.scrolls=0}
  addEventListener(type,handler){(this.listeners[type]??=[]).push(handler)}
  removeEventListener(){}
  setAttribute(){}
  removeAttribute(){}
  getBoundingClientRect(){return {top:350,bottom:400}}
  scrollIntoView(){this.scrolls++}
  emit(type){for(const handler of this.listeners[type]??[])handler({})}
 }
 const timeline=transcriptTimeline(timedEpisode()),buttons=new Map(timeline.segments.map(segment=>[segment.utteranceId,new Target()]));
 const audio=new Target();Object.assign(audio,{currentTime:.2,duration:5,paused:false});
 const window=new Target();Object.assign(window,{innerHeight:500,document:{documentElement:{},body:{}}});
 const follow=new Target();
 const navigation=configureTranscriptNavigation({audio,timeline,buttons,window,follow,visibleBottom:()=>375});
 assert.equal(buttons.get('ja').scrolls,1);
 navigation.clear();
});

test('grouped controls retain both IDs without watching a ready episode',async()=>{
 class Element {
  constructor(tag){this.tag=tag;this.tagName=tag.toUpperCase();this.children=[];this.listeners={};this.attributes={};this.hidden=false;this.paused=true;this.currentTime=0;this.duration=5}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  removeAttribute(name){delete this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event){for(const handler of [...(this.listeners[event]||[])])handler({target:this})}
  getBoundingClientRect(){return {top:0,bottom:10}}
  scrollIntoView(){}
  play(){this.paused=false;this.emit('play');return Promise.resolve()}
  pause(){this.paused=true}
  load(){}
 }
 const host=new Element('section'),playerHost=new Element('section'),window=new Element('window'),timers=[];
 window.navigator={};window.innerHeight=500;window.document={documentElement:{},body:{}};
 const initial=timedEpisode();initial.title='Episode';initial.categories=[];
 initial.script.utterances[0].readingAnnotations=[{start:0,end:3,surface:'日本語',kana:'にほんご'}];
 let calls=0;
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag),createTextNode:text=>({tag:'#text',textContent:String(text)})},window,location:{hash:'#episode'},
  fetch:async()=>({ok:true,json:async()=>{calls++;return initial}}),
  setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout(){},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article'), player=playerHost.children.find(child=>child.tag==='audio');
 const transcript=card.children.find(child=>child.className==='transcript');
 const heading=transcript.children[0].children[0];
 assert.equal(heading.className,'visually-hidden');
 assert.equal(heading.textContent,'Текст урока');
 assert.equal(transcript.attributes['aria-labelledby'],heading.id);
 const follow=playerHost.children.find(child=>child.className==='player-controls').children[3].children[0];
 assert.equal(follow.disabled,false);
 const grouped=transcript.children[1];
 assert.deepEqual(grouped.children.map(child=>child.attributes['data-utterance-id']),['ja','ru']);
 assert.equal(grouped.children[0].children[0].tag,'ruby');
 assert.deepEqual(grouped.children[0].children[0].children.map(child=>child.textContent),['日本語','にほんご']);
 grouped.children[1].emit('click');
 player.emit('loadedmetadata');
 assert.equal(player.currentTime,1.6);
 assert.equal(player.paused,false);
 window.emit('wheel');
 assert.equal(follow.checked,false);
 follow.checked=true;follow.emit('change');
 assert.equal(follow.checked,true);
 assert.equal(timers.length,0);
 assert.equal(calls,1);
 assert.equal(player.src,'/audio');
 assert.equal(player.currentTime,1.6);
 assert.equal(grouped.children[1].attributes['aria-current'],'true');
 assert.equal(card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок').hidden,true);
});

class FakeAudio {
 constructor(){this.listeners={};this.currentTime=42;this.duration=100;this.playbackRate=1;this.paused=false;this.ended=false;this.src='';this.currentSrc='';this.loadCalls=0;this.playCalls=0;this.pauseCalls=0}
 addEventListener(type,handler,options){(this.listeners[type]??=[]).push({handler,options})}
 removeEventListener(type,handler){this.listeners[type]=(this.listeners[type]||[]).filter(item=>item.handler!==handler)}
 emit(type){for(const item of [...(this.listeners[type]||[])]){item.handler({type});if(item.options?.once)this.removeEventListener(type,item.handler)}}
 set src(value){this._src=value;this.currentSrc=value}
 get src(){return this._src||''}
 getAttribute(name){return name==='src'?this.src:''}
 removeAttribute(name){if(name==='src'){this._src='';this.currentSrc=''}}
 load(){this.loadCalls++;this.paused=true}
 pause(){this.pauseCalls++;this.paused=true}
 play(){this.playCalls++;this.paused=false;return Promise.resolve()}
}

async function globalPlayerPage(shared={values:new Map(),windows:[],signals:0}){
 class Element {
  constructor(tag){
   this.tag=tag;this.tagName=tag.toUpperCase();this.children=[];this.listeners={};this.attributes={};this.style={};
   this.hidden=false;this.paused=true;this.ended=false;this.currentTime=0;this.duration=5;this.playCalls=0;
  }
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  contains(target){return target===this||this.children.some(child=>child.contains?.(target))}
  setAttribute(name,value){this.attributes[name]=String(value)}
  getAttribute(name){return this.attributes[name]??null}
  removeAttribute(name){delete this.attributes[name];if(name==='src')this._src=''}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event,details={}){for(const handler of [...(this.listeners[event]||[])])handler({target:this,...details})}
  set src(value){this._src=value;this.currentTime=0;this.paused=true}
  get src(){return this._src??''}
  play(){this.paused=false;this.playCalls++;this.emit('play');return Promise.resolve()}
  pause(){this.paused=true;this.emit('pause')}
  load(){}
  getBoundingClientRect(){return {top:0,bottom:10}}
  focus(){this.focused=true}
  showModal(){this.open=true}
  close(){this.open=false}
  scrollIntoView(){}
 }
 const host=new Element('section'),playerHost=new Element('section'),window=new Element('window');
 const environmentLabel=new Element('span'),authoringPanel=new Element('dialog'),addLesson=new Element('button'),scriptImportCancel=new Element('button'),scriptImportForm=new Element('form');
 addLesson.hidden=true;
 const scriptImportFile=new Element('input'),scriptImportJson=new Element('textarea'),scriptImportStatus=new Element('span');
 const scriptImportButton=new Element('button'),importRequests=[];
 scriptImportForm.querySelector=selector=>selector==='button[type="submit"]'?scriptImportButton:null;
 const values=shared.values,location={hash:'#a'};
 const mediaSession={metadata:null,setActionHandler(){},setPositionState(){}};
 window.navigator={mediaSession};window.crypto=webcrypto;window.MediaMetadata=class {constructor(value){Object.assign(this,value)}};
 window.innerHeight=500;window.document={documentElement:{},body:{}};
 const broadcast=(key,newValue)=>{
  for(const other of shared.windows)if(other!==window)other.emit('storage',{key,newValue});
 };
 window.localStorage={
  getItem:key=>values.get(key)??null,
  setItem:(key,value)=>{const text=String(value),old=values.get(key);values.set(key,text);if(key==='hibiki.signOutSignal')shared.signals++;if(old!==text)broadcast(key,text)},
  removeItem:key=>{const existed=values.delete(key);if(existed)broadcast(key,null)}
 };
 shared.windows.push(window);
 const episodes={};
 for(const id of ['a','b']){
  episodes[id]=timedEpisode();
  Object.assign(episodes[id],{id,title:'Episode '+id.toUpperCase(),status:'ready',categories:[],audioUrl:'/'+id});
 }
 shared.deletedIds??=new Set();shared.hiddenIds??=new Set();
 let mode='ok',libraryMode='LOCAL',releasePending;const requests=[],searchTimers=[],writes=[],scriptWrites=[],deletions=[],renderRequests=[],deletedIds=shared.deletedIds,hiddenIds=shared.hiddenIds;
 const fetch=async (path,options={})=>{
  requests.push(path);
  if(mode==='network')throw Error('offline');
  if(mode==='auth')return {ok:false,status:401};
  if(options.method==='POST'){
   if(path==='/api/render'){
    renderRequests.push(JSON.parse(options.body));
    if(mode==='render-error')return {ok:false,status:503,json:async()=>({error:'Озвучивание недоступно.'})};
    if(mode==='render-deferred')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:503,json:async()=>({error:'Озвучивание недоступно.'})})});
    if(mode==='render-accepted-deferred')return new Promise(resolve=>{releasePending=()=>resolve({ok:true,status:200,json:async()=>({id:'a',status:'queued'})})});
    return {ok:true,status:200,json:async()=>({id:'a',status:'queued'})};
   }
   importRequests.push(JSON.parse(options.body));
   if(mode==='import-network-once'&&importRequests.length===1)throw Error('offline');
   return {ok:true,status:201,json:async()=>({id:'created-episode',status:'draft'})};
  }
  if(options.method==='PATCH'){
   const data=JSON.parse(options.body);writes.push(data);
   if(mode==='patch-deferred')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:409,json:async()=>({error:'Урок изменился или недоступен.'})})});
   if(mode==='conflict')return {ok:false,status:409,json:async()=>({error:'Урок изменился или недоступен.'})};
   Object.assign(episodes[data.id],{title:data.title,description:data.description,categories:data.categories});
   return {ok:true,json:async()=>({id:data.id,title:data.title,description:data.description,categories:data.categories})};
  }
  if(options.method==='PUT'){
   const data=JSON.parse(options.body);scriptWrites.push(data);
   if(mode==='script-conflict')return {ok:false,status:409,json:async()=>({error:'Сценарий изменился.'})};
   Object.assign(episodes[data.id],{script:data.script,script_token:'next-token'});
   return {ok:true,status:200,json:async()=>({id:data.id,status:'draft',script_token:'next-token'})};
  }
  if(options.method==='DELETE'){
   const data=JSON.parse(options.body);deletions.push(data);
   if(mode==='delete-deferred-success'||mode==='delete-deferred-pending'||mode==='delete-deferred-invalid'){
    const pending=mode==='delete-deferred-pending';
    const invalid=mode==='delete-deferred-invalid';
    return new Promise(resolve=>{releasePending=()=>{
     if(pending){hiddenIds.add(data.id);resolve({ok:false,status:502,json:async()=>({deletionPending:true})})}
     else if(invalid)resolve({ok:true,status:200,json:async()=>({})});
     else{deletedIds.add(data.id);resolve({ok:true,status:200,json:async()=>({id:data.id,deleted:true})})}
    }});
   }
   if(mode==='delete-invalid-json')return {ok:true,status:200,json:async()=>{throw Error('invalid JSON')}};
   if(mode==='delete-invalid-id')return {ok:true,status:200,json:async()=>({id:'b',deleted:true})};
   if(mode==='delete-invalid-deleted')return {ok:true,status:200,json:async()=>({id:data.id,deleted:false})};
   if(mode==='delete-empty')return {ok:true,status:200,json:async()=>({})};
   if(mode==='delete-pending'){hiddenIds.add(data.id);return {ok:false,status:502,json:async()=>({error:'Урок скрыт, но не все аудиофайлы удалены. Повторите удаление.',deletionPending:true})}};
   if(mode==='delete-conflict')return {ok:false,status:409,json:async()=>({error:'Урок изменился или недоступен.'})};
   deletedIds.add(data.id);return {ok:true,status:200,json:async()=>({id:data.id,deleted:true})};
  }
  const params=new URL(path,'http://localhost').searchParams,id=params.get('id'),search=params.get('search')?.toLowerCase()??'',category=params.get('category')??'';
  const offset=Number(params.get('offset')??0);
  if(id&&deletedIds.has(id))return {ok:false,status:404,json:async()=>({error:'Not found'})};
  if(id&&hiddenIds.has(id))return {ok:true,status:200,json:async()=>({id,title:episodes[id].title,deletionPending:true,metadataWritable:true})};
  const matches=Object.values(episodes).filter(episode=>!deletedIds.has(episode.id)&&(episode.title+' '+episode.description).toLowerCase().includes(search)&&(!category||episode.categories.includes(category)));
  const library={
   mode:libraryMode,
   categories:[...new Set(Object.values(episodes).flatMap(episode=>episode.categories))].sort().map(category=>({category})),
   episodes:matches.slice(offset,offset+50),nextOffset:matches.length>offset+50?offset+50:null
  };
  if(mode==='deferred'||mode==='render-refresh-deferred')return new Promise(resolve=>{releasePending=()=>resolve({ok:true,json:async()=>id?episodes[id]:library})});
  if(mode==='deferred-auth')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:401})});
  if(mode==='deferred-forbidden')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:403})});
  if(mode==='deferred-body')return {ok:true,json:()=>new Promise(resolve=>{releasePending=()=>resolve(episodes[id])})};
  return {ok:Boolean(!id||episodes[id]),status:id&&!episodes[id]?404:200,json:async()=>id?{...episodes[id],mode:episodes[id]?.mode??libraryMode}:library};
 };
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:selector=>({
   '#player':playerHost,'#library':host,'.environment':environmentLabel,'#authoring':authoringPanel,
   '#add-lesson':addLesson,'#script-import-cancel':scriptImportCancel,
   '#script-import-form':scriptImportForm,'#script-import-file':scriptImportFile,
   '#script-import-json':scriptImportJson,'#script-import-status':scriptImportStatus
  })[selector]??null,createElement:tag=>new Element(tag),createTextNode:text=>({textContent:String(text)})},
  window,location,fetch,URL,setTimeout:(fn,delay)=>{if(delay===250){searchTimers.push(fn);return searchTimers.length}return 1},clearTimeout(){},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller:shared.pollerFactory??createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const navigate=async hash=>{location.hash=hash;window.emit('hashchange');await new Promise(resolve=>setImmediate(resolve))};
 const card=()=>host.children.find(child=>child.tag==='article');
 const listen=()=>playerHost.children.find(child=>child.className==='player-controls').children[1].children[1].onclick();
 return {host,playerHost,window,location,values,episodes,mediaSession,environmentLabel,authoringPanel,addLesson,scriptImportCancel,scriptImportForm,
  scriptImportFile,scriptImportJson,scriptImportStatus,scriptImportButton,importRequests,renderRequests,
  audio:playerHost.children.find(child=>child.tag==='audio'),
  navigate,card,listen,requests,writes,scriptWrites,deletions,searchTimers,setMode:value=>{mode=value},setLibraryMode:value=>{libraryMode=value},releasePending:()=>releasePending(),takePending:()=>releasePending};
}

const episodeMenu=card=>card.children[0].children[1].children.at(-1);

test('uncertain deletion after navigation is visible without interrupting the new episode',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');
 const dialog=episodeMenu(page.card()).children[1].children[1].children[1];
 page.setMode('delete-deferred-invalid');dialog.showModal();const deleting=dialog.children[2].children[1].onclick();
 await page.navigate('#b');page.listen();page.releasePending();await deleting;
 assert.equal(page.location.hash,'#b');assert.equal(page.audio.src,'/b');assert.equal(page.audio.paused,false);
 assert.equal(page.values.has('hibiki.episodeDeleted'),false);
 const warning=page.host.children.find(child=>child.attributes.role==='alert');
 assert.match(warning.textContent,/Не удалось подтвердить результат удаления/);
});

test('metadata editor previews locally without writing, saves on Preview, and preserves playback',async()=>{
 const page=await globalPlayerPage();await page.navigate('#a');
 let editor=page.card().children.find(child=>child.className==='authoring-panel episode-editor'),form=editor.children[1];
 let title=form.children[0].children[0],description=form.children[1].children[0],categories=form.children[2].children[0];
 const submit=()=>form.onsubmit({preventDefault(){}});
 title.value='New title';categories.value='Grammar\nPractice';
 await submit();
 assert.equal(page.writes.length,0);
 assert.match(form.children[4].textContent,/только для чтения/);
 page.episodes.a.metadataWritable=true;await page.navigate('#a');
 editor=page.card().children.find(child=>child.className==='authoring-panel episode-editor');form=editor.children[1];
 title=form.children[0].children[0];description=form.children[1].children[0];categories=form.children[2].children[0];
 page.listen();title.value=' New title ';description.value='New description';categories.value='Grammar\nPractice';
 page.setMode('conflict');await submit();
 assert.match(form.children[4].textContent,/Урок изменился/);assert.equal(title.value,' New title ');
 page.setMode('ok');await submit();
 assert.deepEqual(page.writes.at(-1),{id:'a',title:'New title',description:'New description',categories:['Grammar','Practice'],
  expected:{title:'Episode A',description:page.episodes.b.description??'',categories:[]}});
 assert.equal(page.card().children[0].children[0].textContent,'New title');
 assert.equal(page.audio.paused,false);
 assert.equal(page.playerHost.children[0].textContent,'New title');
 assert.equal(page.mediaSession.metadata.title,'New title');
 assert.equal(episodeMenu(page.card()).children[0].focused,true);
});

test('metadata editor rejects invalid input and cannot split an existing multiline category',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;
 page.episodes.a.categories=['existing\ncategory'];await page.navigate('#a');
 const form=page.card().children.find(child=>child.className==='authoring-panel episode-editor').children[1];
 const title=form.children[0].children[0],notice=form.children[4];
 title.value=' ';await form.onsubmit({preventDefault(){}});
 assert.match(notice.textContent,/Проверьте название/);
 title.value='Valid';await form.onsubmit({preventDefault(){}});
 assert.match(notice.textContent,/переносом строки/);assert.equal(page.writes.length,0);
});

test('read-only draft retains its status without a render action or audio warning',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{status:'draft',audioUrl:null,audio_timeline:null});
 await page.navigate('#a');
 const card=page.card();
 assert.equal(card.children[0].children[1].children.some(child=>child.className==='episode-render'),false);
 assert.equal(card.children.some(child=>child.className==='status'&&child.textContent==='Черновик'),true);
 assert.equal(card.children.some(child=>child.tag==='button'&&child.textContent==='Обновить статус'),false);
 assert.equal(card.children.find(child=>child.className==='status timing-notice').hidden,true);
});

test('unavailable transcript navigation is reported outside the transcript only when audio exists',async()=>{
 const page=await globalPlayerPage();page.episodes.a.audio_timeline=null;await page.navigate('#a');
 const card=page.card(),notice=card.children.find(child=>child.className==='status timing-notice');
 const transcript=card.children.find(child=>child.className==='transcript');
 assert.equal(notice.hidden,false);assert.match(notice.textContent,/Навигация по тексту недоступна/);
 assert.equal(transcript.children.includes(notice),false);
});

test('automatic polling hides manual refresh until polling stops and refreshes failed actions',async()=>{
 let poller;
 const page=await globalPlayerPage({values:new Map(),windows:[],signals:0,pollerFactory:options=>{poller=options;return {stop(){}}}});
 Object.assign(page.episodes.a,{status:'running',audioUrl:null,localDevelopment:true,metadataWritable:true,
  render_progress:{job_id:'attempt',status:'running',stage:'synthesizing',progress_version:1}});
 await page.navigate('#a');
 let card=page.card(),refresh=card.children.find(child=>child.textContent==='Обновить статус');
 const status=card.children.find(child=>child.className==='status'&&child.textContent==='Озвучивается');
 assert.equal(status.hidden,true);
 assert.equal(refresh.hidden,true);
 poller.onPollError();assert.equal(status.hidden,false);assert.match(status.textContent,/временно недоступно/);
 poller.onUpdate({id:'a',status:'running'},page.episodes.a.render_progress);
 assert.equal(status.hidden,true);
 poller.onPollLimit();assert.equal(status.hidden,false);assert.match(status.textContent,/Проверка состояния завершена/);assert.equal(refresh.hidden,false);
 Object.assign(page.episodes.a,{status:'failed',render_progress:{job_id:'attempt',status:'failed',stage:'failed',progress_version:2}});
 poller.onUpdate({id:'a',status:'failed'},page.episodes.a.render_progress);
 await new Promise(resolve=>setImmediate(resolve));
 card=page.card();
 const actions=card.children[0].children[1];
 assert.ok(actions.children.some(child=>child.className==='episode-render'&&child.textContent==='Повторить озвучивание'));
 assert.equal(card.children.some(child=>child.textContent==='Обновить статус'),false);
});

test('unknown render outcome retains manual status refresh',async()=>{
 let poller;
 const page=await globalPlayerPage({values:new Map(),windows:[],signals:0,pollerFactory:options=>{poller=options;return {stop(){}}}});
 Object.assign(page.episodes.a,{status:'running',audioUrl:null,
  render_progress:{job_id:'attempt',status:'running',stage:'synthesizing',progress_version:1}});
 await page.navigate('#a');
 page.episodes.a.render_progress={job_id:'attempt',status:'running',stage:'unknown',progress_version:2};
 poller.onUpdate({id:'a',status:'running'},page.episodes.a.render_progress);
 await new Promise(resolve=>setImmediate(resolve));
 const refresh=page.card().children.find(child=>child.textContent==='Обновить статус');
 assert.equal(refresh.hidden,false);
});

test('queued status remains visible when progress is unavailable',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{status:'queued',audioUrl:null,render_progress:null});
 await page.navigate('#a');
 const card=page.card(),status=card.children.find(child=>child.className==='status'&&child.textContent==='В очереди');
 assert.equal(status.hidden,false);
 assert.equal(card.children.find(child=>child.textContent==='Обновить статус').hidden,false);
});

for(const mode of ['LOCAL','CLOUD'])for(const status of ['draft','failed'])test(`${mode} ${status} heading render action selects Speech SDK`,async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{
  mode,localDevelopment:true,metadataWritable:true,status,
  script:{version:1,title:'Short test',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'今日はいい天気ですね。'}]}
 });
 await page.navigate('#a');
 const card=page.card(),actions=card.children[0].children[1],menu=episodeMenu(card).children[1];
 assert.deepEqual(menu.children.map(child=>child.className==='episode-delete'?'delete':child.textContent),['Изменить','delete']);
 const button=actions.children[0];
 assert.equal(button.className,'episode-render');
 assert.equal(button.textContent,status==='failed'?'Повторить озвучивание':'Озвучить');
 assert.equal(actions.children[1],episodeMenu(card));
 if(status==='draft')assert.equal(card.children.some(child=>child.className==='status'&&child.textContent==='Черновик'),false);
 else assert.equal(card.children.some(child=>child.className==='status'&&child.textContent==='Ошибка озвучивания'),true);
 assert.ok(button);
 button.disabled=true;await button.onclick();assert.equal(page.renderRequests.length,0);button.disabled=false;
 await button.onclick();
 assert.deepEqual(page.renderRequests,[{id:'a',retry:status==='failed',transport:'speech-sdk'}]);
});

test('heading render action reports errors and prevents duplicate submissions',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{mode:'LOCAL',localDevelopment:true,status:'draft',audioUrl:null});
 await page.navigate('#a');
 const card=page.card(),button=card.children[0].children[1].children[0],notice=card.children.find(child=>child.className==='status episode-render-notice');
 page.setMode('render-deferred');
 const pending=button.onclick();await button.onclick();
 assert.equal(page.renderRequests.length,1);assert.equal(button.disabled,true);
 page.releasePending();await pending;
 assert.equal(button.disabled,false);assert.equal(notice.textContent,'Озвучивание недоступно.');
 assert.equal(card.children.find(child=>child.className==='render-progress').hidden,true);
});

for(const status of ['draft','failed'])test(`starting a ${status} render preserves heading space until queued progress loads`,async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{mode:'LOCAL',localDevelopment:true,status,audioUrl:null});
 await page.navigate('#a');
 const card=page.card(),button=card.children[0].children[1].children[0],starting=card.children.find(child=>child.className==='render-progress');
 page.setMode('render-refresh-deferred');const pending=button.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.card(),card);assert.equal(page.host.inert,true);assert.equal(button.disabled,true);
 assert.equal(starting.hidden,false);assert.equal(starting.children[0].textContent,'Запуск озвучивания…');
 Object.assign(page.episodes.a,{status:'queued',render_progress:{job_id:'attempt',status:'queued',stage:'queued',progress_version:1}});
 page.releasePending();await pending;
 assert.equal(page.host.inert,false);assert.notEqual(page.card(),card);
 assert.equal(page.card().children.find(child=>child.className==='render-progress').children[0].textContent,'В очереди');
 const placeholder=page.card().children[0].children[1].children[0];
 assert.equal(placeholder.className,'episode-render episode-render-placeholder');
 assert.equal(placeholder.textContent,button.textContent);assert.equal(placeholder.disabled,true);assert.equal(placeholder.getAttribute('aria-hidden'),'true');
 assert.equal(page.card().children.some(child=>child.className==='status episode-render-placeholder'),status==='failed');
 Object.assign(page.episodes.a,{status:'running',render_progress:{job_id:'attempt',status:'running',stage:'synthesizing',progress_version:2}});
 page.setMode('ok');await page.navigate('#a');
 assert.equal(page.card().children[0].children[1].children[0].className,'episode-render episode-render-placeholder');
 Object.assign(page.episodes.a,{status:'ready',render_progress:{job_id:'attempt',status:'ready',stage:'ready',progress_version:3}});
 await page.navigate('#a');
 assert.equal(page.card().children[0].children[1].children.some(child=>child.className==='episode-render episode-render-placeholder'),false);
});

test('an editor opened while a render starts retains changes until it closes',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{mode:'LOCAL',localDevelopment:true,metadataWritable:true,status:'draft',audioUrl:null});
 await page.navigate('#a');
 const card=page.card(),button=card.children[0].children[1].children[0],menu=episodeMenu(card);
 page.setMode('render-accepted-deferred');const pending=button.onclick();
 menu.children[1].children[0].onclick();
 const panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),input=panel.children[1].children[0].children[0];
 input.value='Unsaved title';
 Object.assign(page.episodes.a,{status:'queued',render_progress:{job_id:'attempt',status:'queued',stage:'queued',progress_version:1}});
 page.setMode('ok');page.releasePending();await pending;
 assert.equal(page.card(),card);assert.equal(panel.open,true);assert.equal(input.value,'Unsaved title');assert.equal(button.disabled,true);
 page.window.confirm=()=>true;page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.notEqual(page.card(),card);assert.equal(panel.open,false);
});

for(const mode of ['LOCAL','CLOUD','MOCK','DEV'])test(`${mode} add lesson availability is consistent on library and episode pages`,async()=>{
 const page=await globalPlayerPage();page.setLibraryMode(mode);await page.navigate('');
 const writable=['LOCAL','CLOUD'].includes(mode);
 assert.equal(page.addLesson.hidden,!writable);
 await page.navigate('#a');
 assert.equal(page.addLesson.hidden,!writable);
 if(writable){
  page.listen();page.addLesson.onclick();assert.equal(page.authoringPanel.open,true);
  assert.equal(page.audio.paused,false);
  page.scriptImportJson.value='{"version":1,"title":"From episode","categories":[],"utterances":[]}';
  await page.scriptImportForm.onsubmit({preventDefault(){}});
  assert.equal(page.importRequests[0].script.title,'From episode');
  assert.equal(page.authoringPanel.open,false);assert.equal(page.location.hash,'created-episode');
 }
});

test('episode refresh does not dismiss an open import with unsaved input',async()=>{
 let poller;
 const page=await globalPlayerPage({values:new Map(),windows:[],signals:0,pollerFactory:options=>{poller=options;return {stop(){}}}});
 Object.assign(page.episodes.a,{status:'running',audioUrl:null,
  render_progress:{job_id:'attempt',status:'running',stage:'synthesizing',progress_version:1}});
 await page.navigate('#a');page.addLesson.onclick();page.scriptImportJson.value='{"title":"Unsaved"}';
 Object.assign(page.episodes.a,{status:'failed',render_progress:{job_id:'attempt',status:'failed',stage:'failed',progress_version:2}});
 poller.onUpdate({id:'a',status:'failed'},page.episodes.a.render_progress);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.authoringPanel.open,true);assert.equal(page.scriptImportJson.value,'{"title":"Unsaved"}');
});

test('render completion waits for an open editor and refreshes after closing',async()=>{
 let poller;
 const page=await globalPlayerPage({values:new Map(),windows:[],signals:0,pollerFactory:options=>{poller=options;return {stop(){}}}});
 Object.assign(page.episodes.a,{status:'running',audioUrl:null,metadataWritable:true,
  render_progress:{job_id:'attempt',status:'running',stage:'synthesizing',progress_version:1}});
 await page.navigate('#a');
 const card=page.card(),panel=card.children.find(child=>child.className==='authoring-panel episode-editor');
 episodeMenu(card).children[1].children[0].onclick();
 const input=panel.children[1].children[0].children[0];input.value='Unsaved title';
 Object.assign(page.episodes.a,{status:'failed',render_progress:{job_id:'attempt',status:'failed',stage:'failed',progress_version:2}});
 poller.onUpdate({id:'a',status:'failed'},page.episodes.a.render_progress);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.card(),card);assert.equal(panel.open,true);assert.equal(input.value,'Unsaved title');
 page.window.confirm=()=>true;
 page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.notEqual(page.card(),card);assert.equal(panel.open,false);
 assert.equal(page.card().children.some(child=>child.className==='status'&&child.textContent==='Ошибка озвучивания'),true);
});

test('Escape closes the JSON import dialog before underlying menus',async()=>{
 const page=await globalPlayerPage();page.setLibraryMode('LOCAL');await page.navigate('');
 const category=page.host.children[1].children[1].children[0];
 category.open=true;page.addLesson.onclick();
 page.window.confirm=()=>{throw Error('An empty import should not need confirmation')};
 let prevented=false;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(page.authoringPanel.open,false);assert.equal(category.open,true);assert.equal(prevented,true);
});

test('Escape confirms closing an unsaved JSON import and preserves its contents',async()=>{
 const page=await globalPlayerPage();await page.navigate('');page.addLesson.onclick();
 page.scriptImportJson.value='{"title":"Draft"}';
 let confirmations=0,prevented=false;
 page.window.confirm=()=>{confirmations++;return false};
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(confirmations,1);assert.equal(page.authoringPanel.open,true);
 page.window.confirm=()=>{confirmations++;return true};
 page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 assert.equal(page.authoringPanel.open,false);assert.equal(confirmations,2);
 page.addLesson.onclick();assert.equal(page.scriptImportJson.value,'{"title":"Draft"}');
 page.scriptImportJson.value='';page.scriptImportFile.files=[{size:10}];
 page.window.confirm=()=>{confirmations++;return false};
 page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 assert.equal(confirmations,3);assert.equal(page.authoringPanel.open,true);
});

test('import dialog handles Escape before a later window listener and ignores it while saving',async()=>{
 const page=await globalPlayerPage();await page.navigate('');page.addLesson.onclick();
 page.scriptImportJson.value='{"title":"Draft"}';
 let confirmations=0;
 page.window.confirm=()=>{confirmations++;return false};
 const event={key:'Escape',defaultPrevented:false,preventDefault(){event.defaultPrevented=true}};
 page.authoringPanel.emit('keydown',event);page.window.emit('keydown',event);
 assert.equal(confirmations,1);assert.equal(page.authoringPanel.open,true);
 page.scriptImportButton.disabled=true;
 const savingEvent={key:'Escape',defaultPrevented:false,preventDefault(){savingEvent.defaultPrevented=true}};
 page.authoringPanel.emit('keydown',savingEvent);page.window.emit('keydown',savingEvent);
 assert.equal(confirmations,1);assert.equal(page.authoringPanel.open,true);
 page.scriptImportButton.disabled=false;
 let cancelled=false;
 page.window.confirm=()=>{confirmations++;return true};
 page.authoringPanel.emit('cancel',{preventDefault(){cancelled=true}});
 assert.equal(cancelled,true);assert.equal(confirmations,2);assert.equal(page.authoringPanel.open,false);
 assert.equal(page.scriptImportJson.value,'{"title":"Draft"}');
});

test('pasted JSON creates an episode and closes the import dialog',async()=>{
 const page=await globalPlayerPage();await page.navigate('');page.addLesson.onclick();
 page.scriptImportJson.value='{"version":1,"title":"Pasted","categories":[],"utterances":[]}';
 await page.scriptImportForm.onsubmit({preventDefault(){}});
 assert.equal(page.importRequests[0].script.title,'Pasted');
 assert.equal(page.authoringPanel.open,false);assert.equal(page.location.hash,'created-episode');
});

test('JSON import retries an uncertain response with the same idempotency key',async()=>{
 const page=await globalPlayerPage();
 await page.navigate('');page.addLesson.onclick();
 const script={version:1,title:'Imported lesson',categories:['Practice'],
  utterances:[{id:'line-1',locale:'ja-JP',text:'今日はいい天気ですね。'}]};
 const json=JSON.stringify(script);
 page.scriptImportFile.files=[{size:json.length,text:async()=>json}];
 await page.scriptImportFile.onchange();
 assert.equal(page.scriptImportJson.value,json);
 page.setMode('import-network-once');
 await page.scriptImportForm.onsubmit({preventDefault(){}});
 assert.equal(page.scriptImportStatus.textContent,'offline');
 assert.equal(page.authoringPanel.open,true);
 const firstKey=page.importRequests[0].idempotency_key;
 assert.match(firstKey,/^ui_[a-f0-9]{32}$/);
 await page.scriptImportForm.onsubmit({preventDefault(){}});
 assert.equal(page.importRequests.length,2);
 assert.equal(page.importRequests[1].idempotency_key,firstKey);
 assert.deepEqual(page.importRequests[1].script,script);
 assert.equal(page.location.hash,'created-episode');
 assert.equal(page.authoringPanel.open,false);
 assert.equal(page.scriptImportJson.value,'');
 assert.equal(page.scriptImportStatus.textContent,'');
});

test('permanent delete requires an explicit danger dialog and clears episode playback state',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');page.listen();
 const menu=episodeMenu(page.card()),section=menu.children[1].children[1],trigger=section.children[0],dialog=section.children[1];
 assert.equal(menu.children[0].attributes['aria-label'],'Действия с уроком');
 assert.equal(page.deletions.length,0);assert.match(dialog.children[0].textContent,/навсегда/);assert.match(dialog.children[0].textContent,/аудио/);
 trigger.onclick();assert.equal(dialog.open,true);dialog.children[2].children[0].onclick();assert.equal(page.deletions.length,0);
 trigger.onclick();await dialog.children[2].children[1].onclick();
 assert.equal(page.deletions.length,1);assert.equal(page.deletions[0].expected_title,'Episode A');
 assert.equal(page.location.hash,'');assert.equal(page.audio.src,'');assert.equal(page.audio.paused,true);
 assert.equal(page.values.get('hibiki.playbackPositions'),'{}');
});

test('delete dialog handles Escape and stays open while deletion is in flight',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');
 const section=episodeMenu(page.card()).children[1].children[1],trigger=section.children[0],dialog=section.children[1];
 const escape=()=>{let prevented=false;dialog.emit('keydown',{key:'Escape',preventDefault:()=>{prevented=true}});assert.equal(prevented,true)};
 trigger.onclick();escape();assert.equal(dialog.open,false);
 trigger.onclick();let prevented=false;dialog.emit('cancel',{preventDefault:()=>{prevented=true}});
 assert.equal(prevented,true);assert.equal(dialog.open,false);
 page.setMode('delete-deferred-success');trigger.onclick();
 const pending=dialog.children[2].children[1].onclick();
 escape();assert.equal(dialog.open,true);
 page.releasePending();await pending;assert.equal(dialog.open,false);
});

test('failed cleanup is explicit, stops playback and offers retry without claiming success',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');page.listen();
 const section=episodeMenu(page.card()).children[1].children[1],trigger=section.children[0],dialog=section.children[1];
 page.setMode('delete-pending');trigger.onclick();await dialog.children[2].children[1].onclick();
 assert.equal(page.location.hash,'#a');assert.equal(page.audio.paused,true);
 assert.equal(page.audio.src,'');
 const pending=page.card();assert.match(pending.children[1].textContent,/Повторите действие/);
 assert.equal(pending.children[2].children[0].textContent,'Повторить удаление');
 assert.equal(page.deletions.length,1);
 page.setMode('ok');const retry=pending.children[2].children[0],retryDialog=pending.children[2].children[1];
 retry.onclick();await retryDialog.children[2].children[1].onclick();
 assert.equal(page.location.hash,'');assert.equal(page.deletions.length,2);
});

for(const mode of ['delete-invalid-json','delete-invalid-id','delete-invalid-deleted','delete-empty']){
 test(`malformed successful deletion response (${mode}) is uncertain, not success`,async()=>{
  const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');page.listen();
  const dialog=episodeMenu(page.card()).children[1].children[1].children[1];
  page.setMode(mode);dialog.showModal();await dialog.children[2].children[1].onclick();
  assert.equal(page.location.hash,'#a');assert.equal(page.audio.paused,false);
  assert.equal(page.values.has('hibiki.episodeDeleted'),false);
  assert.match(dialog.children[1].textContent,/Не удалось подтвердить результат удаления/);
 });
}

for(const mode of ['delete-deferred-success','delete-deferred-pending']){
 test(`${mode} clears only deleted episode state after navigation and notifies other tabs`,async()=>{
  const shared={values:new Map(),windows:[],signals:0};
  const page=await globalPlayerPage(shared),other=await globalPlayerPage(shared),unrelated=await globalPlayerPage(shared);
  page.episodes.a.metadataWritable=true;await page.navigate('#a');await other.navigate('#a');
  await unrelated.navigate('#b');unrelated.listen();
  other.listen();page.listen();
  page.audio.emit('loadedmetadata');page.audio.currentTime=2;page.audio.emit('timeupdate');
  const dialog=episodeMenu(page.card()).children[1].children[1].children[1];
  page.setMode(mode);dialog.showModal();const deleting=dialog.children[2].children[1].onclick();
  await page.navigate('#b');page.listen();page.audio.emit('loadedmetadata');page.audio.currentTime=3;page.audio.emit('timeupdate');
  page.releasePending();await deleting;
  assert.equal(page.location.hash,'#b');assert.equal(page.audio.src,'/b');assert.equal(page.audio.paused,false);
  const positions=JSON.parse(page.values.get('hibiki.playbackPositions'));
  assert.equal(Object.hasOwn(positions,'a'),false);
  assert.equal(Object.hasOwn(positions,'b'),true);
  assert.equal(other.audio.paused,true);assert.equal(other.audio.src,'');
  assert.equal(unrelated.location.hash,'#b');assert.equal(unrelated.audio.src,'/b');assert.equal(unrelated.audio.paused,false);
  const signal=JSON.parse(page.values.get('hibiki.episodeDeleted'));
  assert.equal(signal.id,'a');assert.equal(signal.pending,mode==='delete-deferred-pending');
  if(mode==='delete-deferred-success')assert.equal(other.location.hash,'');
  else{assert.equal(other.location.hash,'#a');await new Promise(resolve=>setImmediate(resolve));assert.equal(other.card().children[0].textContent,'Удаление не завершено')}
 });
}

test('local read-only mode previews the deletion warning but disables confirmation',async()=>{
 const page=await globalPlayerPage();await page.navigate('#a');
 const section=episodeMenu(page.card()).children[1].children[1],trigger=section.children[0],dialog=section.children[1];
 assert.equal(dialog.children[2].children[1].disabled,true);
 assert.match(dialog.attributes['aria-description'],/Удаление недоступно/);
 trigger.onclick();
 assert.equal(dialog.children[1].textContent,undefined);
 dialog.children[2].children[1].onclick();
 assert.equal(page.deletions.length,0);
});

test('episode title menu opens the editor and dismisses outside or with Escape',async()=>{
 const page=await globalPlayerPage();await page.navigate('#a');
 const heading=page.card().children[0],menu=episodeMenu(page.card()),summary=menu.children[0],edit=menu.children[1].children[0];
 const editor=page.card().children.find(child=>child.className==='authoring-panel episode-editor');
 assert.equal(heading.children[0].textContent,'Episode A');assert.notEqual(editor.open,true);
 menu.open=true;edit.onclick();
 assert.equal(menu.open,false);assert.equal(editor.open,true);assert.equal(editor.children[1].children[0].children[0].focused,true);
 editor.children[1].children[3].children[1].onclick();
 assert.equal(editor.open,false);assert.equal(summary.focused,true);
 menu.open=true;page.window.emit('pointerdown',{target:page.host});assert.equal(menu.open,false);
 menu.open=true;let prevented=false;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(menu.open,false);assert.equal(prevented,true);assert.equal(summary.focused,true);
});

test('editor Cancel confirms before discarding changes',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');
 const card=page.card(),menu=episodeMenu(card),panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),form=panel.children[1];
 menu.children[1].children[0].onclick();
 const input=form.children[0].children[0],cancel=form.children[3].children[1];input.value='Unsaved title';
 page.window.confirm=()=>false;cancel.onclick();
 assert.equal(panel.open,true);assert.equal(input.value,'Unsaved title');
 page.window.confirm=()=>true;cancel.onclick();
 assert.equal(panel.open,false);assert.equal(input.value,'Episode A');
});

for(const [status,writable,hasScript,editable] of [
 ['draft',true,true,true],['failed',true,true,true],['ready',true,true,false],
 ['queued',true,true,false],['running',true,true,false],['draft',false,true,false],['draft',true,false,false]
])test(`script editing visibility for ${status}, writable=${writable}, script=${hasScript}`,async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:writable,status,script:hasScript?{version:1,title:'Draft',categories:[],utterances:[]}:null});
 await page.navigate('#a');
 const card=page.card(),form=card.children.find(child=>child.className==='authoring-panel episode-editor').children[1];
 assert.equal(form.children.some(child=>child.children?.[0]?.className==='script-json'),editable);
 assert.equal(episodeMenu(card).children[1].children.some(child=>child.textContent==='Изменить сценарий'),false);
});

for(const kind of ['metadata','script','both'])test(`unified episode editor saves ${kind} changes`,async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:true,status:'draft',script_token:'original-token',script:{version:1,title:'Draft',categories:[],utterances:[]}});
 await page.navigate('#a');
 const card=page.card(),form=card.children.find(child=>child.className==='authoring-panel episode-editor').children[1];
 episodeMenu(card).children[1].children[0].onclick();
 if(kind!=='script')form.children[0].children[0].value='Updated title';
 if(kind!=='metadata')form.children[3].children[0].value=JSON.stringify({...page.episodes.a.script,title:'Updated script'});
 await form.onsubmit({preventDefault(){}});
 assert.equal(page.writes.length,kind==='script'?0:1);
 assert.equal(page.scriptWrites.length,kind==='metadata'?0:1);
 if(kind!=='metadata')assert.equal(page.scriptWrites[0].expected_script_token,'original-token');
});

test('invalid script JSON prevents metadata writes',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:true,status:'draft',script_token:'original-token',script:{version:1,title:'Draft',categories:[],utterances:[]}});
 await page.navigate('#a');
 const card=page.card(),form=card.children.find(child=>child.className==='authoring-panel episode-editor').children[1];
 episodeMenu(card).children[1].children[0].onclick();
 form.children[0].children[0].value='Updated title';form.children[3].children[0].value='{';
 await form.onsubmit({preventDefault(){}});
 assert.equal(page.writes.length,0);assert.equal(page.scriptWrites.length,0);
 assert.match(form.children[5].textContent,/синтаксис JSON/);
});

test('partial save preserves the script and retries without rewriting normalized metadata',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:true,status:'draft',script_token:'original-token',script:{version:1,title:'Draft',categories:[],utterances:[]}});
 await page.navigate('#a');
 const card=page.card(),panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),form=panel.children[1];
 episodeMenu(card).children[1].children[0].onclick();
 form.children[0].children[0].value='  Updated title  ';
 const editedScript=JSON.stringify({...page.episodes.a.script,title:'Updated script'});
 form.children[3].children[0].value=editedScript;page.setMode('script-conflict');
 await form.onsubmit({preventDefault(){}});
 assert.equal(panel.open,true);assert.equal(form.children[0].children[0].value,'Updated title');
 assert.equal(form.children[3].children[0].value,editedScript);
 assert.match(form.children[5].textContent,/Данные урока сохранены.*Сценарий изменился/);
 page.setMode('ok');await form.onsubmit({preventDefault(){}});
 assert.equal(page.writes.length,1);assert.equal(page.scriptWrites.length,2);
 assert.equal(page.scriptWrites[1].expected_script_token,'original-token');
});

for(const field of ['title','description','categories','script'])test(`Escape protects unsaved episode ${field} edits`,async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:true,status:'draft',script:{version:1,title:'Draft',categories:[],utterances:[]}});
 await page.navigate('#a');
 const card=page.card(),menu=episodeMenu(card),summary=menu.children[0];
 const script=field==='script',action=menu.children[1].children[0];
 const panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),form=panel.children[1];
 const input=form.children[script?3:['title','description','categories'].indexOf(field)].children[0];
 const original=input.value;
 let confirmations=0,prevented=false;
 page.window.confirm=()=>{confirmations++;return false};
 action.onclick();input.value+=' changed';
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(confirmations,1);assert.equal(panel.open,true);
 assert.equal(input.value,original+' changed');
 page.window.confirm=()=>{confirmations++;return true};
 page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 assert.equal(panel.open,false);assert.equal(summary.focused,true);assert.equal(confirmations,2);
 action.onclick();assert.equal(input.value,original+' changed');
 input.value=original;
 page.window.confirm=()=>{throw Error('An unchanged editor should not need confirmation')};
 page.window.emit('keydown',{key:'Escape',preventDefault(){}});
 assert.equal(panel.open,false);
});

test('Escape does not consume an open delete dialog Escape',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{metadataWritable:true,status:'draft',script:{version:1,title:'Draft',categories:[],utterances:[]}});
 await page.navigate('#a');
 const menu=episodeMenu(page.card());
 menu.open=true;menu.querySelector=selector=>selector==='dialog[open]'?{}:null;
 let prevented=false;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(prevented,false);assert.equal(menu.open,true);
});

test('Escape leaves the episode editor open while a save is in flight',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');
 const card=page.card(),menu=episodeMenu(card),panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),form=panel.children[1];
 menu.children[1].children[0].onclick();form.children[0].children[0].value='Unsaved title';
 page.window.confirm=()=>{throw Error('Saving should not prompt or close the editor')};
 page.setMode('patch-deferred');const saving=form.onsubmit({preventDefault(){}});
 let prevented=false;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(panel.open,true);
 page.releasePending();await saving;
 assert.match(form.children[4].textContent,/Урок изменился/);assert.equal(panel.open,true);
});

test('editor handles Escape before a later window listener can consume it',async()=>{
 const page=await globalPlayerPage();page.episodes.a.metadataWritable=true;await page.navigate('#a');
 const card=page.card(),menu=episodeMenu(card),panel=card.children.find(child=>child.className==='authoring-panel episode-editor'),input=panel.children[1].children[0].children[0];
 menu.children[1].children[0].onclick();input.value='Unsaved title';
 let confirmations=0;
 page.window.confirm=()=>{confirmations++;return false};
 const event={key:'Escape',defaultPrevented:false,preventDefault(){event.defaultPrevented=true}};
 panel.emit('keydown',event);
 page.window.emit('keydown',event);
 assert.equal(confirmations,1);assert.equal(panel.open,true);
});

test('library retains a visually hidden heading and its episode controls',async()=>{
 const page=await globalPlayerPage();
 await page.navigate('');
 const heading=page.host.children[0];
 assert.equal(page.host.className,'');
 assert.equal(heading.tag,'h2');
 assert.equal(heading.textContent,'Моя библиотека');
 assert.equal(heading.className,'visually-hidden');
 assert.equal(page.host.children[1].children[0].children[0].type,'search');
 assert.equal(page.host.children[2].className,'card library-panel');
 assert.equal(page.host.children[2].children.filter(child=>child.className==='library-row').length,2);
 await page.navigate('#a');
 assert.equal(page.host.className,'');
});

test('load more appends filtered pages, preserves rows on failure, and stops at the last page',async()=>{
 const page=await globalPlayerPage();
 delete page.episodes.b;
 page.episodes.a.categories=['Grammar'];
 for(let index=0;index<100;index++)page.episodes['extra'+index]={...page.episodes.a,id:'extra'+index,title:'Episode '+index};
 await page.navigate('');
 const search=page.host.children[1].children[0].children[0],[category,sort]=page.host.children[1].children[1].children;
 search.value='Episode';
 category.children[1].children[1].children[0].checked=true;category.children[1].children[1].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 sort.children[1].children[2].children[0].checked=true;sort.children[1].children[2].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 const results=page.host.children[2],paging=page.host.children[3],[more,notice]=paging.children,first=results.children[0];
 assert.equal(results.children.length,50);assert.equal(paging.hidden,false);
 page.setMode('network');await more.onclick();
 assert.equal(results.children.length,50);assert.equal(results.children[0],first);
 assert.match(notice.textContent,/offline/);assert.equal(more.disabled,false);
 page.setMode('ok');await more.onclick();
 assert.match(page.requests.at(-1),/search=Episode&category=Grammar&sort=title&offset=50/);
 assert.equal(results.children.length,100);assert.equal(results.children[0],first);assert.equal(notice.textContent,'');
 assert.equal(results.children[50].children[0].focused,true);
 await more.onclick();
 assert.equal(results.children.length,101);assert.equal(paging.hidden,true);
 assert.equal(new Set(results.children.map(row=>row.children[0].children[0].textContent)).size,101);
});

test('pending extra pages cannot duplicate requests or return after navigation, filtering or sign-out',async()=>{
 for(const action of ['navigation','search','category','sort','sign-out']){
  const page=await globalPlayerPage();
  for(let index=0;index<55;index++)page.episodes['extra'+index]={...page.episodes.a,id:'extra'+index};
  await page.navigate('');
  const results=page.host.children[2],more=page.host.children[3].children[0];
  page.setMode('deferred');
  const pending=more.onclick(),release=page.takePending(),count=page.requests.length;
  await more.onclick();assert.equal(page.requests.length,count);
  page.setMode('ok');
  if(action==='navigation')await page.navigate('#b');
  if(action==='search'){const search=page.host.children[1].children[0].children[0];search.value='missing';search.oninput()}
  if(action==='category'||action==='sort'){
   const menu=page.host.children[1].children[1].children[action==='category'?0:1];
   const input=menu.children[1].children[action==='category'?0:1].children[0];
   input.checked=true;input.onchange();
   await new Promise(resolve=>setImmediate(resolve));
  }
  if(action==='sign-out')page.window.emit('storage',{key:'hibiki.signOutSignal',newValue:'signed-out'});
  release();await pending;
  if(action==='navigation')assert.equal(page.card().children[0].children[0].textContent,'Episode B');
  else if(action==='sign-out')assert.match(page.host.children[0].textContent,/Вход завершён/);
  else assert.equal(results.children.length,50);
 }
});

test('typing a new query invalidates an older response before the debounce fires',async()=>{
 const page=await globalPlayerPage();
 await page.navigate('');
 const search=page.host.children[1].children[0].children[0],results=page.host.children[2];
 page.setMode('deferred');
 search.value='old';search.oninput();page.searchTimers.shift()();
 search.value='new';search.oninput();
 page.releasePending();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(results.children[0].textContent,'Загрузка…');
 assert.equal(results.attributes['aria-busy'],'true');
 page.setMode('ok');page.searchTimers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(results.children[0].textContent,'Ничего не найдено.');
 assert.equal(results.attributes['aria-busy'],'false');
});

test('library search queries titles and descriptions while preserving its query',async()=>{
 const page=await globalPlayerPage();
 await page.navigate('');
 const search=page.host.children[1].children[0].children[0];
 search.value='episode a';
 search.oninput();
 assert.equal(page.searchTimers.length,1);
 page.searchTimers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(page.requests.at(-1),/search=episode%20a/);
 assert.equal(search.value,'episode a');
 assert.deepEqual(page.host.children[2].children.map(row=>row.children[0].children[0].textContent),['Episode A']);
 search.value='missing';
 search.oninput();
 page.searchTimers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.host.children[2].children[0].textContent,'Ничего не найдено.');
});

test('search clear refreshes immediately, keeps other filters, and rejects stale results',async()=>{
 const page=await globalPlayerPage();page.episodes.a.categories=['Grammar'];await page.navigate('');
 const [wrap,actions]=page.host.children[1].children,[search,clear]=wrap.children,category=actions.children[0];
 assert.equal(clear.hidden,true);assert.equal(clear.attributes['aria-label'],'Очистить поиск');
 category.children[1].children[1].children[0].checked=true;category.children[1].children[1].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 page.setMode('deferred');search.value='missing';search.oninput();assert.equal(clear.hidden,false);page.searchTimers.shift()();
 const release=page.takePending();page.setMode('ok');clear.onclick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(search.value,'');assert.equal(clear.hidden,true);assert.equal(search.focused,true);
 assert.match(page.requests.at(-1),/category=Grammar/);assert.doesNotMatch(page.requests.at(-1),/search=/);
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(page.host.children[2].children.map(row=>row.children[0].children[0].textContent),['Episode A']);
 search.value='abc';search.oninput();actions.children[2].onclick();assert.equal(clear.hidden,true);
});

test('category filter combines with search and keeps all categories available with no matches',async()=>{
 const page=await globalPlayerPage();
 page.episodes.a.categories=['Grammar'];page.episodes.b.categories=['Vocabulary'];
 page.episodes.b.description='Practice grammar';
 page.listen();page.audio.emit('loadedmetadata');
 await page.navigate('');
 const [searchWrap,actions]=page.host.children[1].children,search=searchWrap.children[0],results=page.host.children[2];
 const category=actions.children[0],summary=category.children[0],options=category.children[1];
 assert.deepEqual(options.children.map(label=>label.children[0].value),['','Grammar','Vocabulary']);
 options.children[2].children[0].checked=true;options.children[2].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(summary.children[1].textContent,'Категории');
 assert.equal(summary.attributes['data-active'],'true');
 assert.equal(summary.attributes['aria-label'],'Категория: Vocabulary');
 assert.match(page.requests.at(-1),/category=Vocabulary/);
 assert.deepEqual(results.children.map(row=>row.children[0].children[0].textContent),['Episode B']);
 search.value='Episode A';search.oninput();page.searchTimers.shift()();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(page.requests.at(-1),/search=Episode%20A&category=Vocabulary/);
 assert.equal(results.children[0].textContent,'Ничего не найдено.');
 assert.deepEqual(options.children.map(label=>label.children[0].value),['','Grammar','Vocabulary']);
 options.children[0].children[0].checked=true;options.children[0].children[0].onchange();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(results.children[0].children[0].children[0].textContent,'Episode A');
 await page.navigate('#b');await page.navigate('');
 assert.equal(search.value,'Episode A');assert.equal(summary.children[0].textContent,'Все категории');
 assert.equal(page.audio.src,'');assert.equal(page.audio.paused,true);
});

test('filter reset clears both filters and pending search while library audio stays stopped',async()=>{
 const page=await globalPlayerPage();page.episodes.a.categories=['Grammar'];page.listen();page.audio.emit('loadedmetadata');
 await page.navigate('');
 const [searchWrap,actions]=page.host.children[1].children,search=searchWrap.children[0],[category,sort,reset]=actions.children,options=category.children[1];
 sort.children[1].children[1].children[0].checked=true;sort.children[1].children[1].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 options.children[1].children[0].checked=true;options.children[1].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 search.value='missing';search.oninput();
 reset.onclick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(search.value,'');
 assert.equal(category.children[0].children[0].textContent,'Все категории');
 assert.equal(category.children[0].attributes['data-active'],'false');
 assert.equal(category.children[0].attributes['aria-label'],'Категория: Все категории');
 assert.equal(sort.children[0].children[0].textContent,'Сначала новые');
 assert.equal(sort.children[0].children[1].textContent,'Новые');
 assert.equal(reset.attributes['aria-label'],'Сбросить фильтры и сортировку');
 assert.equal(options.children[0].children[0].checked,true);
 assert.equal(page.requests.at(-1),'/api/library');
 assert.equal(page.host.children[2].children.length,2);
 assert.equal(page.audio.src,'');assert.equal(page.audio.paused,true);
});

test('category menu closes outside and on Escape without consuming outside actions',async()=>{
 const page=await globalPlayerPage();await page.navigate('');
 const category=page.host.children[1].children[1].children[0],summary=category.children[0];
 category.open=true;page.window.emit('pointerdown',{target:category.children[1]});assert.equal(category.open,true);
 category.open=true;page.window.emit('pointerdown',{target:page.host.children[2]});assert.equal(category.open,false);
 let prevented=false;category.open=true;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(category.open,false);assert.equal(prevented,true);assert.equal(summary.focused,true);
});

test('sorting combines with filters, survives navigation, and dismisses its menu',async()=>{
 const page=await globalPlayerPage();page.episodes.a.categories=['Grammar'];await page.navigate('');
 const [searchWrap,actions]=page.host.children[1].children,search=searchWrap.children[0],[category,sort]=actions.children;
 category.children[1].children[1].children[0].checked=true;category.children[1].children[1].children[0].onchange();
 await new Promise(resolve=>setImmediate(resolve));
 search.value='Episode';search.oninput();
 const title=sort.children[1].children[2].children[0];title.checked=true;title.onchange();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(page.requests.at(-1),/search=Episode&category=Grammar&sort=title/);
 assert.equal(sort.children[0].children[0].textContent,'По названию');
 assert.equal(sort.children[0].children[1].textContent,'По названию');
 assert.equal(sort.children[0].attributes['aria-label'],'Порядок уроков: По названию');
 await page.navigate('#b');await page.navigate('');
 assert.match(page.requests.at(-1),/sort=title/);
 sort.open=true;page.window.emit('pointerdown',{target:category});assert.equal(sort.open,false);
 sort.open=true;let prevented=false;
 page.window.emit('keydown',{key:'Escape',preventDefault(){prevented=true}});
 assert.equal(sort.open,false);assert.equal(prevented,true);assert.equal(sort.children[0].focused,true);
});

test('compact library rows retain status and navigation without category pills',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{generated_at:'2026-12-08T09:04:00Z',duration_ms:66550,categories:['Grammar']});
 Object.assign(page.episodes.b,{status:'running',generated_at:null,duration_ms:null,created_at:'2026-12-07T08:03:00Z',categories:['Vocabulary']});
 await page.navigate('');
 const [ready,running]=page.host.children[2].children.map(row=>row.children[0]);
 assert.equal(ready.children[0].textContent,'Episode A');
 assert.equal(ready.children[1].textContent,`${formatGeneratedAt(page.episodes.a.generated_at)} · 1:07`);
 assert.match(ready.children[1].textContent,/\d{1,2}:\d{2}/);
 assert.equal(ready.children.length,2);
 assert.equal(running.children[1].textContent,`${formatGeneratedAt(page.episodes.b.created_at)} · Озвучивается`);
 assert.equal(running.children.some(child=>child.className==='tag'),false);
 ready.onclick();
 assert.equal(page.location.hash,'a');
 await page.navigate('#a');
 assert.equal(page.card().children[0].children[0].textContent,'Episode A');
});

test('failed library episode without audio shows creation date and error together',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.b,{status:'failed',generated_at:null,duration_ms:null,created_at:'2026-12-07T08:03:00Z'});
 await page.navigate('');
 const failed=page.host.children[2].children[1].children[0];
 assert.equal(failed.children[1].textContent,`${formatGeneratedAt(page.episodes.b.created_at)} · Ошибка озвучивания`);
 assert.equal(failed.children.length,2);
});

test('playable episode header shows categories as separate chips without completed progress',async()=>{
 const page=await globalPlayerPage();
 Object.assign(page.episodes.a,{categories:['Grammar','Lesson 26'],description:'Description',
  render_progress:{job_id:'attempt',status:'ready',stage:'ready',progress_version:1}});
 await page.navigate('#a');
 const card=page.card();
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/<a href="#" aria-label="Hibiki · 響き — библиотека">Hibiki · 響き<\/a>/);
 assert.equal(page.host.children.length,1);
 assert.equal(card.children.find(child=>child.className==='episode-description').textContent,'Description');
 const categories=card.children.find(child=>child.className==='episode-categories');
 assert.equal(categories.tag,'ul');
 assert.equal(categories.getAttribute('aria-label'),'Категории');
 assert.deepEqual(categories.children.map(child=>[child.tag,child.className,child.textContent]),[
  ['li','tag','Grammar'],['li','tag','Lesson 26']
 ]);
 assert.doesNotMatch(card.children.find(child=>child.className==='meta')?.textContent??'',/Grammar|Lesson 26/);
 assert.equal(card.children.some(child=>child.className==='render-progress'),false);
 page.episodes.a.categories=[];await page.navigate('#a');
 assert.equal(page.card().children.some(child=>child.className==='episode-categories'),false);
});

test('episode navigation stops playback and prepares each lesson paused at its saved position',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost}=page;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 await page.navigate('');
 assert.equal(audio.paused,true);
 assert.equal(audio.src,'');
 assert.equal(playerHost.hidden,true);
 await page.navigate('#b');
 assert.equal(audio.src,'/b');
 assert.equal(playerHost.children[0].textContent,'Episode B');
 assert.equal(audio.paused,true);
 page.listen();audio.emit('loadedmetadata');
 assert.equal(audio.src,'/b');
 assert.equal(audio.paused,false);
 assert.equal(playerHost.children[0].textContent,'Episode B');
 audio.currentTime=4;audio.emit('timeupdate');
 await page.navigate('#a');
 assert.equal(audio.src,'/a');
 assert.equal(audio.paused,true);
 page.listen();audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,2);
 await page.navigate('#b');
 const transcript=page.card().children.find(child=>child.className==='transcript');
 const plays=audio.playCalls;
 transcript.children[1].children[1].emit('click');
 assert.equal(audio.src,'/b');
 assert.equal(audio.playCalls,plays+1);
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,1.6);
 assert.equal(audio.playCalls,plays+1);
 await page.navigate('#a');await page.navigate('#b');
 assert.equal(playerHost.children.filter(child=>child.tag==='audio').length,1);
 assert.equal(playerHost.children.find(child=>child.tag==='audio'),audio);
 assert.equal(page.card().children.some(child=>child.textContent==='Слушать этот урок'&&!child.hidden),false);
});

test('library play resumes partial episodes, row navigation stays paused, and completion clears progress',async()=>{
 const page=await globalPlayerPage(),{audio}=page;
 page.episodes.a.duration_ms=5000;page.episodes.b.duration_ms=5000;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 await page.navigate('');
 let row=page.host.children[2].children[0];
 assert.match(row.children[1].getAttribute('aria-label'),/^Продолжить:/);
 assert.equal(row.children[2].getAttribute('aria-valuenow'),'2');
 assert.equal(row.children[2].children[0].style.width,'40%');
 assert.equal(row.children[0].tag,'button');assert.equal(row.children[1].tag,'button');
 row.children[1].onclick();await page.navigate('#a');audio.emit('loadedmetadata');
 assert.equal(audio.paused,false);assert.equal(audio.currentTime,2);
 page.window.emit('pagehide');assert.equal(audio.paused,false);
 audio.ended=true;audio.currentTime=5;audio.emit('ended');
 await page.navigate('');
 row=page.host.children[2].children[0];
 assert.equal(row.children.some(child=>child.className==='episode-progress'),false);
 assert.match(row.children[1].getAttribute('aria-label'),/^Слушать:/);
 row.children[0].onclick();await page.navigate('#a');audio.ended=false;audio.emit('loadedmetadata');
 assert.equal(audio.paused,true);assert.equal(audio.currentTime,0);
});

test('episode progress persists and pending library play cannot leak across navigation',async()=>{
 const page=await globalPlayerPage(),{audio}=page;
 page.episodes.a.duration_ms=5000;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 await page.navigate('');
 await page.navigate('');
 const row=page.host.children[2].children[0];
 assert.equal(row.children.some(child=>child.className==='episode-progress'),true);
 row.children[1].onclick();page.setMode('deferred');await page.navigate('#a');
 const release=page.takePending();page.setMode('ok');await page.navigate('#b');
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(audio.src,'/b');assert.equal(audio.paused,true);
 await page.navigate('#a');audio.emit('loadedmetadata');assert.equal(audio.currentTime,2);assert.equal(audio.paused,true);
});

test('reading controls match the prepared lesson and disappear on the library',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost,window}=page;
 page.episodes.a.script.utterances[0].readingAnnotations=[{start:0,end:3,surface:'日本語',kana:'にほんご'}];
 await page.navigate('#a');
 const controls=playerHost.children.find(child=>child.className==='player-controls');
 const [seek,actions,menu,followLabel]=controls.children;
 const follow=followLabel.children[0],settings=menu.children[1],speed=settings.children[0],furigana=settings.children[1];
 assert.equal(playerHost.hidden,false);
 assert.equal(seek.hidden,false);assert.equal(actions.hidden,false);
 assert.equal(speed.hidden,false);assert.equal(furigana.hidden,false);
 assert.equal(follow.getAttribute('role'),'switch');
 assert.equal(follow.getAttribute('aria-label'),'Автопрокрутка');
 assert.equal(followLabel.children[2].getAttribute('aria-hidden'),'true');
 assert.equal(furigana.children[0].getAttribute('role'),'switch');
 const speedSelect=speed.children[0];
 speedSelect.value='1.5';speedSelect.onchange();
 assert.equal(audio.playbackRate,1.5);
 assert.equal(audio.src,'/a');
 page.listen();audio.emit('loadedmetadata');
 assert.equal(follow.disabled,false);assert.equal(follow.checked,true);
 assert.equal(speed.hidden,false);
 window.emit('wheel');
 assert.equal(follow.checked,false);
 follow.checked=true;follow.emit('change');
 assert.equal(follow.checked,true);
 await page.navigate('#b');
 assert.equal(audio.src,'/b');assert.equal(audio.paused,true);
 assert.equal(furigana.hidden,true);
 await page.navigate('');
 assert.equal(playerHost.hidden,true);assert.equal(followLabel.hidden,true);
 assert.equal(speed.hidden,true);
});

test('settings menu closes on an outside pointer without blocking the action',async()=>{
 const page=await globalPlayerPage(),{playerHost,window}=page;
 const menu=playerHost.children.find(child=>child.className==='player-controls').children[2];
 const settings=menu.children[1],speed=settings.children[0].children[0];
 menu.open=true;
 window.emit('pointerdown',{target:speed});
 assert.equal(menu.open,true);
 let prevented=false;
 window.emit('pointerdown',{target:page.card(),preventDefault(){prevented=true}});
 assert.equal(menu.open,false);
 assert.equal(prevented,false);
 menu.open=true;
 window.emit('pointerdown',{target:menu.children[0]});
 assert.equal(menu.open,true);
});

test('player dock controls seek and playback without stealing keys from interactive elements',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost,window}=page;
 page.listen();audio.emit('loadedmetadata');
 const controls=playerHost.children.find(child=>child.className==='player-controls');
 const [elapsed,seek,duration]=controls.children[0].children;
 const [back,play,forward]=controls.children[1].children;
 assert.equal(playerHost.hidden,false);
 assert.equal(playerHost.children[0].getAttribute('href'),'#a');
 assert.equal(play.getAttribute('aria-label'),'Пауза');
 assert.equal(play.getAttribute('data-playing'),'true');
 assert.equal(back.getAttribute('aria-label'),'Назад на 15 секунд');
 assert.equal(forward.getAttribute('aria-label'),'Вперёд на 15 секунд');
 assert.equal(seek.disabled,false);
 assert.equal(duration.textContent,'0:05');
 audio.currentTime=2;audio.emit('timeupdate');
 assert.equal(elapsed.textContent,'0:02');
 assert.equal(seek.getAttribute('aria-valuetext'),'0:02 из 0:05');
 seek.value='3';seek.oninput();
 assert.equal(audio.currentTime,3);
 forward.onclick();assert.equal(audio.currentTime,5);
 back.onclick();assert.equal(audio.currentTime,0);
 play.onclick();assert.equal(audio.paused,true);
 assert.equal(play.getAttribute('aria-label'),'Воспроизвести');
 assert.equal(play.getAttribute('data-playing'),'false');
 let prevented=false;
 window.emit('keydown',{key:' ',target:{tagName:'BODY'},preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(audio.paused,false);
 prevented=false;
 window.emit('keydown',{key:'ArrowRight',target:{tagName:'INPUT'},preventDefault(){prevented=true}});
 assert.equal(prevented,false);assert.equal(audio.currentTime,0);
 window.emit('keydown',{key:'ArrowRight',target:{tagName:'BODY'},preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(audio.currentTime,5);
 await page.navigate('');
 assert.equal(playerHost.hidden,true);
 assert.equal(audio.paused,true);
});

test('playback errors clear on confirmed playback without hiding storage warnings',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost}=page;
 audio.play=()=>Promise.reject(Object.assign(new Error('blocked'),{name:'NotAllowedError'}));
 page.listen();
 await new Promise(resolve=>setImmediate(resolve));
 const notice=playerHost.children.find(child=>child.tag==='p');
 assert.match(notice.textContent,/браузер/i);
 assert.equal(page.card().children.find(child=>child.textContent==='Обновить урок').hidden,true);
 audio.emit('playing');
 assert.match(notice.textContent,/браузер/i);
 audio.paused=false;audio.emit('playing');
 assert.equal(notice.textContent,'');
 assert.equal(page.card().children.some(child=>child.textContent==='Слушать этот урок'),false);
 const storageNotice=playerHost.children.filter(child=>child.tag==='p')[1];
 page.window.localStorage.setItem=()=>{throw Error('storage blocked')};
 const speed=playerHost.children.find(child=>child.className==='player-controls').children[2].children[1].children[0].children[0];
 speed.value='1.5';speed.onchange();
 assert.match(storageNotice.textContent,/сохранить настройки/);
 audio.paused=true;audio.play=()=>Promise.reject(Error('failed'));
 playerHost.children.find(child=>child.className==='player-controls').children[1].children[1].onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(notice.textContent,/Не удалось воспроизвести/);
 assert.match(storageNotice.textContent,/сохранить настройки/);
 audio.paused=false;audio.emit('playing');
 assert.equal(notice.textContent,'');
 assert.match(storageNotice.textContent,/сохранить настройки/);
});

test('an earlier play rejection cannot override newer playback, pause or a source switch',async()=>{
 for(const action of ['play','playing','pause','switch']){
  const page=await globalPlayerPage(),{audio,playerHost}=page;
  let rejectFirst;
  audio.play=()=>new Promise((resolve,reject)=>{rejectFirst=reject});
  page.listen();
  const rejectOld=rejectFirst;
  const controls=playerHost.children.find(child=>child.className==='player-controls');
  const play=controls.children[1].children[1];
  if(action==='play'){audio.play=()=>Promise.resolve();play.onclick()}
  else if(action==='playing'){audio.paused=false;audio.emit('playing')}
  else if(action==='pause'){audio.paused=false;play.onclick()}
  else{await page.navigate('#b');audio.play=()=>Promise.resolve();page.listen()}
  rejectOld(Object.assign(new Error('interrupted'),{name:'AbortError'}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(playerHost.children.find(child=>child.tag==='p').textContent??'','');
 }
});

test('a current interrupted play request remains visible as a failure',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost}=page;
 audio.play=()=>Promise.reject(Object.assign(new Error('interrupted'),{name:'AbortError'}));
 page.listen();
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(playerHost.children.find(child=>child.tag==='p').textContent,/Не удалось воспроизвести/);
});

test('transcript playback reports real failures and clears them after playback starts',async()=>{
 const page=await globalPlayerPage(),{audio}=page;
 page.listen();audio.emit('loadedmetadata');
 const transcript=page.card().children.find(child=>child.className==='transcript');
 const playbackNotice=page.playerHost.children.find(child=>child.tag==='p');
 audio.play=()=>Promise.reject(Object.assign(new Error('blocked'),{name:'NotAllowedError'}));
 transcript.children[1].children[0].emit('click');
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(playbackNotice.textContent,/браузер/i);
 audio.emit('loadedmetadata');
 assert.match(playbackNotice.textContent,/браузер/i);
 audio.emit('playing');
 assert.equal(playbackNotice.textContent,'');
});

test('invalid playable identity is reported even before a global player is active',async()=>{
 const page=await globalPlayerPage();
 page.episodes.b.audio_sha256=null;
 await page.navigate('#b');
 page.listen();
 const notice=page.card().children.find(child=>child.getAttribute?.('role')==='alert');
 assert.equal(notice.hidden,false);
 assert.match(notice.textContent,/Не удалось воспроизвести аудио/);
 assert.equal(page.audio.src,'');
 assert.equal(page.audio.playCalls,0);
});

test('navigation stops playback but only authentication loss deletes saved positions',async()=>{
 const page=await globalPlayerPage(),{audio,values,mediaSession,playerHost}=page;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 const controls=playerHost.children.find(child=>child.className==='player-controls');
 const speed=controls.children[2].children[1].children[0].children[0];speed.value='1.5';speed.onchange();
 values.set('hibiki.furiganaVisible','false');
 page.setMode('network');await page.navigate('');
 assert.equal(audio.src,'');
 assert.equal(audio.paused,true);
 assert.ok(values.has('hibiki.playbackPositions'));
 page.setMode('auth');await page.navigate('#b');
 assert.equal(audio.src,'');
 assert.equal(audio.paused,true);
 assert.equal(playerHost.hidden,true);
 assert.equal(mediaSession.metadata,null);
 assert.equal(values.has('hibiki.playbackPositions'),false);
 assert.equal(values.get('hibiki.playbackSpeed'),'1.5');
 assert.equal(values.get('hibiki.furiganaVisible'),'false');
 assert.match(page.host.children[0].textContent,/Вход завершён/);
});

test('a late detail response cannot restore episode data after authentication loss',async()=>{
 const page=await globalPlayerPage();
 page.listen();page.audio.emit('loadedmetadata');
 page.setMode('deferred');await page.navigate('#b');
 page.setMode('auth');await page.navigate('#a');
 page.releasePending();await new Promise(resolve=>setImmediate(resolve));
 assert.match(page.host.children[0].textContent,/Вход завершён/);
 assert.equal(page.playerHost.hidden,true);
 assert.equal(page.audio.src,'');
});

test('sign-out reports when local cleanup or cross-tab notification is blocked',async()=>{
 for(const blocked of ['removeItem','signal']){
  const page=await globalPlayerPage();
  page.listen();page.audio.emit('loadedmetadata');
  if(blocked==='removeItem')page.window.localStorage.removeItem=()=>{throw Error('blocked')};
  else{
   const setItem=page.window.localStorage.setItem;
   page.window.localStorage.setItem=(key,value)=>{if(key==='hibiki.signOutSignal')throw Error('blocked');setItem(key,value)};
  }
  page.setMode('auth');await page.navigate('');
  assert.equal(page.audio.src,'');
  assert.match(page.host.children[0].textContent,/Не удалось удалить сохранённые позиции или уведомить другие вкладки/);
 }
});

test('confirmed sign-out clears other tabs once, rejects stale responses, and permits reauthentication',async()=>{
 const shared={values:new Map(),windows:[],signals:0};
 const first=await globalPlayerPage(shared),second=await globalPlayerPage(shared);
 first.listen();first.audio.emit('loadedmetadata');first.audio.currentTime=2;first.audio.emit('timeupdate');
 await second.navigate('#b');second.listen();second.audio.emit('loadedmetadata');second.audio.currentTime=3;second.audio.emit('timeupdate');
 const speed=first.playerHost.children.find(child=>child.className==='player-controls').children[2].children[1].children[0].children[0];
 speed.value='1.5';speed.onchange();shared.values.set('hibiki.furiganaVisible','false');
 first.setMode('network');await first.navigate('');
 assert.equal(shared.signals,0);
 assert.equal(second.audio.paused,false);
 assert.ok(shared.values.has('hibiki.playbackPositions'));
 second.setMode('deferred');await second.navigate('#a');
 first.setMode('auth');await first.navigate('#a');
 assert.equal(shared.signals,1);
 for(const page of [first,second]){
  assert.equal(page.audio.src,'');
  assert.equal(page.audio.paused,true);
  assert.equal(page.playerHost.hidden,true);
  assert.equal(page.mediaSession.metadata,null);
 }
 second.releasePending();await new Promise(resolve=>setImmediate(resolve));
 second.audio.emit('timeupdate');
 assert.equal(shared.values.has('hibiki.playbackPositions'),false);
 assert.equal(shared.values.get('hibiki.playbackSpeed'),'1.5');
 assert.equal(shared.values.get('hibiki.furiganaVisible'),'false');
 assert.match(second.host.children[0].textContent,/Вход завершён/);
 second.setMode('ok');await second.navigate('#b');
 second.listen();second.audio.emit('loadedmetadata');second.audio.currentTime=1;second.audio.emit('timeupdate');
 assert.equal(second.audio.src,'/b');
 assert.equal(second.audio.paused,false);
 assert.ok(shared.values.has('hibiki.playbackPositions'));
 assert.equal(shared.signals,1);
});

test('a late authentication failure cannot sign out a reauthenticated session',async()=>{
 const shared={values:new Map(),windows:[],signals:0},page=await globalPlayerPage(shared);
 page.setMode('auth');await page.navigate('');
 assert.equal(shared.signals,1);
 page.setMode('deferred-auth');await page.navigate('#a');
 page.setMode('ok');await page.navigate('#b');
 page.listen();page.audio.emit('loadedmetadata');page.audio.currentTime=2;page.audio.emit('timeupdate');
 page.releasePending();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.audio.src,'/b');
 assert.equal(page.audio.paused,false);
 assert.ok(shared.values.has('hibiki.playbackPositions'));
 assert.equal(shared.signals,1);
});

for(const mode of ['deferred-auth','deferred-forbidden'])test(`a late ${mode} cannot override a newer authenticated response`,async()=>{
 const shared={values:new Map(),windows:[],signals:0},page=await globalPlayerPage(shared);
 page.listen();page.audio.emit('loadedmetadata');page.audio.currentTime=2;page.audio.emit('timeupdate');
 page.setMode(mode);await page.navigate('#b');
 page.setMode('ok');await page.navigate('#a');
 page.releasePending();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.audio.src,'/a');
 assert.equal(page.audio.paused,true);
 assert.ok(shared.values.has('hibiki.playbackPositions'));
 assert.equal(shared.signals,0);
});

test('authenticated response headers defeat an older 401 while the response body is pending',async()=>{
 const shared={values:new Map(),windows:[],signals:0},page=await globalPlayerPage(shared);
 page.listen();page.audio.emit('loadedmetadata');
 page.setMode('deferred-auth');await page.navigate('#b');
 const release401=page.takePending();
 page.setMode('deferred-body');await page.navigate('#a');
 const releaseBody=page.takePending();
 release401();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(page.audio.src,'');
 assert.equal(shared.signals,0);
 releaseBody();await new Promise(resolve=>setImmediate(resolve));
 assert.ok(page.card());
});

for(const ordering of ['synchronous','queued'])test(`${ordering} source reset events cannot overwrite saved positions during switching`,()=>{
 const values=new Map([['hibiki.playbackPositions',JSON.stringify({["b"]:17})]]);
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 audio.pause=function(){this.paused=true;if(ordering==='synchronous')this.emit('pause')};
 audio.load=function(){this.currentTime=0;this.duration=NaN;this.readyState=0;if(ordering==='synchronous'){this.emit('seeking');this.emit('timeupdate')}};
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const a={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},b={id:'b',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/b'};
 player.activate(a);audio.duration=100;audio.emit('loadedmetadata');
 audio.currentTime=42;audio.emit('timeupdate');
 player.activate(b,{shouldPlay:false});
 audio.currentTime=0;audio.emit('pause');audio.emit('seeking');audio.emit('timeupdate');
 let saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(saved["a"],42);
 assert.equal(saved["b"],17);
 audio.duration=100;audio.readyState=1;audio.emit('loadedmetadata');audio.emit('timeupdate');
 assert.equal(audio.currentTime,17);
 saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(saved["b"],17);
});

test('resume migration is verified and cannot restore a completed legacy position after reopening',()=>{
 const legacy=JSON.stringify(['a',2]),newer=JSON.stringify(['a',3]);
 const values=new Map([['hibiki.playbackPositions',JSON.stringify({[legacy]:17,[newer]:42})]]);
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a',legacy_resume_key:legacy};
 player.activate(episode);
 audio.duration=100;audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,17);
 const migrationKey=JSON.stringify(['a','legacy-resume-imported']);
 assert.deepEqual(JSON.parse(values.get('hibiki.playbackPositions')),{[legacy]:17,[newer]:42,a:17,[migrationKey]:true});
 audio.currentTime=100;audio.ended=true;audio.emit('ended');
 let saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(Object.hasOwn(saved,'a'),false);
 assert.equal(saved[legacy],17);
 assert.equal(saved[migrationKey],true);
 player.clear();
 audio.ended=false;
 player.activate(episode,{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,0);
 saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(saved[legacy],17);
 assert.equal(saved[migrationKey],true);
 assert.equal(Object.hasOwn(saved,'a'),false);
});

test('same-episode transcript activation waits for valid metadata',()=>{
 const values=new Map(),failures=[];
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();audio.duration=NaN;
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null,onFailure:reason=>failures.push(reason)});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode,{shouldPlay:false});
 player.activate(episode,{position:1.6,timeline});
 assert.equal(audio.playCalls,0);
 assert.deepEqual(failures,[]);
 audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,1.6);
 assert.equal(audio.playCalls,1);
});

test('MP3 container duration tolerance is used by navigation and both transcript seek paths',()=>{
 class Target {
  constructor(){this.listeners={};this.attributes={};this.disabled=false}
  addEventListener(type,handler){(this.listeners[type]??=[]).push(handler)}
  removeEventListener(type,handler){this.listeners[type]=(this.listeners[type]??[]).filter(fn=>fn!==handler)}
  emit(type){for(const handler of [...(this.listeners[type]??[])])handler({type})}
  setAttribute(key,value){this.attributes[key]=value}
  removeAttribute(key){delete this.attributes[key]}
  getBoundingClientRect(){return {top:0,bottom:0}}
  scrollIntoView(){}
 }
 for(const [format,delta,accepted] of [
  ['mp3',2257,true],['mp3',-2257,true],['mp3',2305,false],
  ['mp3',-2305,false],['wav',2,true],['wav',3,false]
 ]){
  const episode=timedEpisode(),timeline=episode.audio_timeline;
  timeline.sampleRate=24000;timeline.totalFrames*=240;
  for(const segment of timeline.segments)
   for(const key of ['startFrame','speechEndFrame','cueEndFrame','endFrame'])segment[key]*=240;
  if(format==='mp3')timeline.codecPaddingFrames=38;
  assert.ok(transcriptTimeline(episode));
  const duration=(timeline.totalFrames+delta)/timeline.sampleRate;
  const audio=new FakeAudio();audio.duration=duration;
  const buttons=new Map(timeline.segments.map(segment=>[segment.utteranceId,new Target()]));
  const window=new Target();Object.assign(window,{innerHeight:500,document:{documentElement:{},body:{}}});
  const follow=new Target(),failures=[];
  const nav=configureTranscriptNavigation({audio,timeline,buttons,window,follow,onFailure:x=>failures.push(x)});
  assert.equal(follow.disabled,!accepted,`${format} navigation`);
  assert.deepEqual(failures,accepted?[]:['timing-unavailable']);
  nav.clear();
  for(const pending of [false,true]){
   const playerAudio=new FakeAudio(),errors=[];
   const storage=()=>({getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
   const player=configureGlobalPlayer({audio:playerAudio,navigator:{},storage,readDetail:async()=>null,onFailure:x=>errors.push(x)});
   player.activate(episode,{shouldPlay:false});
   playerAudio.duration=pending?NaN:duration;
   player.activate(episode,{position:1.6,timeline});
   if(pending){playerAudio.duration=duration;playerAudio.emit('loadedmetadata')}
   assert.equal(playerAudio.playCalls,accepted?1:0,`${format} ${pending?'pending':'immediate'} seek`);
   assert.deepEqual(errors,accepted?[]:['timing-unavailable']);
   if(accepted)assert.equal(playerAudio.currentTime,1.6);
   player.clear();
  }
 }
});

test('pre-metadata transcript intent is cancelled by pause, navigation or source switch',async()=>{
 for(const cancel of ['pause','navigation','source-switch','mismatch']){
  const page=await globalPlayerPage(),audio=page.audio;
  audio.duration=NaN;audio.readyState=0;
  await page.navigate('#a');
  page.listen();
  const transcript=page.card().children.find(child=>child.className==='transcript');
  assert.equal(transcript.children[1].children[1].disabled,false);
  transcript.children[1].children[1].emit('click');
  const plays=audio.playCalls;
  assert.equal(plays,1);
  if(cancel==='pause'){audio.pause()}
  if(cancel==='navigation')await page.navigate('');
  if(cancel==='source-switch'){await page.navigate('#b');page.listen();assert.equal(audio.src,'/b')}
  audio.duration=cancel==='mismatch'?6:5;audio.readyState=1;audio.emit('loadedmetadata');
  assert.equal(audio.playCalls,plays+(cancel==='source-switch'?1:0));
  if(cancel==='source-switch')assert.equal(audio.currentTime,0);
  if(cancel==='mismatch')assert.notEqual(audio.currentTime,1.6);
 }
});

test('a later explicit pause still cancels a pending transcript',async()=>{
 const values=new Map(),storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 audio.pause=function(){this.pauseCalls++;this.paused=true};
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode);audio.emit('loadedmetadata');
 audio.readyState=0;audio.duration=NaN;
 player.activate(episode,{position:1.6,timeline});
 assert.equal(audio.paused,false);
 await new Promise(resolve=>setTimeout(resolve,5));
 audio.pause();
 audio.emit('pause');
 audio.readyState=1;audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,1);
});

for(const transition of ['same-source','source-switch'])test(`an immediate explicit pause cancels ${transition} transcript playback`,()=>{
 const values=new Map(),storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 audio.pause=function(){this.pauseCalls++;this.paused=true};
 audio.play=function(){this.playCalls++;this.paused=false;this.emit('play');return Promise.resolve()};
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const a={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},b={id:'b',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/b'},timeline=timedEpisode().audio_timeline;
 player.activate(a);audio.emit('loadedmetadata');
 audio.readyState=0;audio.duration=NaN;
 player.activate(transition==='same-source'?a:b,{position:1.6,timeline});
 audio.play();audio.pause();audio.emit('pause');
 const plays=audio.playCalls;
 audio.readyState=1;audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,plays);
 assert.notEqual(audio.currentTime,1.6);
});

test('an already playing episode continues without a new play until transcript timing is validated',()=>{
 const values=new Map(),storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode);audio.emit('loadedmetadata');
 audio.readyState=0;audio.duration=NaN;
 const plays=audio.playCalls;
 player.activate(episode,{position:1.6,timeline});
 assert.equal(audio.paused,false);
 assert.equal(audio.playCalls,plays);
 audio.readyState=1;audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,1.6);
 assert.equal(audio.playCalls,plays+1);
});

test('a queued genuine pause arriving immediately cancels pending transcript playback',()=>{
 const values=new Map(),storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode);audio.emit('loadedmetadata');
 audio.readyState=0;audio.duration=NaN;
 player.activate(episode,{position:1.6,timeline});
 audio.paused=true;audio.emit('pause');
 const plays=audio.playCalls;
 audio.readyState=1;audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,plays);
});

test('global player retains one audio element and isolates saved positions by episode',()=>{
 const values=new Map();
 const storage=()=>({
  getItem:key=>values.get(key)??null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 });
 const audio=new FakeAudio();
 const changes=[];
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null,onChange:e=>changes.push(e?.id??null)});
 const a={id:'a',status:'ready',audio_sha256:'a'.repeat(64),title:'A',audioUrl:'/a'};
 const b={id:'b',status:'ready',audio_sha256:'a'.repeat(64),title:'B',audioUrl:'/b'};
 player.activate(a);
 audio.emit('loadedmetadata');
 audio.currentTime=42;audio.emit('timeupdate');
 player.activate(b);
 audio.emit('loadedmetadata');
 assert.equal(audio.src,'/b');
 assert.equal(audio.currentTime,0);
 audio.currentTime=17;audio.emit('pause');
 player.activate(a,{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.src,'/a');
 assert.equal(audio.currentTime,42);
 assert.equal(audio.paused,true);
 const playCalls=audio.playCalls;
 player.activate({...a,status:'ready',audio_sha256:'b'.repeat(64),audioUrl:'/a2'},{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,42);
 assert.equal(audio.playCalls,playCalls);
 assert.deepEqual(changes,['a','b','a','a']);
 audio.currentTime=31;audio.emit('timeupdate');
 audio.ended=true;audio.emit('ended');
 audio.ended=false;
 player.activate(b,{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,17);
 player.activate({...a,status:'ready',audio_sha256:'b'.repeat(64),audioUrl:'/a2'},{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,0);
});

test('global player clamps skip controls, applies speed and clears only positions on sign-out',()=>{
 const values=new Map();
 const storage=()=>({
  getItem:key=>values.get(key)??null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 });
 const audio=new FakeAudio(),updates=[];
 const mediaSession={setActionHandler(){},setPositionState:state=>updates.push(state)};
 const player=configureGlobalPlayer({audio,navigator:{mediaSession},storage,readDetail:async()=>null});
 player.setSpeed(1.5);
 player.activate({id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.playbackRate,1.5);
 audio.emit('ratechange');
 assert.equal(updates.at(-1).playbackRate,1.5);
 player.seekBy(-15);
 assert.equal(audio.currentTime,0);
 audio.currentTime=95;player.seekBy(15);
 assert.equal(audio.currentTime,100);
 audio.currentTime=20;audio.emit('timeupdate');
 player.clear({forgetPositions:true});
 assert.equal(values.has('hibiki.playbackPositions'),false);
 assert.equal(values.get('hibiki.playbackSpeed'),'1.5');
 assert.equal(audio.src,'');
 const next=configureGlobalPlayer({audio:new FakeAudio(),navigator:{},storage,readDetail:async()=>null});
 assert.equal(next.speed,1.5);
});

test('transcript activation validates duration and never starts after an intervening pause',()=>{
 const values=new Map(),failures=[];
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio(),handlers={};
 const mediaSession={setActionHandler:(action,handler)=>{handlers[action]=handler},setPositionState(){}};
 const player=configureGlobalPlayer({audio,navigator:{mediaSession},storage,readDetail:async()=>null,onFailure:reason=>failures.push(reason)});
 const timeline=timedEpisode().audio_timeline;
 player.activate({id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'},{position:1.6,timeline});
 audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,0);
 assert.deepEqual(failures,['timing-unavailable']);
 audio.duration=5;
 player.activate({id:'b',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/b'},{position:1.6,timeline});
 handlers.play();
 assert.equal(audio.playCalls,0);
 handlers.pause();
 audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,0);
});

test('saving during audio URL renewal retains the recovery position',async()=>{
 const values=new Map();
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,
  readDetail:async()=>({id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'})});
 player.activate({id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/a'});
 audio.emit('loadedmetadata');audio.currentTime=42;audio.emit('timeupdate');
 await audio.listeners.error[0].handler();
 audio.currentTime=0;audio.emit('timeupdate');
 const positions=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(positions["a"],42);
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,42);
});

test('explicit play can retry a failed source with a refreshed URL',async()=>{
 const values=new Map();
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>{throw Error('offline')}});
 const episode={id:'a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/expired'};
 player.activate(episode);audio.emit('loadedmetadata');
 audio.currentTime=42;audio.emit('timeupdate');
 await audio.listeners.error[0].handler();
 assert.equal(player.failed,true);
 player.activate({...episode,audioUrl:'/fresh'});
 audio.emit('loadedmetadata');
 assert.equal(player.failed,false);
 assert.equal(audio.src,'/fresh');
 assert.equal(audio.currentTime,42);
});

test('Media Session uses episode identity, seek actions and clears on leave',()=>{
 const handlers={}, metadataValues=[];
 class MediaMetadata {constructor(value){Object.assign(this,value);metadataValues.push(this)}}
 const mediaSession={playbackState:'none',setActionHandler(action,handler){handlers[action]=handler},setPositionState(){}};
 const audio=new FakeAudio();
 const controller=configureMediaSession({
  navigator:{mediaSession},MediaMetadata,audio,
  episode:{id:'episode-a',title:'Episode A'},readDetail:async()=>({id:'episode-a',audioUrl:'/renewed-a'})
 });
 assert.equal(mediaSession.metadata.title,'Episode A');
 assert.equal(mediaSession.metadata.artist,'Hibiki');
 assert.deepEqual(mediaSession.metadata.artwork,[{src:'/hibiki-artwork.svg?v=2',sizes:'512x512',type:'image/svg+xml'}]);
 assert.equal(typeof handlers.play,'function');
 assert.equal(typeof handlers.seekbackward,'function');
 assert.equal(typeof handlers.seekforward,'function');
 assert.equal(typeof handlers.seekto,'function');
 handlers.seekforward({seekOffset:12});
 assert.equal(audio.currentTime,54);
 controller.clear();
 assert.equal(mediaSession.metadata,null);
 assert.equal(mediaSession.playbackState,'none');
 assert.equal(handlers.play,null);
 assert.equal(metadataValues.length,1);
});

test('expired audio renewals preserve position and play intent',async()=>{
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(){},setPositionState(){}};
 const audio=new FakeAudio();
 audio.src='/api/audio?id=episode-a';audio.currentSrc=audio.src;
 let details=0;
 configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
   episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),title:'Episode A'},
   readDetail:async()=>{details++;return {id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/api/audio?id=episode-a'}}
 });
 await audio.listeners.error[0].handler();
 assert.equal(details,1);
 assert.equal(audio.src,'/api/audio?id=episode-a');
 assert.equal(audio.loadCalls,1);
 assert.equal(audio.pauseCalls,1);
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,42);
 assert.equal(audio.playCalls,1);
});

test('expired audio renewal rejects stale episode detail',async()=>{
 let assigned='';
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(){},setPositionState(){}};
 const audio=new FakeAudio();
 audio.src='/api/audio?id=episode-a';audio.currentSrc=audio.src;
 configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
  episode:{id:'episode-a',title:'Episode A'},
  readDetail:async()=>({id:'episode-b',audioUrl:'/api/audio?id=episode-b'})
 });
 assigned=audio.src;
 await audio.listeners.error[0].handler();
 assert.equal(audio.src,assigned);
 assert.equal(audio.loadCalls,0);
});

test('audio hash mismatch stops recovery and reports that the artifact changed',async()=>{
 const failures=[];
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{},audio,episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:async()=>({id:'episode-a',status:'ready',audio_sha256:'b'.repeat(64),audioUrl:'/audio-v2'}),
  onFailure:reason=>failures.push(reason)
 });
 await audio.listeners.error[0].handler();
 assert.equal(audio.loadCalls,0);
 assert.deepEqual(failures,['audio-changed']);
});

test('audio renewal remains available without Media Session or when metadata setup fails',async()=>{
 for(const [navigator,MediaMetadata] of [
  [{},undefined],
  [{mediaSession:{setActionHandler(){},setPositionState(){}}},class {constructor(){throw Error('unsupported metadata')}}]
 ]){
  const audio=new FakeAudio();
  configureMediaSession({
   navigator,MediaMetadata,audio,episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
   readDetail:async()=>({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'})
  });
  await audio.listeners.error[0].handler();
  assert.equal(audio.src,'/renewed');
  assert.equal(audio.loadCalls,1);
 }
});

test('pause and seek during renewal update the eventual restore state',async()=>{
 let resolveDetail;
 const handlers={};
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(action,handler){handlers[action]=handler},setPositionState(){}};
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
  episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:()=>new Promise(resolve=>{resolveDetail=resolve})
 });
 const renewal=audio.listeners.error[0].handler();
 handlers.seekto({seekTime:73});
 audio.emit('seeking');
 handlers.pause();
 audio.emit('pause');
 resolveDetail({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'});
 await renewal;
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,73);
 assert.equal(audio.playCalls,0);
});

test('play requested during renewal is honored after metadata arrives',async()=>{
 const handlers={};
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(action,handler){handlers[action]=handler},setPositionState(){}};
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
  episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:async()=>({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'})
 });
 await audio.listeners.error[0].handler();
 audio.emit('pause');
 handlers.play();
 audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,1);
});

test('failed renewal reads are handled and reported without an unhandled rejection',async()=>{
 const failures=[];
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{},audio,episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:async()=>{throw Error('offline')},
  onFailure:reason=>failures.push(reason)
 });
 await audio.listeners.error[0].handler();
 assert.deepEqual(failures,['renewal-failed']);
 await audio.listeners.error[0].handler();
 assert.deepEqual(failures,['renewal-failed']);
});

test('a failed replacement is bounded and removes its pending restore callback',async()=>{
 const failures=[];
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{},audio,episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:async()=>({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'}),
  onFailure:reason=>failures.push(reason)
 });
 await audio.listeners.error[0].handler();
 await audio.listeners.error[0].handler();
 audio.emit('loadedmetadata');
 assert.deepEqual(failures,['renewal-failed']);
 assert.equal(audio.playCalls,0);
});

test('clear releases audio, resets position and cancels pending recovery callbacks',async()=>{
 let resolveDetail;
 const positionCalls=[];
 const mediaSession={
  metadata:null,playbackState:'none',
  setActionHandler(){},
  setPositionState(...args){positionCalls.push(args)}
 };
 const audio=new FakeAudio();
 const controller=configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
  episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:()=>new Promise(resolve=>{resolveDetail=resolve})
 });
 const renewal=audio.listeners.error[0].handler();
 controller.clear();
 resolveDetail({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'});
 await renewal;
 audio.emit('loadedmetadata');
 assert.equal(audio.pauseCalls,1);
 assert.equal(audio.src,'');
 assert.equal(audio.loadCalls,1);
 assert.equal(audio.playCalls,0);
 assert.deepEqual(positionCalls.at(-1),[]);
});

test('clear while replacement metadata is pending removes its restore callback',async()=>{
 const positionCalls=[];
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(){},setPositionState(...args){positionCalls.push(args)}};
 const audio=new FakeAudio();
 const controller=configureMediaSession({
  navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},audio,
  episode:{id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64)},
  readDetail:async()=>({id:'episode-a',status:'ready',audio_sha256:'a'.repeat(64),audioUrl:'/renewed'})
 });
 await audio.listeners.error[0].handler();
 controller.clear();
 audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,0);
 assert.equal(audio.src,'');
 assert.deepEqual(positionCalls.at(-1),[]);
});

test('a slower episode response cannot replace newer Media Session artwork metadata',async()=>{
 let resolveFirst;
 const mediaSession={metadata:null,playbackState:'none',setActionHandler(){},setPositionState(){}};
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.hidden=false}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(){}
  addEventListener(event,handler){this.listeners[event]=handler}
  play(){return Promise.resolve()}
 }
 const host=new Element('section');
 let hashchange;
 const location={hash:'#episode-a'};
 const fetch=async path=>{
  if(path.includes('episode-a'))return new Promise(resolve=>{resolveFirst=()=>resolve({ok:true,json:async()=>({id:'episode-a',title:'Episode A',status:'ready',audio_sha256:'a'.repeat(64),categories:[],audioUrl:'/a',script:{utterances:[]}})})});
  return {ok:true,json:async()=>({id:'episode-b',title:'Episode B',status:'ready',audio_sha256:'b'.repeat(64),categories:[],audioUrl:'/b',script:{utterances:[]}})};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:()=>host,createElement:tag=>new Element(tag)},
    window:{navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},addEventListener(_name,handler){hashchange=handler}},
    location,fetch,helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 location.hash='#episode-b';
 hashchange();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(mediaSession.metadata.title,'Episode B');
 resolveFirst();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(mediaSession.metadata.title,'Episode B');
 assert.equal(host.children.find(child=>child.tag==='article').children[0].children[0].textContent,'Episode B');
});

test('queued status stays accurate during polling',async()=>{
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false;this.style={}}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
 }
 const host=new Element('section'),timers=new Map();
 let nextTimer=0,episodeStatus='queued';
 const requests=[];
 const detail=progressOnly=>progressOnly
  ?{id:'episode-a',status:episodeStatus,render_progress:{job_id:'attempt',status:episodeStatus,
    stage:episodeStatus==='running'?'synthesizing':episodeStatus,completed_fragments:episodeStatus==='running'?10:0,
    fragment_count:episodeStatus==='running'?31:null,progress_version:1}}
  :{id:'episode-a',status:episodeStatus,title:'Episode A',categories:[],audioUrl:null,script:{utterances:[]},
    render_progress:{job_id:'attempt',status:episodeStatus,stage:episodeStatus==='running'?'synthesizing':'queued',
      completed_fragments:episodeStatus==='running'?10:0,fragment_count:episodeStatus==='running'?31:null,progress_version:1}};
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:()=>host,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(){}},location:{hash:'#episode-a'},
    fetch:async path=>{requests.push(path);return {ok:true,json:async()=>detail(path.includes('progress=1'))}},
    setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
    clearTimeout(id){timers.delete(id)},
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 const status=card.children.find(child=>child.className==='status');
 const progress=card.children.find(child=>child.className==='render-progress');
 assert.equal(status.textContent,'В очереди');
 assert.equal(status.hidden,true);
 const initialBar=progress.children.find(child=>child.className==='progress-track').children[0];
 assert.equal(progress.children[0].textContent,'В очереди');
 assert.equal(progress.attributes['data-indeterminate'],'true');
 assert.equal(initialBar.hidden,true);
 let poll=[...timers.values()][0];timers.clear();await poll();
 assert.equal(status.textContent,'В очереди');
 assert.equal(status.hidden,true);
 assert.equal(requests.at(-1),'/api/library?id=episode-a&progress=1');
 episodeStatus='running';
 poll=[...timers.values()][0];timers.clear();await poll();
 assert.equal(status.textContent,'Озвучивается');
 assert.equal(status.hidden,true);
 const measuredProgress=progress.children.find(child=>child.className==='progress-track').children[0];
 assert.equal(progress.attributes['data-indeterminate'],'false');
 assert.equal(measuredProgress.hidden,false);
 assert.equal(measuredProgress.style.width,'32%');
 episodeStatus='ready';
 poll=[...timers.values()][0];timers.clear();await poll();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.at(-2),'/api/library?id=episode-a&progress=1');
 assert.equal(requests.at(-1),'/api/library?id=episode-a');
});

test('running detail without a job offers manual status refresh',async()=>{
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
 }
 const host=new Element('section');
 let hashchange;
 const location={hash:'#episode-a'};
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:()=>host,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(_name,handler){hashchange=handler},setTimeout(){},clearTimeout(){}},
    setTimeout(){},clearTimeout(){},location,
    fetch:async()=>({ok:true,json:async()=>({
      id:'episode-a',status:'running',title:'Episode A',
      categories:[],audioUrl:null,script:{utterances:[]}
    })}),
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 assert.ok(card);
 assert.equal(card.children.find(child=>child.className==='status'&&child.textContent==='Озвучивается').hidden,false);
 assert.ok(card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить статус'));
 location.hash='';
 hashchange();
 await new Promise(resolve=>setImmediate(resolve));
});

test('initial render exposes the playable episode without autoplay',async()=>{
 const players=[];
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false;this.paused=true;this.playCalls=0}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  set src(value){this._src=value;if(this.tag==='audio')players.push(this)}
  get src(){return this._src||''}
  play(){this.playCalls++;this.paused=false;return Promise.resolve()}
 }
 const host=new Element('section'),playerHost=new Element('section');
 const timers=new Map();
 let nextTimer=0;
 let calls=0;
 const mediaSession={metadata:null,setActionHandler(){},setPositionState(){}};
 const fetch=async()=>{
  calls++;
  const ready=calls>1;
  return {ok:true,json:async()=>({
   id:'episode-a',title:'Episode',status:ready?'ready':'running',audio_sha256:'a'.repeat(64),
   categories:[],audioUrl:ready?'/audio-v2':null,
   duration_ms:ready?6000:null,generated_at:ready?'2026-12-14T12:00:00Z':null,
   render_progress:{job_id:'attempt',status:ready?'ready':'running',stage:ready?'ready':'synthesizing',
    completed_fragments:ready?3:1,fragment_count:3,progress_version:ready?2:1},
   script:{utterances:[{locale:'ja-JP',text:'準備完了'}]}
  })};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag)},
    window:{navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},addEventListener(){}},
    location:{hash:'#episode-a'},fetch,
    setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
    clearTimeout(id){timers.delete(id)},
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(host.children.find(child=>child.tag==='article').children.some(child=>child.tag==='audio'),false);
 const poll=[...timers.values()][0];
 timers.clear();
 await poll();
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 const player=playerHost.children.find(child=>child.tag==='audio');
 assert.equal(player.src,'/audio-v2');
 assert.equal(player.playCalls,0);
 assert.equal(player.paused,true);
 assert.equal(card.children[0].children[0].textContent,'Episode');
 assert.equal(mediaSession.metadata.title,'Episode');
 assert.match(card.children.find(child=>child.className==='meta').textContent,/0:06/);
 assert.match(card.children.find(child=>child.className==='transcript').children[1].children[0].textContent,/準備完了/);
 assert.equal(card.children.some(child=>child.tag==='button'&&child.textContent==='Обновить статус'),false);
 assert.equal(calls,3);
 playerHost.children.find(child=>child.className==='player-controls').children[1].children[1].onclick();
 assert.equal(player.src,'/audio-v2');
 assert.equal(mediaSession.metadata.title,'Episode');
});

test('ready without an audio URL stays manually refreshable until audio is available',async()=>{
 const players=[];
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  set src(value){this._src=value;if(this.tag==='audio')players.push(this)}
  get src(){return this._src||''}
 }
 const host=new Element('section'),playerHost=new Element('section');
 const timers=new Map();
 let nextTimer=0;
 let calls=0;
 const fetch=async()=>{
  calls++;
  const ready=calls>1;
  const audioAvailable=calls>3;
  return {ok:true,json:async()=>({
   id:'episode-a',title:'Episode A',status:ready?'ready':'running',audio_sha256:'a'.repeat(64),
   categories:[],audioUrl:audioAvailable?'/audio-v2':null,
   render_progress:{job_id:'attempt',status:ready?'ready':'running',stage:ready?'ready':'synthesizing',
    completed_fragments:ready?3:1,fragment_count:3,progress_version:ready?2:1},
   script:{utterances:[]}
  })};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(){}},location:{hash:'#episode-a'},fetch,
    setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
    clearTimeout(id){timers.delete(id)},
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 const poll=[...timers.values()][0];
 timers.clear();
 await poll();
 await new Promise(resolve=>setImmediate(resolve));
 let card=host.children.find(child=>child.tag==='article');
 const refreshStatus=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить статус');
 assert.ok(refreshStatus);
 assert.equal(card.children.some(child=>child.tag==='audio'),false);
 await refreshStatus.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 card=host.children.find(child=>child.tag==='article');
 assert.equal(players.length,1);
 assert.equal(playerHost.children.find(child=>child.tag==='audio').src,'/audio-v2');
});

for(const leaveBeforeMetadata of [false,true]) test(`manual refresh never overwrites new player intent or autoplays ${leaveBeforeMetadata?'after leaving':'before metadata'}`,async()=>{
 const players=[];
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false;this.paused=true;this.currentTime=0;this.duration=100;this.playCalls=0}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event){for(const handler of [...(this.listeners[event]||[])])handler()}
  set src(value){this._src=value;if(this.tag==='audio')players.push(this)}
  get src(){return this._src||''}
  removeAttribute(name){if(name==='src')this._src=''}
  load(){}
  pause(){this.paused=true}
  play(){this.paused=false;this.playCalls++;return Promise.resolve()}
 }
 const host=new Element('section'),playerHost=new Element('section');
 const location={hash:'#episode-a'};
 let hashchange;
 let calls=0;
 const fetch=async path=> {
  if(!path.includes('?id='))return {ok:true,json:async()=>({episodes:[]})};
  calls++;
  if(calls===2)return {ok:false,json:async()=>({error:'offline'})};
  return {ok:true,json:async()=>({id:'episode-a',title:'Episode A',status:'ready',audio_sha256:'a'.repeat(64),categories:[],audioUrl:`/audio-${calls}`,script:{utterances:[]}})};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(_name,handler){hashchange=handler}},
    location,
    fetch,helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 playerHost.children.find(child=>child.className==='player-controls').children[1].children[1].onclick();
 const original=players[0];
 assert.ok(original,JSON.stringify(host.children.map(child=>child.textContent)));
 original.currentTime=63;
 original.emit('seeking');
 original.paused=false;
 original.emit('play');
 original.emit('error');
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 const retry=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок');
 assert.equal(retry.hidden,false);
 await retry.onclick();
 const replacement=playerHost.children.find(child=>child.tag==='audio');
 assert.equal(replacement,original);
 assert.equal(replacement.currentTime,63);
 assert.equal(replacement.paused,false);
 replacement.currentTime=25;
 replacement.emit('seeking');
 replacement.pause();
 replacement.emit('pause');
 if(leaveBeforeMetadata){
  location.hash='';
  await hashchange();
 }
 replacement.emit('loadedmetadata');
 assert.equal(replacement.currentTime,25);
 assert.equal(replacement.playCalls,1);
});

test('furigana renders as safe ruby, toggles accessibly, and persists the display preference',async()=>{
 class Element {
  constructor(tag){
   this.tag=tag;this.tagName=tag.toUpperCase();this.children=[];this.listeners={};this.attributes={};this.hidden=false;this._textContent='';
  }
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=String(value)}
  getAttribute(name){return this.attributes[name]??null}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  set textContent(value){this._textContent=String(value);this.children=[]}
  get textContent(){return this._textContent+this.children.map(child=>child.textContent).join('')}
 }
 const values=new Map();
 const window={
  navigator:{},localStorage:{
   getItem:key=>values.get(key)??null,
   setItem:(key,value)=>values.set(key,String(value))
  },addEventListener(){}
 };
 let response;
 const host=new Element('section'),playerHost=new Element('section');
 const script=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 const helpers={formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds};
 const render=async()=>{
  playerHost.replaceChildren();
  runInNewContext(script,{
   document:{querySelector:selector=>selector==='#player'?playerHost:selector==='#library'?host:null,createElement:tag=>new Element(tag),createTextNode:text=>({tag:'#text',textContent:String(text)})},
   window,location:{hash:'#episode'},fetch:async()=>({ok:true,json:async()=>response}),
   setTimeout:()=>1,clearTimeout(){},helpers
  });
  await new Promise(resolve=>setImmediate(resolve));
  return {card:host.children.find(child=>child.tag==='article'),toggle:playerHost.children.find(child=>child.className==='player-controls').children[2].children[1].children[1]};
 };
 const source='日本語 <img src=x onerror=alert(1)>';
 response={id:'episode',title:'Episode',description:'',categories:[],status:'ready',audioUrl:null,
  script:{utterances:[{id:'ja',locale:'ja-JP',text:source,readingAnnotations:[{start:0,end:3,surface:'日本語',kana:'にほんご'}]}]}};
 let {card,toggle}=await render();
 let transcript=card.children.find(child=>child.className==='transcript');
 const japanese=transcript.children[1].children[0];
 const ruby=japanese.children.find(child=>child.tag==='ruby');
 assert.equal(transcript.getAttribute('data-furigana-visible'),'true');
 assert.equal(toggle.textContent,'Фуригана');
 assert.equal(toggle.children[0].checked,true);
 assert.equal(toggle.children[0].getAttribute('role'),'switch');
 assert.equal(ruby.children[0].tag,'rb');
 assert.equal(ruby.children[0].textContent,'日本語');
 assert.equal(ruby.children[1].tag,'rt');
 assert.equal(ruby.children[1].textContent,'にほんご');
 assert.equal(japanese.children.some(child=>child.tag==='img'),false);
 assert.equal(japanese.children.at(-1).textContent,' <img src=x onerror=alert(1)>');
 assert.equal(response.script.utterances[0].text,source);
 toggle.children[0].checked=false;toggle.children[0].onchange();
 assert.equal(transcript.getAttribute('data-furigana-visible'),'false');
 assert.equal(toggle.children[0].checked,false);
 assert.equal(values.get('hibiki.furiganaVisible'),'false');

 ({card,toggle}=await render());
 transcript=card.children.find(child=>child.className==='transcript');
 assert.equal(transcript.getAttribute('data-furigana-visible'),'false');
 assert.equal(toggle.children[0].checked,false);

 response={...response,script:{utterances:[{id:'plain',locale:'ja-JP',text:'古いスクリプト。'}]}};
 ({card,toggle}=await render());
 transcript=card.children.find(child=>child.className==='transcript');
 assert.equal(toggle.hidden,true);
 assert.equal(transcript.children[1].children[0].textContent,'古いスクリプト。');

 const canonical='😀日本語を学ぶ。';
 const malformed=[
  [{start:2,end:5,surface:'違う',kana:'にほんご'}],
  [{start:2,end:5,surface:'日本語',kana:'にほんご'},{start:3,end:4,surface:'本',kana:'ほん'}],
  [{start:5,end:6,surface:'を',kana:'を'},{start:2,end:3,surface:'日',kana:'に'}],
  [{start:1,end:3,surface:canonical.slice(1,3),kana:'に'}],
  [{start:2,end:99,surface:'日本語',kana:'にほんご'}],
  [{start:2,end:5,surface:'日本語',kana:'invalid'}],
  [{start:2,end:5,surface:'日本語',kana:'にほんご',extra:true}],
  [],
  [null],
  {length:1}
 ];
 for(const readingAnnotations of malformed){
  response={...response,script:{utterances:[{id:'bad',locale:'ja-JP',text:canonical,readingAnnotations}]}};
  ({card}=await render());
  assert.ok(card,'invalid annotations do not prevent episode display');
  transcript=card.children.find(child=>child.className==='transcript');
  assert.equal(transcript.children[1].children[0].textContent,canonical);
  assert.equal(transcript.children[1].children[0].children.length,0);
  assert.ok(transcript.children.some(child=>child.textContent?.includes('фуриганы недоступны')));
 }
});
