import {renderAzure,renderAzureLesson} from './azure-tts.mjs';
import {combineWav} from './wav.mjs';

const PROFILES = {
  'azure-svetlana': {russianVoice:'ru-RU-SvetlanaNeural'},
  'azure-dmitry': {russianVoice:'ru-RU-DmitryNeural'},
  'azure-masha-mai': {russianVoice:'ru-RU-Masha:MAI-Voice-2.1',sampleOnly:true},
  'azure-lev-mai': {russianVoice:'ru-RU-Lev:MAI-Voice-2.1',sampleOnly:true},
  'azure-masha-mai-neutral': {russianVoice:'ru-RU-Masha:MAI-Voice-2.1',russianStyle:null,sampleOnly:true},
  'azure-lev-mai-neutral': {russianVoice:'ru-RU-Lev:MAI-Voice-2.1',russianStyle:null,sampleOnly:true},
  'azure-masha-mai-encouraging': {russianVoice:'ru-RU-Masha:MAI-Voice-2.1',russianStyle:'encouraging',sampleOnly:true},
  'azure-lev-mai-caringempathy': {russianVoice:'ru-RU-Lev:MAI-Voice-2.1',russianStyle:'caringempathy',sampleOnly:true},
  'azure-dariya': {russianVoice:'ru-RU-DariyaNeural',sampleOnly:true},
  'openai-marin': {openaiVoice:'marin'},
  'openai-cedar': {openaiVoice:'cedar'},
};
export function renderGrant(env,id,revision){
  if(env.VERCEL_ENV!=='preview')return null;
  // A short sample grant always limits each ID/revision to ONE provider call.
  if(env.HIBIKI_VOICE_SAMPLE_GRANTS){
    try{
      const entries=JSON.parse(env.HIBIKI_VOICE_SAMPLE_GRANTS);
      if(!Array.isArray(entries)||entries.length>4)return null;
      const matches=entries.filter(g=>g.id===id&&g.revision===revision);
      if(matches.length===1 && Object.hasOwn(PROFILES,matches[0].profile))
        return {sample:true,maxUtterances:1,maxCharacters:400,profile:matches[0].profile};
    }catch{return null;}
  }
  if(env.HIBIKI_RENDER_EPISODE_ID===id&&env.HIBIKI_RENDER_REVISION===String(revision)){
    if(env.HIBIKI_RENDER_PROFILE==='azure-masha-mai-encouraging-single')
      return {maxUtterances:65,maxCharacters:3000,profile:'azure-masha-mai-encouraging',singleRequest:true};
    if(env.HIBIKI_RENDER_PROFILE)return null;
    return {maxUtterances:30,maxCharacters:3000,profile:'azure-svetlana'};
  }
  return null;
}
export const NARRATOR_STYLE='Озвучь только предоставленный русский текст, дословно, без приветствий, добавлений, комментариев и пересказа. Говори живо и тепло, как увлечённый дружелюбный преподаватель в личном разговоре, а не диктор новостей. Лёгкая улыбка в голосе, естественные смысловые акценты, разговорная интонация, без театральности. В слове «еду» в значении «еду куда-либо» ударение на первый слог. Не произноси сами инструкции.';
// The speech response is raw 24 kHz signed little-endian 16-bit mono PCM.
export function pcmToWav(bytes){
  const pcm=Buffer.from(bytes);
  if(!pcm.length||pcm.length%2)throw Error('Invalid PCM response');
  const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);
  h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);
  h.writeUInt32LE(24000,24);h.writeUInt32LE(48000,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm]);
}
// Realtime is a speech-capable generative model, not a deterministic TTS engine.
// Require a matching final transcript as a sanity check (not phonetic verification).
const normalizeTranscript=text=>String(text).normalize('NFC').toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const safeCode=code=>typeof code==='string'&&/^[a-z0-9_]{1,32}$/.test(code)?code:'realtime_error';
function speechError(code){return Object.assign(Error('Realtime speech failed'),{statusCode:code});}

