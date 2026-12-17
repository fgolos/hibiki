// Presentation-only formatting. Never change the stored script or the audio.
export function formatDuration(ms) {
  if (ms == null || ms === '' || !Number.isFinite(Number(ms)) || Number(ms) < 0) return '';
  const seconds = Math.round(Number(ms) / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
}
export function formatGeneratedAt(value, {compact=false} = {}) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day:'2-digit', month:'short', year:'numeric',
    ...(!compact && {hour:'2-digit', minute:'2-digit'})
  }).format(date);
}
export function mergeRenderProgress(current,incoming) {
  if(!incoming || typeof incoming !== 'object')return current??null;
  if(typeof incoming.job_id!=='string'||!incoming.job_id)return current??null;
  if(!current || typeof current !== 'object')return incoming;
  if(current.job_id!==incoming.job_id)return incoming;
  const currentVersion=Number.isSafeInteger(current.progress_version)?current.progress_version:-1;
  const incomingVersion=Number.isSafeInteger(incoming.progress_version)?incoming.progress_version:-1;
  if(incomingVersion<currentVersion)return current;
  if(incomingVersion===currentVersion){
    if((incoming.completed_fragments??0)<(current.completed_fragments??0))return {...incoming,completed_fragments:current.completed_fragments};
  }
  const completed=Math.max(Number(current.completed_fragments)||0,Number(incoming.completed_fragments)||0);
  const fragmentCount=Math.max(Number(current.fragment_count)||0,Number(incoming.fragment_count)||0);
  return {...incoming,completed_fragments:Math.min(completed,fragmentCount||completed),fragment_count:fragmentCount||incoming.fragment_count};
}
export function formatRenderProgress(progress) {
  if(!progress || typeof progress !== 'object')return {indeterminate:true,label:'Состояние озвучивания неизвестно.'};
  if(progress.status==='failed'||progress.stage==='failed')return {indeterminate:true,label:'Ошибка озвучивания.'};
  if(progress.status==='unknown'||progress.stage==='unknown')return {indeterminate:true,label:'Состояние озвучивания уточняется.'};
  if(progress.status==='ready'||progress.stage==='ready')return {percent:100,indeterminate:false,label:'Готово · 100%'};
  if(progress.status==='queued'||progress.stage==='queued')return {indeterminate:true,label:'В очереди'};
  if(progress.stage==='assembling')return {indeterminate:true,label:'Сборка аудио…'};
  if(progress.stage==='uploading')return {indeterminate:true,label:'Сохранение аудио…'};
  if(progress.stage==='activating')return {indeterminate:true,label:'Активация урока…'};
  const completed=Math.max(0,Number(progress.completed_fragments)||0);
  const total=Number(progress.fragment_count);
  if(!Number.isSafeInteger(total)||total<=0){
    return {indeterminate:true,label:'Определение прогресса озвучивания…'};
  }
  const percent=Math.min(99,Math.floor(completed/total*100));
  return {percent,indeterminate:false,label:`Озвучивание · ${completed} из ${total} фрагментов · ${percent}%`};
}

export function setProgressBarWidth(bar,percent){
  if(!bar?.style)return;
  const value=Math.min(100,Math.max(0,Number(percent)||0));
  bar.style.width=value+'%';
}

