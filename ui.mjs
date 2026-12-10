// Presentation-only formatting. Never change the stored script or the audio.
export function formatDuration(ms) {
  if (ms == null || ms === '' || !Number.isFinite(Number(ms)) || Number(ms) < 0) return '';
  const seconds = Math.round(Number(ms) / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
}
export function formatGeneratedAt(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'
  }).format(date);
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

export function configureMediaSession({navigator,MediaMetadata,audio,episode,readDetail,artworkUrl='/hibiki-artwork.svg'}={}) {
  const mediaSession=navigator?.mediaSession;
  if(!mediaSession || !MediaMetadata) return {clear(){}};
  const episodeId=episode?.id;
  let active=true;
  let renewing=false;
  let renewalAttempted=false;
  const metadata=new MediaMetadata({
    title:episode?.title||'Hibiki',
    artist:'Hibiki',
    album:'Японский аудиокласс',
    artwork:[{src:artworkUrl,sizes:'512x512',type:'image/svg+xml'}]
  });
  mediaSession.metadata=metadata;
  mediaSession.playbackState='paused';

  const setPlaybackPosition=()=>{
    if(!Number.isFinite(audio.duration)||audio.duration<=0||typeof mediaSession.setPositionState!=='function')return;
    try{
      mediaSession.setPositionState({
        duration:audio.duration,
        playbackRate:audio.playbackRate||1,
        position:Math.min(Math.max(audio.currentTime||0,0),audio.duration)
      });
    }catch{}
  };
  const seek=(offset)=>{
    if(!Number.isFinite(audio.duration)||audio.duration<=0)return;
    audio.currentTime=Math.min(Math.max((audio.currentTime||0)+offset,0),audio.duration);
    setPlaybackPosition();
  };
  const actionHandlers={
    play:()=>{if(!active)return;audio.play?.()?.catch?.(()=>{})},
    pause:()=>{if(active)audio.pause?.()},
    seekbackward:details=>seek(-(details?.seekOffset||15)),
    seekforward:details=>seek(details?.seekOffset||15),
    seekto:details=>{if(active&&Number.isFinite(details?.seekTime)){audio.currentTime=Math.min(Math.max(details.seekTime,0),Number.isFinite(audio.duration)?audio.duration:details.seekTime);setPlaybackPosition()}}
  };
  for(const [action,handler] of Object.entries(actionHandlers)){
    try{mediaSession.setActionHandler(action,handler)}catch{}
  }
  const onPlay=()=>{if(active){mediaSession.playbackState='playing';setPlaybackPosition()}};
  const onPause=()=>{if(active){mediaSession.playbackState='paused';setPlaybackPosition()}};
  const onTimeUpdate=setPlaybackPosition;
  const onLoaded=()=>{renewing=false;renewalAttempted=false;setPlaybackPosition()};
  audio.addEventListener('play',onPlay);
  audio.addEventListener('pause',onPause);
  audio.addEventListener('timeupdate',onTimeUpdate);
  audio.addEventListener('loadedmetadata',onLoaded);
  const onError=async()=>{
    if(!active||renewing||renewalAttempted||typeof readDetail!=='function')return;
    const position=Number.isFinite(audio.currentTime)?audio.currentTime:0;
    const playIntent=!audio.paused&&!audio.ended;
    renewing=true;
    renewalAttempted=true;
    try{
      const data=await readDetail();
      if(!active||!data?.audioUrl||(data.id&&episodeId&&data.id!==episodeId))return;
      const nextUrl=data.audioUrl;
      audio.pause?.();
      audio.addEventListener('loadedmetadata',()=>{
        if(!active)return;
        if(position>=0&&Number.isFinite(audio.duration)&&position<=audio.duration)audio.currentTime=position;
        if(playIntent)audio.play?.()?.catch?.(()=>{});
      },{once:true});
      audio.src=nextUrl;
      audio.load?.();
    }finally{
      renewing=false;
    }
  };
  audio.addEventListener('error',onError);
  return {
    clear(){
      if(!active)return;
      active=false;
      for(const action of Object.keys(actionHandlers)){
        try{mediaSession.setActionHandler(action,null)}catch{}
      }
      try{mediaSession.metadata=null}catch{}
      try{mediaSession.playbackState='none'}catch{}
      audio.removeEventListener('play',onPlay);
      audio.removeEventListener('pause',onPause);
      audio.removeEventListener('timeupdate',onTimeUpdate);
      audio.removeEventListener('loadedmetadata',onLoaded);
      audio.removeEventListener('error',onError);
    }
  };
}