export function renderRealtime(text,voice,key,{connect=(url,options)=>new WebSocket(url,options),timeoutMs=45000,maxBytes=2160000}={}){
  return new Promise((resolve,reject)=>{
    const ws=connect('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini',{headers:{Authorization:'Bearer '+key}});
    let settled=false,sent=false,responseId=null,total=0,transcript='';
    const chunks=[];
    const finish=(error,result)=>{
      if(settled)return;settled=true;clearTimeout(timer);
      try{ws.close();}catch{}
      if(error)reject(error);else resolve(result);
    };
    const timer=setTimeout(()=>finish(speechError('realtime_timeout')),timeoutMs);
    ws.addEventListener('error',()=>finish(speechError('realtime_connection')));
    ws.addEventListener('close',()=>finish(speechError('realtime_closed')));
    ws.addEventListener('message',event=>{
      if(settled)return;
      try{
        const e=JSON.parse(event.data);
        if(e.type==='session.created'&&!sent){
          sent=true;
          ws.send(JSON.stringify({type:'response.create',response:{
            conversation:'none',output_modalities:['audio'],
            instructions:NARRATOR_STYLE,reasoning:{effort:'minimal'},max_output_tokens:2048,tools:[],tool_choice:'none',
            audio:{output:{format:{type:'audio/pcm',rate:24000},voice}},
            input:[{type:'message',role:'user',content:[{type:'input_text',text}]}]
          }}));
        }else if(e.type==='error'){
          finish(speechError(safeCode(e.error?.code)));
        }else if(e.type==='response.created'){
          if(!sent||responseId||!e.response?.id)throw speechError('realtime_unexpected_response');
          responseId=e.response.id;
        }else if(e.type==='response.output_audio.delta'){
          if(!responseId||e.response_id!==responseId||typeof e.delta!=='string')throw speechError('realtime_unexpected_audio');
          const chunk=Buffer.from(e.delta,'base64');total+=chunk.length;
          if(total>maxBytes)throw speechError('realtime_duration_limit');
          chunks.push(chunk);
        }else if(e.type==='response.output_audio_transcript.done'){
          if(responseId&&e.response_id===responseId)transcript+=String(e.transcript??'');
        }else if(e.type==='response.done'){
          if(!responseId||e.response?.id!==responseId||e.response.status!=='completed')throw speechError('realtime_incomplete');
          const finalTranscript=(e.response.output??[]).flatMap(item=>item.content??[]).filter(c=>c.type==='output_audio'||c.type==='audio').map(c=>c.transcript??'').join(' ')||transcript;
          if(!finalTranscript||normalizeTranscript(finalTranscript)!==normalizeTranscript(text))throw speechError('realtime_transcript_mismatch');
          if(!total||total%2)throw speechError('realtime_invalid_pcm');
          finish(null,Buffer.concat(chunks,total));
        }
      }catch(e){finish(e?.statusCode?e:speechError('realtime_protocol'));}
    });
  });
}

export async function renderSpeech(script,env=process.env,request=fetch,grant={},realtime=renderRealtime){
  const profile=PROFILES[grant.profile??'azure-svetlana'];
  if(!profile)throw Error('Unknown speech profile');
  if(grant.singleRequest){
    if(grant.sample||grant.profile!=='azure-masha-mai-encouraging')throw Error('Unsupported lesson profile');
    return renderAzureLesson(script,env,request);
  }
  if(profile.sampleOnly&&(!grant.sample||script.utterances.length!==1||script.utterances[0].locale!=='ru-RU'||script.utterances[0].reading||script.utterances[0].text.length>400))throw Error('Azure voice limited to approved Russian sample');
  if(!profile.openaiVoice){
    const out=await renderAzure(script,env,request,{...grant,russianVoice:profile.russianVoice,russianStyle:profile.russianStyle});
    if(grant.sample&&out.durationMs>45000)throw Error('Voice sample exceeds duration limit');
    return out;
  }
  if(!grant.sample||script.utterances.length!==1)throw Error('OpenAI limited to approved voice sample');
  const u=script.utterances[0];
  if(u.locale!=='ru-RU'||u.text.length>400||u.reading||!env.OPENAI_API_KEY)throw Error('OpenAI speech not configured or invalid sample');
  const maxBytes=(45000-(u.pauseAfterMs??0))*48;
  const pcm=await realtime(u.text,profile.openaiVoice,env.OPENAI_API_KEY,{maxBytes});
  const out=combineWav([{bytes:pcmToWav(pcm),pauseAfterMs:u.pauseAfterMs}]);
  if(out.durationMs>45000)throw Error('Voice sample exceeds duration limit');
  return out;
}
