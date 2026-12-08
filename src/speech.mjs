import {renderAzure} from './azure-tts.mjs';
import {combineWav} from './wav.mjs';

const PROFILES = {
  'azure-svetlana': {russianVoice:'ru-RU-SvetlanaNeural'},
  'azure-dmitry': {russianVoice:'ru-RU-DmitryNeural'},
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
  if(env.HIBIKI_RENDER_EPISODE_ID===id&&env.HIBIKI_RENDER_REVISION===String(revision))
    return {maxUtterances:30,maxCharacters:3000,profile:'azure-svetlana'};
  return null;
}
export const NARRATOR_STYLE='Говори по-русски естественно, как доброжелательный и внимательный преподаватель на индивидуальном уроке. Тёплый спокойный голос, живые смысловые акценты, естественные паузы, без дикторского пафоса. В слове «еду» в значении «еду куда-либо» ударение на первый слог. Прочитай ровно заданный текст, ничего не добавляй.';
// The speech response is raw 24 kHz signed little-endian 16-bit mono PCM.
export function pcmToWav(bytes){
  const pcm=Buffer.from(bytes);
  if(!pcm.length||pcm.length%2)throw Error('Invalid PCM response');
  const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);
  h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);
  h.writeUInt32LE(24000,24);h.writeUInt32LE(48000,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm]);
}
export async function renderSpeech(script,env=process.env,request=fetch,grant={}){
  const profile=PROFILES[grant.profile??'azure-svetlana'];
  if(!profile)throw Error('Unknown speech profile');
  if(!profile.openaiVoice)return renderAzure(script,env,request,{...grant,russianVoice:profile.russianVoice});
  if(!grant.sample||script.utterances.length!==1)throw Error('OpenAI limited to approved voice sample');
  const u=script.utterances[0];
  if(u.locale!=='ru-RU'||u.text.length>400||u.reading||!env.OPENAI_API_KEY)throw Error('OpenAI speech not configured or invalid sample');
  const r=await request('https://api.openai.com/v1/audio/speech',{
    method:'POST',headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({model:'gpt-4o-mini-tts',voice:profile.openaiVoice,input:u.text,instructions:NARRATOR_STYLE,response_format:'pcm'}),
    signal:AbortSignal.timeout(45000)
  });
  if(!r.ok)throw Object.assign(Error('OpenAI speech request failed'),{statusCode:r.status});
  const out=combineWav([{bytes:pcmToWav(await r.arrayBuffer()),pauseAfterMs:u.pauseAfterMs}]);
  if(out.durationMs>45000)throw Error('Voice sample exceeds duration limit');
  return out;
}
