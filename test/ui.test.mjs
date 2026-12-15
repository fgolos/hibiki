import test from 'node:test';
import assert from 'node:assert/strict';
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
  setAttribute(){}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event){for(const handler of [...(this.listeners[event]||[])])handler()}
  set src(value){if(immediate)this.emit('error')}
  play(){return Promise.resolve()}
 }
 const host=new Element('section'),playerHost=new Element('section');
 let calls=0;
 runInNewContext(script,{
  document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
  window:{addEventListener(){}},location:{hash:'#episode'},
  fetch:async()=>{if(calls++)throw Error('offline');return {ok:true,json:async()=>({id:'episode',active_revision:1,title:'Episode',categories:[],audioUrl:'/audio',script:{utterances:[]}})}},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 card.children.find(child=>child.textContent==='Слушать этот урок').onclick();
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
 const first={revision:2,status:'running',stage:'synthesizing',completed_fragments:10,fragment_count:31,progress_version:4};
 const stale={...first,progress_version:3,completed_fragments:9};
 const regressing={...first,progress_version:5,completed_fragments:8};
 assert.deepEqual(mergeRenderProgress(first,stale),first);
 assert.equal(mergeRenderProgress(first,regressing).completed_fragments,10);
 assert.equal(mergeRenderProgress(first,{...first,progress_version:5,completed_fragments:12}).completed_fragments,12);
 assert.equal(formatRenderProgress(first).percent,32);
 assert.equal(formatRenderProgress({...first,status:'ready',stage:'ready',completed_fragments:31}).percent,100);
 assert.equal(formatRenderProgress({...first,status:'running',stage:'assembling'}).indeterminate,true);
 assert.equal(formatRenderProgress({...first,status:'running',stage:'unknown'}).indeterminate,true);
 assert.equal(formatRenderProgress({revision:2,status:'queued',stage:'queued',completed_fragments:0,fragment_count:null}).indeterminate,true);
 assert.equal(formatRenderProgress({revision:2,status:'running',stage:'synthesizing',completed_fragments:0,fragment_count:0}).indeterminate,true);
 assert.doesNotMatch(formatRenderProgress({revision:2,status:'running',stage:'synthesizing',completed_fragments:0,fragment_count:null}).label,/0 из 0|0%/);
 const style={};
 setProgressBarWidth({style},37);
 assert.equal(style.width,'37%');
 setProgressBarWidth({style},150);
 assert.equal(style.width,'100%');
});
test('serial progress poller handles newer revisions, failures and leave-after-await',async()=>{
 let resolveOld;
 let stoppedUpdates=0;
 let timer;
 const oldPoller=createRenderProgressPoller({
 episodeId:'episode-a',initialRevision:1,readDetail:()=>new Promise(resolve=>resolveOld=resolve),
 onUpdate:()=>{stoppedUpdates++},setTimer:fn=>{timer=fn;return 1},clearTimer(){},
 intervalMs:10
 });
 const oldRun=oldPoller.poll();
 oldPoller.stop();
 resolveOld({id:'episode-a',revision:2,status:'running',active_revision:1,render_progress:null});
 await oldRun;
 assert.equal(stoppedUpdates,0);

 let updates=[];
 let errors=[];
 let scheduled;
 const running=createRenderProgressPoller({
 episodeId:'episode-a',initialRevision:1,readDetail:async()=>({id:'episode-a',revision:2,status:'running',active_revision:1}),
 onUpdate:(data,snapshot)=>updates.push([data.status,snapshot.revision,snapshot.stage]),
 onPollError:error=>errors.push(error.message),
 setTimer:fn=>{scheduled=fn;return 2},clearTimer(){},intervalMs:10
 });
 await running.poll();
 running.stop();
 assert.deepEqual(updates,[['running',2,'synthesizing']]);

 const failing=createRenderProgressPoller({
 episodeId:'episode-a',initialRevision:1,readDetail:async()=>{throw Error('offline')},
 onPollError:error=>errors.push(error.message),
 setTimer:fn=>{scheduled=fn;return 3},clearTimer(){},intervalMs:10
 });
 await failing.poll();
 failing.stop();
 assert.ok(errors.includes('offline'));
});
test('ready episode watches bounded for a newer revision',async()=>{
 let updates=[];
 let limit=false;
 const running=createRenderProgressPoller({
  episodeId:'episode-a',initialRevision:1,
  initialProgress:{revision:1,status:'ready',stage:'ready',completed_fragments:31,fragment_count:31,progress_version:1},
  readDetail:async()=>({id:'episode-a',revision:2,status:'running',active_revision:1,
    render_progress:{revision:2,status:'running',stage:'synthesizing',completed_fragments:5,fragment_count:31,progress_version:2}}),
  onUpdate:(data,snapshot)=>updates.push([snapshot.revision,snapshot.status,snapshot.stage]),
  setTimer:()=>1,clearTimer(){},intervalMs:10,maxPolls:3
 });
 await running.poll();
 running.stop();
 assert.deepEqual(updates,[[2,'running','synthesizing']]);

 const ready=createRenderProgressPoller({
  episodeId:'episode-a',initialRevision:1,
  initialProgress:{revision:1,status:'ready',stage:'ready',completed_fragments:31,fragment_count:31,progress_version:1},
  readDetail:async()=>({id:'episode-a',revision:1,status:'ready',active_revision:1,
    render_progress:{revision:1,status:'ready',stage:'ready',completed_fragments:31,fragment_count:31,progress_version:2}}),
  onPollLimit:()=>{limit=true},
  setTimer:()=>1,clearTimer(){},intervalMs:10,maxPolls:2
 });
 await ready.poll();
 await ready.poll();
 assert.equal(limit,true);
 ready.stop();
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
 return {id:'episode',revision:2,active_revision:1,audio_timeline_revision:1,audioUrl:'/audio',
  script:{utterances:[]},active_script:{utterances},
  audio_timeline:{version:1,sampleRate:100,totalFrames:500,audioSha256:'a'.repeat(64),segments:[
   {utteranceId:'ja',startFrame:10,speechEndFrame:100,cueEndFrame:110,endFrame:150},
   {utteranceId:'ru',startFrame:160,speechEndFrame:200,cueEndFrame:200,endFrame:200},
   {utteranceId:'next',startFrame:200,speechEndFrame:300,cueEndFrame:300,endFrame:350}
  ]}};
}
test('timeline boundaries include cue and pause, but not gaps or the following utterance',()=>{
 const episode=timedEpisode(), timeline=transcriptTimeline(episode);
 assert.ok(timeline);
 assert.deepEqual(transcriptBlocks(episode.active_script.utterances)[0].utteranceIds,['ja','ru']);
 for(const [time,id] of [[0,null],[.1,'ja'],[1,'ja'],[1.1,'ja'],[1.499,'ja'],[1.5,null],[1.6,'ru'],[2,'next'],[3.5,null],[5,null]]){
  assert.equal(transcriptAtTime(timeline,time),id,`at ${time}`);
 }
});
test('timeline navigation rejects missing, malformed, incomplete or stale timing',()=>{
 const mutations=[
  e=>{e.audio_timeline=null},
  e=>{e.audioUrl=null},
  e=>{e.active_revision=3},
  e=>{e.audio_timeline.revision=2},
  e=>{e.active_script=null},
  e=>{e.audio_timeline.audioSha256='bad'},
  e=>{e.audio_timeline.sampleRate=0},
  e=>{e.audio_timeline.segments.pop()},
  e=>{e.audio_timeline.segments[0].utteranceId='wrong'},
  e=>{e.audio_timeline.segments[0].speechEndFrame=9},
  e=>{e.audio_timeline.segments[1].startFrame=149},
  e=>{e.audio_timeline.segments[2].endFrame=501},
  e=>{e.active_script.utterances[1].id='ja'}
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
 const resume=new Target(),failures=[];
 const navigation=configureTranscriptNavigation({audio,timeline,buttons,window,resume,onFailure:reason=>failures.push(reason)});
 assert.ok([...buttons.values()].every(button=>button.disabled));
 buttons.get('ru').emit('click');
 assert.equal(audio.currentTime,0);
 audio.duration=5;audio.emit('loadedmetadata');
 assert.ok([...buttons.values()].every(button=>!button.disabled));
 buttons.get('ru').emit('click');
 assert.equal(audio.currentTime,1.6);
 assert.equal(buttons.get('ru').attributes['aria-current'],'true');
 assert.deepEqual(buttons.get('ru').scrolls,[{block:'nearest',behavior:'auto'}]);
 window.emit('touchmove');
 assert.equal(resume.hidden,false);
 audio.currentTime=2;audio.emit('timeupdate');
 assert.equal(buttons.get('ru').attributes['aria-current'],undefined);
 assert.equal(buttons.get('next').attributes['aria-current'],'true');
 assert.equal(buttons.get('next').scrolls.length,0);
 resume.emit('click');
 assert.equal(resume.hidden,true);
 assert.equal(buttons.get('next').scrolls.length,1);
 audio.paused=true;audio.currentTime=1.1;audio.emit('seeking');
 assert.equal(buttons.get('ja').attributes['aria-current'],'true');
 assert.equal(buttons.get('ja').scrolls.length,0);
 audio.duration=6;audio.emit('loadedmetadata');
 assert.deepEqual(failures,['timing-unavailable']);
 assert.ok([...buttons.values()].every(button=>button.disabled));
 assert.equal(buttons.get('ja').attributes['aria-current'],undefined);
 window.emit('wheel');
 assert.equal(resume.hidden,true);
 navigation.clear();
 assert.ok(Object.values(window.listeners).every(list=>list.length===0));
});

test('grouped controls retain both IDs and keep the old timeline until explicit revision refresh',async()=>{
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
 const initial=timedEpisode();initial.title='Episode';initial.status='running';initial.categories=[];
 initial.active_script.utterances[0].readingAnnotations=[{start:0,end:3,surface:'日本語',kana:'にほんご'}];
 initial.render_progress={revision:2,status:'running',stage:'synthesizing',progress_version:1};
 const latest=structuredClone(initial);latest.active_revision=2;latest.audio_timeline_revision=2;
 latest.status='ready';latest.audioUrl='/new-audio';latest.active_script=null;
 latest.script=structuredClone(initial.active_script);
 latest.render_progress={revision:2,status:'ready',stage:'ready',progress_version:2};
 let calls=0;
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag),createTextNode:text=>({tag:'#text',textContent:String(text)})},window,location:{hash:'#episode'},
  fetch:async()=>({ok:true,json:async()=>++calls===1?initial:latest}),
  setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout(){},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children[1], player=playerHost.children.find(child=>child.tag==='audio');
 const transcript=card.children.find(child=>child.className==='transcript');
 const resume=card.children.find(child=>child.textContent==='Следить за воспроизведением');
 assert.ok(resume,'resume control is next to the player, not after the transcript');
 assert.equal(resume.className,'resume-follow');
 assert.ok(card.children.indexOf(resume)<card.children.indexOf(transcript));
 assert.equal(resume.hidden,true);
 const grouped=transcript.children[1];
 assert.deepEqual(grouped.children.map(child=>child.attributes['data-utterance-id']),['ja','ru']);
 assert.equal(grouped.children[0].children[0].tag,'ruby');
 assert.deepEqual(grouped.children[0].children[0].children.map(child=>child.textContent),['日本語','にほんご']);
 grouped.children[1].emit('click');
 player.emit('loadedmetadata');
 assert.equal(player.currentTime,1.6);
 assert.equal(player.paused,false);
 window.emit('wheel');
 assert.equal(resume.hidden,false);
 resume.emit('click');
 assert.equal(resume.hidden,true);
 await timers.shift()();
 assert.equal(player.src,'/audio');
 assert.equal(player.currentTime,1.6);
 assert.equal(grouped.children[1].attributes['aria-current'],'true');
 const refresh=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок');
 assert.equal(refresh.hidden,false);
 await refresh.onclick();
 const newCard=host.children[1];
 assert.equal(player.src,'/audio');
 assert.equal(player.paused,false);
 newCard.children.find(child=>child.textContent==='Слушать этот урок').onclick();
 assert.equal(player.src,'/new-audio');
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
   this.tag=tag;this.tagName=tag.toUpperCase();this.children=[];this.listeners={};this.attributes={};
   this.hidden=false;this.paused=true;this.ended=false;this.currentTime=0;this.duration=5;this.playCalls=0;
  }
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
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
  scrollIntoView(){}
 }
 const host=new Element('section'),playerHost=new Element('section'),window=new Element('window');
 const values=shared.values,location={hash:'#a'};
 const mediaSession={metadata:null,setActionHandler(){},setPositionState(){}};
 window.navigator={mediaSession};window.MediaMetadata=class {constructor(value){Object.assign(this,value)}};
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
 let mode='ok',releasePending;
 const fetch=async path=>{
  if(mode==='network')throw Error('offline');
  if(mode==='auth')return {ok:false,status:401};
  const id=new URL(path,'http://localhost').searchParams.get('id');
  if(mode==='deferred')return new Promise(resolve=>{releasePending=()=>resolve({ok:true,json:async()=>episodes[id]})});
  if(mode==='deferred-auth')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:401})});
  if(mode==='deferred-forbidden')return new Promise(resolve=>{releasePending=()=>resolve({ok:false,status:403})});
  if(mode==='deferred-body')return {ok:true,json:()=>new Promise(resolve=>{releasePending=()=>resolve(episodes[id])})};
  return {ok:true,json:async()=>id?episodes[id]:{episodes:Object.values(episodes)}};
 };
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag),createTextNode:text=>({textContent:String(text)})},
  window,location,fetch,URL,setTimeout:()=>1,clearTimeout(){},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const navigate=async hash=>{location.hash=hash;window.emit('hashchange');await new Promise(resolve=>setImmediate(resolve))};
 const card=()=>host.children.find(child=>child.tag==='article');
 const listen=()=>card().children.find(child=>child.textContent==='Слушать этот урок').onclick();
 return {host,playerHost,window,values,episodes,mediaSession,audio:playerHost.children.find(child=>child.tag==='audio'),
  navigate,card,listen,setMode:value=>{mode=value},releasePending:()=>releasePending(),takePending:()=>releasePending};
}