export function createRenderProgressPoller({
  episodeId,
  initialProgress,
  readDetail,
  onUpdate,
  onPollError,
  shouldStop,
  maxPolls=300,
  onPollLimit,
  intervalMs=2000,
  setTimer=setTimeout,
  clearTimer=clearTimeout
}={}){
  let stopped=false;
  let timer=null;
  let snapshot=initialProgress??null;
  let pollCount=0;
  const stop=()=>{
    stopped=true;
    if(timer!==null)clearTimer(timer);
    timer=null;
  };
  const schedule=()=>{if(!stopped&&timer===null)timer=setTimer(poll,intervalMs)};
  const poll=async()=>{
    if(stopped)return;
    timer=null;
    pollCount++;
    try{
      const data=await readDetail();
      if(stopped)return;
      if(data?.id!==episodeId)throw new Error('Episode identity mismatch');
      if(data.render_progress)snapshot=mergeRenderProgress(snapshot,data.render_progress);
      onUpdate?.(data,snapshot);
      if(stopped)return;
      if((typeof shouldStop==='function'&&shouldStop(data,snapshot))||
        !['queued','running'].includes(data.status)||snapshot?.stage==='unknown'||
        ['ready','failed'].includes(snapshot?.status)){
        stop();
        return;
      }
      if(pollCount>=maxPolls){stop();onPollLimit?.();return}
      schedule();
    }catch(error){
      if(stopped)return;
      onPollError?.(error);
      if(pollCount>=maxPolls){stop();onPollLimit?.();return}
      schedule();
    }
  };
  const active=['queued','running'].includes(initialProgress?.status)&&initialProgress?.stage!=='unknown';
  if(active)schedule();
  else stopped=true;
  return {start:schedule,stop,poll};
}
const normal = s => s.normalize('NFC').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru');
// Merge only exact adjacent repeats of a displayed translation. Preserve intentional
// repetitions elsewhere and all additional commentary. No fuzzy text matching.
export function transcriptBlocks(utterances) {
  const rows=[];
  for(let i=0;i<utterances.length;i++){
    const u=utterances[i], next=utterances[i+1];
    if(u.locale==='ru-RU' && next?.locale==='ja-JP' && next.translation && normal(u.text)===normal(next.translation)){
      rows.push({...u});
      rows.push({...next,translation:undefined});
      i++;continue;
    }
    if(u.locale==='ja-JP' && u.translation && next?.locale==='ru-RU' && !next.translation){
      const translation=u.translation.trim(), spoken=next.text.trim();
      const a=normal(translation),b=normal(spoken);
      // Prefix matching across a sentence boundary only; never hide a different sentence.
      if(b===a || (b.startsWith(a+' ') && /[.!?…]$/.test(a))){
        const rest=spoken.slice(translation.length).trim();
        // Only slice raw text if the prefix is also identical ignoring case.
        if(normal(spoken.slice(0,translation.length))===a){
          rows.push({...u,utteranceIds:[u.id,next.id].filter(id=>typeof id==='string'),explanation:rest||undefined});
          i++;continue;
        }
      }
    }
    rows.push({...u});
  }
  return rows;
}

export function transcriptTimeline(episode) {
  const timeline=episode?.audio_timeline;
  const script=episode?.script;
  if(!episode?.audioUrl||episode.status!=='ready'||
    !timeline||timeline.version!==1||
    (timeline.episodeId!==undefined&&timeline.episodeId!==episode.id)||
    !Number.isSafeInteger(timeline.sampleRate)||timeline.sampleRate<=0||
    !Number.isSafeInteger(timeline.totalFrames)||timeline.totalFrames<=0||
    (timeline.codecPaddingFrames!==undefined&&
      (timeline.sampleRate!==24000||!Number.isSafeInteger(timeline.codecPaddingFrames)||
       timeline.codecPaddingFrames<0||timeline.codecPaddingFrames>1152||
       timeline.codecPaddingFrames>=timeline.totalFrames))||
    !/^[a-f0-9]{64}$/i.test(timeline.audioSha256??'')||timeline.audioSha256!==episode.audio_sha256||
    !Array.isArray(script?.utterances)||!Array.isArray(timeline.segments)||
    !script.utterances.length||timeline.segments.length!==script.utterances.length)return null;
  const ids=new Set();
  let end=0;
  for(const [index,segment] of timeline.segments.entries()){
    const id=script.utterances[index]?.id;
    if(typeof id!=='string'||!id||ids.has(id)||segment?.utteranceId!==id)return null;
    const positions=[segment.startFrame,segment.speechEndFrame,segment.cueEndFrame,segment.endFrame];
    if(positions.some(value=>!Number.isSafeInteger(value))||
      segment.startFrame<end||segment.startFrame>=segment.speechEndFrame||
      segment.speechEndFrame>segment.cueEndFrame||segment.cueEndFrame>segment.endFrame||
      segment.endFrame>timeline.totalFrames)return null;
    ids.add(id);
    end=segment.endFrame;
  }
  return timeline;
}