test('one player survives navigation and switches only on play or transcript activation',async()=>{
 const page=await globalPlayerPage(),{audio,playerHost}=page;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 await page.navigate('');
 assert.equal(audio.paused,false);
 assert.equal(audio.src,'/a');
 await page.navigate('#b');
 assert.equal(audio.src,'/a');
 assert.equal(playerHost.children[0].textContent,'Episode A');
 assert.equal(audio.paused,false);
 page.listen();audio.emit('loadedmetadata');
 assert.equal(audio.src,'/b');
 assert.equal(playerHost.children[0].textContent,'Episode B');
 audio.currentTime=4;audio.emit('timeupdate');
 await page.navigate('#a');
 assert.equal(audio.src,'/b');
 page.listen();audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,2);
 await page.navigate('#b');
 const transcript=page.card().children.find(child=>child.className==='transcript');
 const plays=audio.playCalls;
 transcript.children[1].children[1].emit('click');
 assert.equal(audio.src,'/b');
 assert.equal(audio.playCalls,plays);
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,1.6);
 assert.equal(audio.playCalls,plays+1);
 await page.navigate('#a');await page.navigate('#b');
 assert.equal(playerHost.children.filter(child=>child.tag==='audio').length,1);
 assert.equal(playerHost.children.find(child=>child.tag==='audio'),audio);
 assert.equal(page.card().children.some(child=>child.textContent==='Слушать этот урок'&&!child.hidden),false);
});