function transcriptDurationMatches(timeline,duration){
  // MP3 browsers may report encoded MPEG frames, including the Xing frame and gapless delay/padding.
  const tolerance=timeline.codecPaddingFrames!==undefined?2304:2;
  return Math.abs(duration*timeline.sampleRate-timeline.totalFrames)<=tolerance;
}

export function transcriptAtTime(timeline,seconds) {
  if(!timeline||!Number.isFinite(seconds)||seconds<0)return null;
  const frame=seconds*timeline.sampleRate;
  return timeline.segments.find(segment=>frame>=segment.startFrame&&frame<segment.endFrame)?.utteranceId??null;
}

export function configureTranscriptNavigation({audio,timeline,buttons,window,follow,initialFollowing=true,onFollowingChange=()=>{},onFailure,onReady=()=>{},onPlaybackConfirmed=()=>{},onPendingActivate,visibleBottom=()=>window.innerHeight}) {
  let following=initialFollowing,activeId=null,valid=true,ready=false,active=true,playRequest=0;
  follow.checked=following;
  follow.disabled=true;
  for(const button of buttons.values())button.disabled=typeof onPendingActivate!=='function';
  const listeners=[];
  const listen=(target,type,handler)=>{
    target.addEventListener(type,handler);
    listeners.push(()=>target.removeEventListener(type,handler));
  };
  const followCurrent=(force=false)=>{
    const button=buttons.get(activeId);
    if(button&&following&&(force||!audio.paused)){
      const rect=button.getBoundingClientRect();
      if(rect.top<0||rect.bottom>visibleBottom())button.scrollIntoView({block:'nearest',behavior:'auto'});
    }
  };
  const highlight=()=>{
    const id=valid&&ready?transcriptAtTime(timeline,audio.currentTime):null;
    if(id===activeId)return;
    if(activeId)buttons.get(activeId)?.removeAttribute('aria-current');
    activeId=id;
    const button=buttons.get(id);
    if(button){
      button.setAttribute('aria-current','true');
      followCurrent();
    }
  };
  const suspend=event=>{
    if(event?.target?.closest?.('#player'))return;
    if(!valid||!ready||!following)return;
    following=false;
    follow.checked=false;
    onFollowingChange(false);
  };
  const disableTiming=()=>{
    valid=false;
    ready=false;
    for(const button of buttons.values())button.disabled=true;
    follow.disabled=true;
    highlight();
    onFailure('timing-unavailable');
  };
  const checkDuration=()=>{
    if(audio.readyState!==undefined&&audio.readyState<1)return;
    if(!Number.isFinite(audio.duration))return;
    if(!transcriptDurationMatches(timeline,audio.duration)){
      disableTiming();
    }else if(valid){
      ready=true;
      follow.disabled=false;
      for(const button of buttons.values())button.disabled=false;
      onReady();
      highlight();
    }
  };
  const onKey=event=>{
    if(event.defaultPrevented)return;
    if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(event.key)&&
      !['INPUT','TEXTAREA','SELECT'].includes(event.target?.tagName)&&
      !(event.key===' '&&event.target?.tagName==='BUTTON'))suspend();
  };
  const onPointer=event=>{
    if(event.target===window.document.documentElement||event.target===window.document.body)suspend();
  };
  listen(window,'wheel',suspend);
  listen(window,'touchmove',suspend);
  listen(window,'keydown',onKey);
  listen(window,'pointerdown',onPointer);
  listen(audio,'timeupdate',highlight);
  listen(audio,'seeking',highlight);
  listen(audio,'play',()=>{highlight();followCurrent()});
  listen(audio,'playing',()=>{if(!audio.paused&&!audio.ended){playRequest++;onPlaybackConfirmed()}});
  listen(audio,'pause',()=>{playRequest++});
  listen(audio,'loadedmetadata',()=>{
    if(audio.readyState!==undefined&&audio.readyState<1)return;
    if(Number.isFinite(audio.duration))checkDuration();
    else disableTiming();
  });
  listen(follow,'change',()=>{
    following=follow.checked;
    onFollowingChange(following);
    highlight();
    if(following)followCurrent(true);
  });
  for(const segment of timeline.segments){
    const button=buttons.get(segment.utteranceId);
    listen(button,'click',()=>{
      if(!valid)return;
      if(typeof onPendingActivate==='function'){onPendingActivate(segment.startFrame/timeline.sampleRate);return}
      if(!ready)return;
      try{
        audio.currentTime=segment.startFrame/timeline.sampleRate;
        highlight();
        const request=++playRequest;
        const playback=audio.play();
        playback?.catch?.(error=>{if(active&&request===playRequest)onFailure(playbackFailureReason(error))});
      }catch(error){
        onFailure(playbackFailureReason(error));
      }
    });
  }
  checkDuration();
  highlight();
  return {clear(){active=false;playRequest++;for(const remove of listeners)remove()}};
}