test('invalid playable identity is reported even before a global player is active',async()=>{
 const page=await globalPlayerPage();
 page.episodes.b.active_revision=null;
 await page.navigate('#b');
 page.listen();
 const notice=page.card().children.find(child=>child.getAttribute?.('role')==='alert');
 assert.equal(notice.hidden,false);
 assert.match(notice.textContent,/Не удалось воспроизвести аудио/);
 assert.equal(page.audio.src,'');
 assert.equal(page.audio.playCalls,0);
});

test('only confirmed authentication loss stops playback and deletes saved positions',async()=>{
 const page=await globalPlayerPage(),{audio,values,mediaSession,playerHost}=page;
 page.listen();audio.emit('loadedmetadata');audio.currentTime=2;audio.emit('timeupdate');
 const controls=playerHost.children.find(child=>child.className==='player-controls');
 const speed=controls.children[2].children[0];speed.value='1.5';speed.onchange();
 values.set('hibiki.furiganaVisible','false');
 page.setMode('network');await page.navigate('');
 assert.equal(audio.src,'/a');
 assert.equal(audio.paused,false);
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
 const speed=first.playerHost.children.find(child=>child.className==='player-controls').children[2].children[0];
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
 assert.equal(page.audio.paused,false);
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
 assert.equal(page.audio.src,'/a');
 assert.equal(shared.signals,0);
 releaseBody();await new Promise(resolve=>setImmediate(resolve));
 assert.ok(page.card());
});

for(const ordering of ['synchronous','queued'])test(`${ordering} source reset events cannot overwrite saved positions during switching`,()=>{
 const values=new Map([['hibiki.playbackPositions',JSON.stringify({[JSON.stringify(['b',1])]:17})]]);
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 audio.pause=function(){this.paused=true;if(ordering==='synchronous')this.emit('pause')};
 audio.load=function(){this.currentTime=0;this.duration=NaN;this.readyState=0;if(ordering==='synchronous'){this.emit('seeking');this.emit('timeupdate')}};
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null});
 const a={id:'a',active_revision:1,audioUrl:'/a'},b={id:'b',active_revision:1,audioUrl:'/b'};
 player.activate(a);audio.duration=100;audio.emit('loadedmetadata');
 audio.currentTime=42;audio.emit('timeupdate');
 player.activate(b,{shouldPlay:false});
 audio.currentTime=0;audio.emit('pause');audio.emit('seeking');audio.emit('timeupdate');
 let saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(saved[JSON.stringify(['a',1])],42);
 assert.equal(saved[JSON.stringify(['b',1])],17);
 audio.duration=100;audio.readyState=1;audio.emit('loadedmetadata');audio.emit('timeupdate');
 assert.equal(audio.currentTime,17);
 saved=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(saved[JSON.stringify(['b',1])],17);
});

test('same-episode transcript activation waits for valid metadata',()=>{
 const values=new Map(),failures=[];
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();audio.duration=NaN;
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null,onFailure:reason=>failures.push(reason)});
 const episode={id:'a',active_revision:1,audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode,{shouldPlay:false});
 player.activate(episode,{position:1.6,timeline});
 assert.equal(audio.playCalls,0);
 assert.deepEqual(failures,[]);
 audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,1.6);
 assert.equal(audio.playCalls,1);
});