const playbackFailureReason=error=>error?.name==='NotAllowedError'?'playback-blocked':'playback-failed';

export function configureMediaSession({navigator,MediaMetadata,audio,episode,readDetail,onFailure,onPlayRequest=()=>false,onPauseRequest=()=>{},artworkUrl='/hibiki-artwork.svg?v=2'}={}) {
  const mediaSession=navigator?.mediaSession;
  const episodeId=episode?.id;
  const audioHash=episode?.audio_sha256;
  let active=true;
  let renewing=false;
  let renewalAttempted=false;
  let recovery=null;
  let lastPosition=Number.isFinite(audio.currentTime)?audio.currentTime:0;
  const actionHandlers={};
  let restoreListener=null;
  let playRequest=0;

  if(mediaSession && typeof MediaMetadata==='function'){
    try{
      mediaSession.metadata=new MediaMetadata({
        title:episode?.title||'Hibiki',
        artist:'Hibiki',
        album:'Японский аудиокласс',
        artwork:[{src:artworkUrl,sizes:'512x512',type:'image/svg+xml'}]
      });
      mediaSession.playbackState='paused';
    }catch{
      try{mediaSession.metadata=null}catch{}
    }
  }
  const setPlaybackState=state=>{try{if(mediaSession)mediaSession.playbackState=state}catch{}};
  const setPlaybackPosition=()=>{
    if(typeof mediaSession?.setPositionState!=='function')return;
    const duration=recovery?.duration??audio.duration;
    if(!Number.isFinite(duration)||duration<=0)return;
    const position=recovery?.position??audio.currentTime;
    try{
      mediaSession.setPositionState({
        duration,
        playbackRate:audio.playbackRate||1,
        position:Math.min(Math.max(Number.isFinite(position)?position:0,0),duration)
      });
    }catch{}
  };
  const setRecoveryIntent=shouldPlay=>{
    if(recovery)recovery.shouldPlay=shouldPlay;
  };
  const seekTo=position=>{
    if(!active||!Number.isFinite(position))return;
    const duration=recovery?.duration??audio.duration;
    if(!Number.isFinite(duration)||duration<=0)return;
    const target=Math.min(Math.max(position,0),duration);
    if(recovery)recovery.position=target;
    try{audio.currentTime=target}catch{notifyFailure('seek-failed');return}
    if(!recovery)lastPosition=target;
    setPlaybackPosition();
  };
  const seek=offset=>{
    const position=recovery?.position??(Number.isFinite(audio.currentTime)?audio.currentTime:lastPosition);
    seekTo(position+(offset||0));
  };
  const requestPlay=()=>{
    if(!active||onPlayRequest())return;
    if(recovery){recovery.shouldPlay=true;return}
    const request=++playRequest;
    const fail=error=>{if(active&&request===playRequest)notifyFailure(playbackFailureReason(error))};
    try{audio.play?.()?.catch?.(fail)}
    catch(error){fail(error)}
  };
  const requestPause=()=>{
    if(!active)return;
    playRequest++;
    onPauseRequest();
    if(recovery)recovery.shouldPlay=false;
    audio.pause?.();
  };
  if(mediaSession && typeof mediaSession.setActionHandler==='function'){
    Object.assign(actionHandlers,{
      play:requestPlay,
      pause:requestPause,
      seekbackward:details=>seek(-(details?.seekOffset||15)),
      seekforward:details=>seek(details?.seekOffset||15),
      seekto:details=>seekTo(details?.seekTime)
    });
    for(const [action,handler] of Object.entries(actionHandlers)){
      try{mediaSession.setActionHandler(action,handler)}catch{}
    }
  }
  const onPlay=()=>{
    if(!active)return;
    setRecoveryIntent(true);
    setPlaybackState('playing');
    if(!recovery&&Number.isFinite(audio.currentTime))lastPosition=audio.currentTime;
    setPlaybackPosition();
  };
  const onPlaying=()=>{if(!audio.paused&&!audio.ended)playRequest++};
  const onPause=()=>{
    if(!active)return;
    if(recovery?.internalPause)recovery.internalPause=false;
    else setRecoveryIntent(false);
    setPlaybackState('paused');
    setPlaybackPosition();
  };
  const onSeeking=()=>{
    if(!active||!Number.isFinite(audio.currentTime))return;
    lastPosition=audio.currentTime;
    if(recovery)recovery.position=audio.currentTime;
    setPlaybackPosition();
  };
  const onTimeUpdate=()=>{
    if(!active)return;
    if(Number.isFinite(audio.currentTime)&&(!recovery||!recovery.sourceReplaced)){
      lastPosition=audio.currentTime;
      if(recovery)recovery.position=audio.currentTime;
    }
    setPlaybackPosition();
  };
  const onLoaded=()=>{
    renewing=false;
    renewalAttempted=false;
    if(recovery&&Number.isFinite(audio.duration))recovery.duration=audio.duration;
    setPlaybackPosition();
  };
  const onRateChange=()=>setPlaybackPosition();
  const notifyFailure=reason=>{if(active&&typeof onFailure==='function')onFailure(reason)};
  const onError=async()=>{
    if(!active||renewing)return;
    playRequest++;
    if(renewalAttempted){
      if(recovery){
        lastPosition=recovery.position;
        if(restoreListener)audio.removeEventListener('loadedmetadata',restoreListener);
        restoreListener=null;
        recovery.restoreListener=null;
        recovery=null;
        notifyFailure('renewal-failed');
      }
      return;
    }
    renewing=true;
    renewalAttempted=true;
    recovery={
      position:Number.isFinite(audio.currentTime)?audio.currentTime:lastPosition,
      duration:Number.isFinite(audio.duration)?audio.duration:undefined,
      shouldPlay:!audio.paused&&!audio.ended,
      sourceReplaced:false,
      internalPause:false,
      restoreListener:null
    };
    lastPosition=recovery.position;
    try{
      let data;
      try{
        if(typeof readDetail!=='function')throw new Error('Episode detail is unavailable');
        data=await readDetail();
      }catch{
        if(active){
          lastPosition=recovery?.position??lastPosition;
          recovery=null;
          notifyFailure('renewal-failed');
        }
        return;
      }
      if(!active)return;
      const identityMatches=typeof episodeId==='string'&&data?.id===episodeId;
      const artifactMatches=typeof audioHash==='string'&&data?.audio_sha256===audioHash;
      if(!data?.audioUrl||!identityMatches||!artifactMatches){
        lastPosition=recovery.position;
        recovery=null;
        notifyFailure(identityMatches&&!artifactMatches?'audio-changed':'renewal-failed');
        return;
      }
      const pendingRecovery=recovery;
      restoreListener=()=>{
        if(!active||recovery!==pendingRecovery)return;
        restoreListener=null;
        pendingRecovery.restoreListener=null;
        if(Number.isFinite(audio.duration)&&audio.duration>0){
          pendingRecovery.duration=audio.duration;
          pendingRecovery.position=Math.min(Math.max(pendingRecovery.position,0),audio.duration);
        }
        try{audio.currentTime=pendingRecovery.position}catch{}
        const shouldPlay=pendingRecovery.shouldPlay;
        recovery=null;
        lastPosition=pendingRecovery.position;
        setPlaybackPosition();
        if(shouldPlay)requestPlay();
      };
      pendingRecovery.restoreListener=restoreListener;
      audio.addEventListener('loadedmetadata',restoreListener,{once:true});
      try{
        pendingRecovery.sourceReplaced=true;
        if(!audio.paused){
          pendingRecovery.internalPause=true;
          audio.pause?.();
        }
        audio.src=data.audioUrl;
        audio.load?.();
      }catch{
        audio.removeEventListener('loadedmetadata',restoreListener);
        restoreListener=null;
        pendingRecovery.restoreListener=null;
        lastPosition=pendingRecovery.position;
        recovery=null;
        notifyFailure('renewal-failed');
      }
    }finally{
      renewing=false;
    }
  };
  audio.addEventListener('play',onPlay);
  audio.addEventListener('playing',onPlaying);
  audio.addEventListener('pause',onPause);
  audio.addEventListener('seeking',onSeeking);
  audio.addEventListener('timeupdate',onTimeUpdate);
  audio.addEventListener('loadedmetadata',onLoaded);
  audio.addEventListener('ratechange',onRateChange);
  audio.addEventListener('error',onError);
  return {
    seekBy:seek,
    seekTo,
    requestPlay,requestPause,
    getPosition(){return recovery?.position??audio.currentTime},
    clear({pause=true}={}){
      if(!active)return;
      active=false;
      playRequest++;
      for(const action of Object.keys(actionHandlers)){
        try{mediaSession.setActionHandler(action,null)}catch{}
      }
      try{mediaSession.metadata=null}catch{}
      setPlaybackState('none');
      try{mediaSession?.setPositionState?.()}catch{}
      for(const [event,handler] of [
        ['play',onPlay],['playing',onPlaying],['pause',onPause],['seeking',onSeeking],
        ['timeupdate',onTimeUpdate],['loadedmetadata',onLoaded],['ratechange',onRateChange],['error',onError]
      ])audio.removeEventListener(event,handler);
      if(restoreListener)audio.removeEventListener('loadedmetadata',restoreListener);
      restoreListener=null;
      recovery=null;
      if(pause)audio.pause?.();
      audio.removeAttribute?.('src');
      audio.load?.();
    }
  };
}