test('pre-metadata transcript intent is cancelled by pause, navigation or source switch',async()=>{
 for(const cancel of ['pause','navigation','source-switch','mismatch']){
  const page=await globalPlayerPage(),audio=page.audio;
  audio.duration=NaN;audio.readyState=0;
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
 const episode={id:'a',active_revision:1,audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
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
 const a={id:'a',active_revision:1,audioUrl:'/a'},b={id:'b',active_revision:1,audioUrl:'/b'},timeline=timedEpisode().audio_timeline;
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
 const episode={id:'a',active_revision:1,audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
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
 const episode={id:'a',active_revision:1,audioUrl:'/a'},timeline=timedEpisode().audio_timeline;
 player.activate(episode);audio.emit('loadedmetadata');
 audio.readyState=0;audio.duration=NaN;
 player.activate(episode,{position:1.6,timeline});
 audio.paused=true;audio.emit('pause');
 const plays=audio.playCalls;
 audio.readyState=1;audio.duration=5;audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,plays);
});

test('global player retains one audio element and isolates saved positions by revision',()=>{
 const values=new Map();
 const storage=()=>({
  getItem:key=>values.get(key)??null,
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
 });
 const audio=new FakeAudio();
 const changes=[];
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>null,onChange:e=>changes.push(e?.id??null)});
 const a={id:'a',active_revision:1,title:'A',audioUrl:'/a'};
 const b={id:'b',active_revision:1,title:'B',audioUrl:'/b'};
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
 player.activate({...a,active_revision:2,audioUrl:'/a2'},{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,0);
 assert.equal(audio.playCalls,playCalls);
 assert.deepEqual(changes,['a','b','a','a']);
 audio.currentTime=31;audio.emit('timeupdate');
 audio.ended=true;audio.emit('ended');
 audio.ended=false;
 player.activate(b,{shouldPlay:false});
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,17);
 player.activate({...a,active_revision:2,audioUrl:'/a2'},{shouldPlay:false});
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
 player.activate({id:'a',active_revision:1,audioUrl:'/a'},{shouldPlay:false});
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
 player.activate({id:'a',active_revision:1,audioUrl:'/a'},{position:1.6,timeline});
 audio.emit('loadedmetadata');
 assert.equal(audio.playCalls,0);
 assert.deepEqual(failures,['timing-unavailable']);
 audio.duration=5;
 player.activate({id:'b',active_revision:1,audioUrl:'/b'},{position:1.6,timeline});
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
  readDetail:async()=>({id:'a',active_revision:1,audioUrl:'/renewed'})});
 player.activate({id:'a',active_revision:1,audioUrl:'/a'});
 audio.emit('loadedmetadata');audio.currentTime=42;audio.emit('timeupdate');
 await audio.listeners.error[0].handler();
 audio.currentTime=0;audio.emit('timeupdate');
 const positions=JSON.parse(values.get('hibiki.playbackPositions'));
 assert.equal(positions[JSON.stringify(['a',1])],42);
 audio.emit('loadedmetadata');
 assert.equal(audio.currentTime,42);
});

test('explicit play can retry a failed source with a refreshed URL',async()=>{
 const values=new Map();
 const storage=()=>({getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)});
 const audio=new FakeAudio();
 const player=configureGlobalPlayer({audio,navigator:{},storage,readDetail:async()=>{throw Error('offline')}});
 const episode={id:'a',active_revision:1,audioUrl:'/expired'};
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
   episode:{id:'episode-a',active_revision:1,title:'Episode A'},
   readDetail:async()=>{details++;return {id:'episode-a',active_revision:1,audioUrl:'/api/audio?id=episode-a'}}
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

test('active revision mismatch stops recovery and reports that the lesson changed',async()=>{
 const failures=[];
 const audio=new FakeAudio();
 configureMediaSession({
  navigator:{},audio,episode:{id:'episode-a',active_revision:1},
  readDetail:async()=>({id:'episode-a',active_revision:2,audioUrl:'/audio-v2'}),
  onFailure:reason=>failures.push(reason)
 });
 await audio.listeners.error[0].handler();
 assert.equal(audio.loadCalls,0);
 assert.deepEqual(failures,['revision-changed']);
});

test('audio renewal remains available without Media Session or when metadata setup fails',async()=>{
 for(const [navigator,MediaMetadata] of [
  [{},undefined],
  [{mediaSession:{setActionHandler(){},setPositionState(){}}},class {constructor(){throw Error('unsupported metadata')}}]
 ]){
  const audio=new FakeAudio();
  configureMediaSession({
   navigator,MediaMetadata,audio,episode:{id:'episode-a',active_revision:1},
   readDetail:async()=>({id:'episode-a',active_revision:1,audioUrl:'/renewed'})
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
  episode:{id:'episode-a',active_revision:1},
  readDetail:()=>new Promise(resolve=>{resolveDetail=resolve})
 });
 const renewal=audio.listeners.error[0].handler();
 handlers.seekto({seekTime:73});
 audio.emit('seeking');
 handlers.pause();
 audio.emit('pause');
 resolveDetail({id:'episode-a',active_revision:1,audioUrl:'/renewed'});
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
  episode:{id:'episode-a',active_revision:1},
  readDetail:async()=>({id:'episode-a',active_revision:1,audioUrl:'/renewed'})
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
  navigator:{},audio,episode:{id:'episode-a',active_revision:1},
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
  navigator:{},audio,episode:{id:'episode-a',active_revision:1},
  readDetail:async()=>({id:'episode-a',active_revision:1,audioUrl:'/renewed'}),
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
  episode:{id:'episode-a',active_revision:1},
  readDetail:()=>new Promise(resolve=>{resolveDetail=resolve})
 });
 const renewal=audio.listeners.error[0].handler();
 controller.clear();
 resolveDetail({id:'episode-a',active_revision:1,audioUrl:'/renewed'});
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
  episode:{id:'episode-a',active_revision:1},
  readDetail:async()=>({id:'episode-a',active_revision:1,audioUrl:'/renewed'})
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
  if(path.includes('episode-a'))return new Promise(resolve=>{resolveFirst=()=>resolve({ok:true,json:async()=>({id:'episode-a',title:'Episode A',active_revision:1,categories:[],audioUrl:'/a',script:{utterances:[]}})})});
  return {ok:true,json:async()=>({id:'episode-b',title:'Episode B',active_revision:3,categories:[],audioUrl:'/b',script:{utterances:[]}})};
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
 host.children[1].children.find(child=>child.textContent==='Слушать этот урок').onclick();
 assert.equal(mediaSession.metadata.title,'Episode B');
 resolveFirst();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(mediaSession.metadata.title,'Episode B');
 assert.equal(host.children[1].children[0].textContent,'Episode B');
});

test('running detail without a job starts UI polling without replacing active audio',async()=>{
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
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
      id:'episode-a',revision:2,status:'running',active_revision:1,title:'Episode A',
      categories:[],audioUrl:'/audio-v1',script:{utterances:[]}
    })}),
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 assert.ok(card);
 const progress=card.children.find(child=>child.className==='render-progress');
 assert.ok(progress);
 assert.match(progress.children[0].textContent,/Озвучивание|Определение/);
 location.hash='';
 hashchange();
 await new Promise(resolve=>setImmediate(resolve));
});

test('initial render exposes the first playable revision without autoplay',async()=>{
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
   id:'episode-a',title:ready?'Episode rev2':'Episode rev1',revision:2,status:ready?'ready':'running',
   active_revision:ready?2:null,categories:[],audioUrl:ready?'/audio-v2':null,
   duration_ms:ready?6000:null,generated_at:ready?'2026-12-14T12:00:00Z':null,
   render_progress:{revision:2,status:ready?'ready':'running',stage:ready?'ready':'synthesizing',
    completed_fragments:ready?3:1,fragment_count:3,progress_version:ready?2:1},
   active_script:{utterances:[{locale:'ja-JP',text:'準備完了'}]},
   script:{utterances:[{locale:'ja-JP',text:ready?'準備完了':'準備中'}]}
  })};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
    window:{navigator:{mediaSession},MediaMetadata:class {constructor(value){Object.assign(this,value)}},addEventListener(){}},
    location:{hash:'#episode-a'},fetch,
    setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
    clearTimeout(id){timers.delete(id)},
    helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(host.children[1].children.some(child=>child.tag==='audio'),false);
 const poll=[...timers.values()][0];
 timers.clear();
 await poll();
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children[1];
 const player=playerHost.children.find(child=>child.tag==='audio');
 assert.equal(player.src,'');
 assert.equal(player.playCalls,0);
 assert.equal(player.paused,true);
 assert.equal(card.children[0].textContent,'Episode rev2');
 assert.equal(mediaSession.metadata,null);
 assert.match(card.children.find(child=>child.className==='meta').textContent,/0:06/);
 assert.match(card.children.find(child=>child.className==='transcript').children[1].children[0].textContent,/準備完了/);
 assert.equal(card.children.some(child=>child.tag==='button'&&child.textContent==='Обновить статус'),false);
 assert.equal(calls,3);
 card.children.find(child=>child.textContent==='Слушать этот урок').onclick();
 assert.equal(player.src,'/audio-v2');
 assert.equal(mediaSession.metadata.title,'Episode rev2');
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
  const audioAvailable=calls>2;
  return {ok:true,json:async()=>({
   id:'episode-a',title:'Episode A',revision:2,status:ready?'ready':'running',
   active_revision:ready?2:null,categories:[],audioUrl:audioAvailable?'/audio-v2':null,
   render_progress:{revision:2,status:ready?'ready':'running',stage:ready?'ready':'synthesizing',
    completed_fragments:ready?3:1,fragment_count:3,progress_version:ready?2:1},
   script:{utterances:[]}
  })};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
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
 let card=host.children[1];
 const refreshStatus=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить статус');
 assert.ok(refreshStatus);
 assert.equal(card.children.some(child=>child.tag==='audio'),false);
 await refreshStatus.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 card=host.children[1];
 assert.equal(players.length,0);
 assert.ok(card.children.some(child=>child.textContent==='Слушать этот урок'));
});