const positionStorageKey='hibiki.playbackPositions';
const speedStorageKey='hibiki.playbackSpeed';
const legacyPositionImportedKey=episode=>JSON.stringify([episode.id,'legacy-resume-imported']);
export const playbackSpeeds=Object.freeze([0.75,1,1.25,1.5,2]);

export function configureGlobalPlayer({audio,navigator,MediaMetadata,storage,readDetail,onChange=()=>{},onFailure=()=>{},onPlaybackConfirmed=()=>{}}) {
  let active=null,media=null,pendingPosition=null,pendingTranscript=null,completed=false,failed=false,failureReason=null;
  const withStorage=(operation,fallback)=>{
    try{return operation(storage())}
    catch{onFailure('storage-unavailable');return fallback}
  };
  const positions=()=>withStorage(store=>{
    const raw=store.getItem(positionStorageKey);
    if(raw===null)return {};
    const value=JSON.parse(raw);
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid positions');
    return value;
  },null);
  const key=episode=>episode.id;
  const savedPosition=episode=>{
    const values=positions();
    if(!values)return 0;
    let value=values[key(episode)];
    const migrationKey=legacyPositionImportedKey(episode);
    if(value===undefined&&values[migrationKey]!==true&&typeof episode.legacy_resume_key==='string'){
      let legacy;
      try{legacy=JSON.parse(episode.legacy_resume_key)}catch{onFailure('storage-unavailable');return 0}
      if(Array.isArray(legacy)&&legacy.length===2&&legacy[0]===episode.id&&
        Number.isSafeInteger(legacy[1])&&legacy[1]>0){
        value=values[episode.legacy_resume_key];
        if(value===undefined||(Number.isFinite(value)&&value>=0)){
          if(value!==undefined)values[key(episode)]=value;
          values[migrationKey]=true;
          const verified=withStorage(store=>{
            store.setItem(positionStorageKey,JSON.stringify(values));
            const persisted=JSON.parse(store.getItem(positionStorageKey));
            if(persisted?.[migrationKey]!==true||
              (value!==undefined&&persisted?.[key(episode)]!==value))throw new Error('Resume migration was not persisted');
            return true;
          },false);
          if(!verified){
            delete values[migrationKey];
            if(value!==undefined)delete values[key(episode)];
          }
        }
      }
    }
    if(value===undefined)return 0;
    if(Number.isFinite(value)&&value>=0)return value;
    onFailure('storage-unavailable');return 0;
  };
  const writePosition=(episode,position)=>{
    const values=positions();
    if(!values)return;
    if(position===null){
      delete values[key(episode)];
      if(typeof episode.legacy_resume_key==='string')values[legacyPositionImportedKey(episode)]=true;
    }
    else values[key(episode)]=position;
    withStorage(store=>store.setItem(positionStorageKey,JSON.stringify(values)),undefined);
  };
  const forgetEpisode=episode=>{
    if(active?.id===episode?.id)clear();
    const values=positions();
    if(!values)return false;
    for(const storedKey of Object.keys(values)){
      if(storedKey===episode?.id){delete values[storedKey];continue}
      try{if(JSON.parse(storedKey)?.[0]===episode?.id)delete values[storedKey]}catch{}
    }
    return withStorage(store=>{store.setItem(positionStorageKey,JSON.stringify(values));return true},false);
  };
  const save=()=>{
    if(!active||pendingPosition!==null||completed)return;
    if(audio.ended){writePosition(active,null);return}
    const position=media?.getPosition()??audio.currentTime;
    if(Number.isFinite(position)&&position>=0)writePosition(active,position);
  };
  const readSpeed=()=>withStorage(store=>{
    const raw=store.getItem(speedStorageKey);
    if(raw===null)return 1;
    const value=Number(raw);
    if(!playbackSpeeds.includes(value))throw new Error('Invalid playback speed');
    return value;
  },1);
  let speed=readSpeed();
  audio.playbackRate=speed;
  const setSpeed=value=>{
    const next=Number(value);
    if(!playbackSpeeds.includes(next)){onFailure('invalid-speed');return}
    speed=next;
    audio.playbackRate=next;
    withStorage(store=>store.setItem(speedStorageKey,String(next)),undefined);
  };
  const bounded=position=>Number.isFinite(audio.duration)&&audio.duration>0
    ?Math.min(Math.max(position,0),audio.duration):Math.max(position,0);
  const mediaFailure=reason=>{
    if(['renewal-failed','audio-changed','playback-failed','playback-blocked'].includes(reason)){failed=true;failureReason=reason}
    onFailure(reason);
    if(active)onChange(active);
  };
  const play=()=>media?.requestPlay();
  const onPlaying=()=>{
    if(!active||audio.paused||audio.ended)return;
    const wasFailed=failed&&failureReason!=='audio-changed';
    if(wasFailed){failed=false;failureReason=null}
    onPlaybackConfirmed();
    if(wasFailed)onChange(active);
  };
  const onLoaded=()=>{
    if(audio.readyState!==undefined&&audio.readyState<1)return;
    if(!active||pendingPosition===null||!Number.isFinite(audio.duration)||audio.duration<=0)return;
    if(pendingTranscript&&!transcriptDurationMatches(pendingTranscript,audio.duration)){
      pendingPosition=null;
      pendingTranscript=null;
      onFailure('timing-unavailable');
      return;
    }
    const position=bounded(pendingPosition);
    pendingPosition=null;
    try{audio.currentTime=position}catch{pendingTranscript=null;onFailure('seek-failed');return}
    if(pendingTranscript){pendingTranscript=null;play()}
  };
  const onSeeking=()=>{
    if(pendingTranscript===null&&pendingPosition!==null&&
      (audio.readyState===undefined||audio.readyState>=1)&&Number.isFinite(audio.currentTime)&&
      Math.abs(audio.currentTime-pendingPosition)>0.01)pendingPosition=null;
    if(completed&&audio.currentTime<audio.duration)completed=false;
  };
  const onEnded=()=>{if(active){completed=true;pendingPosition=null;writePosition(active,null)}};
  const cancelPendingTranscript=()=>{
    if(!pendingTranscript)return;
    pendingTranscript=null;
    pendingPosition=active?savedPosition(active):null;
  };
  const onPause=()=>{
    cancelPendingTranscript();
    save();
  };
  audio.addEventListener('loadedmetadata',onLoaded);
  audio.addEventListener('playing',onPlaying);
  audio.addEventListener('seeking',onSeeking);
  audio.addEventListener('timeupdate',save);
  audio.addEventListener('pause',onPause);
  audio.addEventListener('seeked',save);
  audio.addEventListener('ended',onEnded);
  const activate=(episode,{position,shouldPlay=true,timeline=null}={})=>{
    if(typeof episode?.id!=='string'||!episode.id||episode.status!=='ready'||!episode.audioUrl||
      !/^[a-f0-9]{64}$/.test(episode.audio_sha256??'')){onFailure('audio-unavailable');return}
    if(position!==undefined&&(!Number.isFinite(position)||position<0)){onFailure('seek-failed');return}
    if(!failed&&active?.id===episode.id&&active.audio_sha256===episode.audio_sha256){
      if(timeline&&(!Number.isFinite(audio.duration)||audio.duration<=0||(audio.readyState!==undefined&&audio.readyState<1))){
        pendingPosition=position;
        pendingTranscript=shouldPlay?timeline:null;
        return;
      }
      if(timeline&&!transcriptDurationMatches(timeline,audio.duration)){
        onFailure('timing-unavailable');return;
      }
      if(position!==undefined){pendingPosition=null;media.seekTo(position)}
      if(shouldPlay)play();
      return;
    }
    save();
    active=null;
    // Resetting the media element stops the old source without queuing an internal pause.
    media?.clear({pause:false});
    active=episode;
    completed=false;failed=false;failureReason=null;
    pendingPosition=position??savedPosition(episode);
    pendingTranscript=timeline&&shouldPlay?timeline:null;
    media=configureMediaSession({navigator,MediaMetadata,audio,episode,
      readDetail:()=>readDetail(episode.id),onFailure:mediaFailure,
      onPlayRequest:()=>pendingTranscript!==null,onPauseRequest:cancelPendingTranscript});
    audio.src=episode.audioUrl;
    audio.playbackRate=speed;
    if(!pendingTranscript)try{audio.currentTime=pendingPosition}catch{}
    onChange(active);
    if(shouldPlay&&!pendingTranscript)play();
  };
  const clear=({forgetPositions=false}={})=>{
    if(!forgetPositions)save();
    active=null;
    failed=false;
    failureReason=null;
    pendingPosition=null;
    pendingTranscript=null;
    media?.clear();
    media=null;
    if(forgetPositions)withStorage(store=>store.removeItem(positionStorageKey),undefined);
    onChange(null);
  };
  return {
    activate,clear,forgetEpisode,setSpeed,save,cancelPendingTranscript,savedPosition,
    get active(){return active},
    get failed(){return failed},
    get speed(){return speed},
    play(){media?.requestPlay()},
    pause(){media?.requestPause()},
    seekBy(offset){media?.seekBy(offset)},
    seekTo(position){media?.seekTo(position)}
  };
}