test('revision changes show an explicit refresh action instead of replacing episode audio',async()=>{
 let audioElement;
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false;this.paused=true;this.currentTime=12;this.duration=100}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  removeEventListener(event,handler){this.listeners[event]=(this.listeners[event]||[]).filter(item=>item!==handler)}
  emit(event){for(const handler of [...(this.listeners[event]||[])])handler()}
  set src(value){this._src=value;if(this.tag==='audio')audioElement=this}
  get src(){return this._src||''}
  play(){return Promise.resolve()}
 }
 const host=new Element('section'),playerHost=new Element('section');
 let calls=0;
 const fetch=async()=>({ok:true,json:async()=>({
  id:'episode-a',title:'Episode A',active_revision:++calls===1?1:2,
  categories:[],audioUrl:calls===1?'/audio-v1':'/audio-v2',script:{utterances:[]}
 })});
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(){}},
    location:{hash:'#episode-a'},
    fetch,helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 host.children[1].children.find(child=>child.textContent==='Слушать этот урок').onclick();
 audioElement.emit('error');
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children[1];
 const notice=playerHost.children.find(child=>child.tag==='p');
 const refresh=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок');
 assert.match(notice.textContent,/новая версия/i);
 assert.equal(refresh.hidden,false);
 assert.equal(audioElement.src,'/audio-v1');
});

for(const readyAudioAvailable of [true,false]) test(`queued revision activation keeps its refresh notice ${readyAudioAvailable?'with':'without'} the new audio URL`,async()=>{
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
 const timers=new Map();
 let nextTimer=0;
 const location={hash:'#episode-a'};
 const fetch=async()=>{
  const call=fetch.calls++;
  const ready=call>0;
  return {ok:true,json:async()=>({
   id:'episode-a',title:'Episode A',revision:3,status:ready?'ready':'running',
   active_revision:ready?3:2,categories:[],audioUrl:ready?(readyAudioAvailable?'/audio-v3':null):'/audio-v2',
   render_progress:{revision:3,status:ready?'ready':'running',stage:ready?'ready':'synthesizing',
    completed_fragments:ready?31:30,fragment_count:31,progress_version:ready?2:1},
   active_script:{utterances:[{locale:'ja-JP',text:ready?'新しい版':'古い版'}]},
   script:{utterances:[{locale:'ja-JP',text:'古い版'}]}
  })};
 };
 fetch.calls=0;
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
  window:{navigator:{},addEventListener(){}},location,fetch,
  setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
  clearTimeout(id){timers.delete(id)},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children[1];
 card.children.find(child=>child.textContent==='Слушать этот урок').onclick();
 const oldPlayer=players[0];
 assert.equal(oldPlayer.src,'/audio-v2');
 oldPlayer.currentTime=42;
 oldPlayer.emit('seeking');
 oldPlayer.paused=false;
 const initialTranscript=card.children.find(child=>child.className==='transcript');
 assert.match(initialTranscript.children[1].children[0].textContent,/古い版/);
 const poll=[...timers.values()][0];
 timers.clear();
 await poll();
 const notice=card.children.find(child=>child.tag==='div'&&child.className==='status');
 const refresh=card.children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок');
 assert.match(notice.textContent,/новая версия/i);
 assert.equal(refresh.hidden,false);
 oldPlayer.emit('loadedmetadata');
 assert.equal(refresh.hidden,false);
 assert.equal(oldPlayer.src,'/audio-v2');
 assert.equal(oldPlayer.currentTime,42);
 assert.equal(oldPlayer.paused,false);
 assert.equal(card.children.find(child=>child.className==='transcript'),initialTranscript);
 if(!readyAudioAvailable)return;
 await refresh.onclick();
 assert.equal(oldPlayer.src,'/audio-v2');
 assert.equal(oldPlayer.currentTime,42);
 assert.equal(oldPlayer.paused,false);
 host.children[1].children.find(child=>child.textContent==='Слушать этот урок').onclick();
 assert.equal(oldPlayer.src,'/audio-v3');
 assert.match(host.children[1].children.find(child=>child.className==='transcript').children[1].children[0].textContent,/新しい版/);
});

test('ready active revision does not offer a redundant refresh action',async()=>{
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.attributes={};this.hidden=false}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(name,value){this.attributes[name]=value}
  getAttribute(name){return this.attributes[name]}
  addEventListener(event,handler){(this.listeners[event]??=[]).push(handler)}
  set src(value){this._src=value}
  get src(){return this._src||''}
 }
 const host=new Element('section');
 const timers=new Map();
 let nextTimer=0;
 const html=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 runInNewContext(html,{
  document:{querySelector:()=>host,createElement:tag=>new Element(tag)},
  window:{navigator:{},addEventListener(){}},location:{hash:'#episode-a'},
  fetch:async()=>({ok:true,json:async()=>({
   id:'episode-a',title:'Episode A',revision:2,active_revision:2,status:'ready',
   categories:[],audioUrl:'/audio-v2',
   render_progress:{revision:2,status:'ready',stage:'ready',completed_fragments:31,fragment_count:31,progress_version:2},
   script:{utterances:[]}
  })}),
  setTimeout(callback){const id=++nextTimer;timers.set(id,callback);return id},
  clearTimeout(id){timers.delete(id)},
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const poll=[...timers.values()][0];
 timers.clear();
 await poll();
 const refresh=host.children[1].children.find(child=>child.tag==='button'&&child.textContent==='Обновить урок');
 assert.equal(refresh.hidden,true);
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
  return {ok:true,json:async()=>({id:'episode-a',title:'Episode A',active_revision:1,categories:[],audioUrl:`/audio-${calls}`,script:{utterances:[]}})};
 };
 runInNewContext((await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;'),{
    document:{querySelector:selector=>selector==='#player'?playerHost:host,createElement:tag=>new Element(tag)},
    window:{navigator:{},addEventListener(_name,handler){hashchange=handler}},
    location,
    fetch,helpers:{formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}
   });
 await new Promise(resolve=>setImmediate(resolve));
 host.children[1].children.find(child=>child.textContent==='Слушать этот урок').onclick();
 const original=players[0];
 assert.ok(original,JSON.stringify(host.children.map(child=>child.textContent)));
 original.currentTime=63;
 original.emit('seeking');
 original.paused=false;
 original.emit('play');
 original.emit('error');
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children[1];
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
 const host=new Element('section');
 const script=(await readFile(new URL('../index.html',import.meta.url),'utf8'))
  .match(/<script type="module">([\s\S]*?)<\/script>/)[1]
  .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds} from "./ui.mjs";',
   'const {formatDuration,formatGeneratedAt,transcriptBlocks,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds}=helpers;');
 const helpers={formatDuration,formatGeneratedAt,transcriptBlocks,configureMediaSession,mergeRenderProgress,formatRenderProgress,setProgressBarWidth,createRenderProgressPoller,transcriptTimeline,configureTranscriptNavigation,configureGlobalPlayer,playbackSpeeds};
 const render=async()=>{
  runInNewContext(script,{
   document:{querySelector:()=>host,createElement:tag=>new Element(tag),createTextNode:text=>({tag:'#text',textContent:String(text)})},
   window,location:{hash:'#episode'},fetch:async()=>({ok:true,json:async()=>response}),
   setTimeout:()=>1,clearTimeout(){},helpers
  });
  await new Promise(resolve=>setImmediate(resolve));
  return host.children.find(child=>child.className==='card');
 };
 const source='日本語 <img src=x onerror=alert(1)>';
 response={id:'episode',title:'Episode',description:'',categories:[],status:'ready',revision:1,active_revision:1,audioUrl:null,
  script:{utterances:[{id:'ja',locale:'ja-JP',text:source,readingAnnotations:[{start:0,end:3,surface:'日本語',kana:'にほんご'}]}]}};
 let card=await render();
 let transcript=card.children.find(child=>child.className==='transcript');
 let toggle=transcript.children[0].children.find(child=>child.tag==='button');
 const japanese=transcript.children[1].children[0];
 const ruby=japanese.children.find(child=>child.tag==='ruby');
 assert.equal(transcript.getAttribute('data-furigana-visible'),'true');
 assert.equal(toggle.textContent,'Скрыть фуригану');
 assert.equal(toggle.getAttribute('aria-pressed'),'true');
 assert.equal(ruby.children[0].tag,'rb');
 assert.equal(ruby.children[0].textContent,'日本語');
 assert.equal(ruby.children[1].tag,'rt');
 assert.equal(ruby.children[1].textContent,'にほんご');
 assert.equal(japanese.children.some(child=>child.tag==='img'),false);
 assert.equal(japanese.children.at(-1).textContent,' <img src=x onerror=alert(1)>');
 assert.equal(response.script.utterances[0].text,source);
 toggle.onclick();
 assert.equal(transcript.getAttribute('data-furigana-visible'),'false');
 assert.equal(toggle.getAttribute('aria-pressed'),'false');
 assert.equal(toggle.textContent,'Показать фуригану');
 assert.equal(values.get('hibiki.furiganaVisible'),'false');

 card=await render();
 transcript=card.children.find(child=>child.className==='transcript');
 toggle=transcript.children[0].children.find(child=>child.tag==='button');
 assert.equal(transcript.getAttribute('data-furigana-visible'),'false');
 assert.equal(toggle.textContent,'Показать фуригану');

 response={...response,script:{utterances:[{id:'plain',locale:'ja-JP',text:'古いスクリプト。'}]}};
 card=await render();
 transcript=card.children.find(child=>child.className==='transcript');
 assert.equal(transcript.children[0].children.some(child=>child.tag==='button'),false);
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
  card=await render();
  assert.ok(card,'invalid annotations do not prevent episode display');
  transcript=card.children.find(child=>child.className==='transcript');
  assert.equal(transcript.children[1].children[0].textContent,canonical);
  assert.equal(transcript.children[1].children[0].children.length,0);
  assert.ok(transcript.children.some(child=>child.textContent?.includes('фуриганы недоступны')));
 }
});
