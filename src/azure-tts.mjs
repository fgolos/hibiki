import { combineWav, readWav } from './wav.mjs';
const voices={'ja-JP':'ja-JP-NanamiNeural','ru-RU':'ru-RU-SvetlanaNeural','en-US':'en-US-JennyNeural'};
const escapeXml=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const expressiveVoices=new Set(['ru-RU-Masha:MAI-Voice-2.1','ru-RU-Lev:MAI-Voice-2.1']);
export function utteranceSSML(u, russianVoice=voices["ru-RU"], russianStyle='friendlycheerful') {
  if(!voices[u.locale])throw Error('Unsupported voice locale');
  // Use provider-native voices and only the supplied script, never AI rewriting.
  if(!(['ru-RU-SvetlanaNeural','ru-RU-DmitryNeural','ru-RU-DariyaNeural'].includes(russianVoice)||expressiveVoices.has(russianVoice)))throw Error('Unsupported Russian voice');
  if(russianStyle!==null&&!['friendlycheerful','encouraging','caringempathy'].includes(russianStyle))throw Error('Unsupported Russian voice style');
  const name=u.locale==='ru-RU'?russianVoice:u.locale==='ja-JP'&&u.voice==='speaker-b'?'ja-JP-KeitaNeural':voices[u.locale];
  // MAI audition: fixed provider-supported style; no interpolated markup or changes to Japanese.
  if(u.locale==='ru-RU'&&expressiveVoices.has(name)){
    if(russianStyle===null)return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU"><voice name="'+name+'">'+escapeXml(u.reading??u.text)+'</voice></speak>';
    return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="'+name+'"><mstts:express-as style="'+russianStyle+'">'+escapeXml(u.reading??u.text)+'</mstts:express-as></voice></speak>';
  }
  const rate=Math.round(((u.rate??1)-1)*100);
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="'+u.locale+'"><voice name="'+name+'"><prosody rate="'+(rate>=0?'+':'')+rate+'%">'+escapeXml(u.reading??u.text)+'</prosody></voice></speak>';
}
export async function renderAzure(script,env=process.env,request=fetch,{maxUtterances=12,maxCharacters=1500,russianVoice=voices["ru-RU"],russianStyle='friendlycheerful'}={}) {
  const region=env.AZURE_SPEECH_REGION,key=env.AZURE_SPEECH_KEY;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  // Bound the initial evaluation. No retries or fallback calls; explicit pauses are assembled locally.
  if(script.utterances.length>maxUtterances||script.utterances.reduce((n,u)=>n+(u.reading??u.text).length,0)>maxCharacters)throw Error('Trial limit');
  const clips=[];
  const deadline=Date.now()+225000;
  for(const u of script.utterances){
    const remaining=deadline-Date.now();
    if(remaining<=0)throw Error('Render deadline');
    const r=await request('https://'+region+'.tts.speech.microsoft.com/cognitiveservices/v1',{
      method:'POST',headers:{'Ocp-Apim-Subscription-Key':key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm','User-Agent':'Hibiki'},
      body:utteranceSSML(u,russianVoice,russianStyle),signal:AbortSignal.timeout(Math.min(20000,remaining))
    });
    if(!r.ok)throw Object.assign(Error('Azure Speech request failed'),{statusCode:r.status});
    clips.push({bytes:await r.arrayBuffer(),pauseAfterMs:u.pauseAfterMs});
  }
  return combineWav(clips);
}

export function lessonSSML(script) {
  const groups=[];
  let pendingPause=0;
  for(const u of script.utterances){
    if(!['ru-RU','ja-JP'].includes(u.locale))throw Error('Unsupported lesson locale');
    if(u.locale==='ru-RU'&&u.rate!==undefined&&u.rate!==1)throw Error('Unsupported Russian lesson rate');
    if(pendingPause&&u.locale!=='ja-JP')throw Error('Lesson pause requires a following Japanese voice');
    const name=u.locale==='ru-RU'?'ru-RU-Masha:MAI-Voice-2.1':u.voice==='speaker-b'?'ja-JP-KeitaNeural':'ja-JP-NanamiNeural';
    if(!groups.length||groups.at(-1).name!==name||pendingPause)groups.push({name,parts:[]});
    const parts=groups.at(-1).parts;
    if(pendingPause)parts.push('<break time="'+pendingPause+'ms"/>');
    const content=escapeXml(u.reading??u.text);
    if(u.locale==='ru-RU')parts.push('<mstts:express-as style="encouraging">'+content+'</mstts:express-as>');
    else {
      const rate=Math.round(((u.rate??1)-1)*100);
      parts.push('<prosody rate="'+(rate>=0?'+':'')+rate+'%">'+content+'</prosody>');
    }
    pendingPause=u.pauseAfterMs??0;
    if(pendingPause>20000)throw Error('Lesson pause exceeds Azure limit');
  }
  if(pendingPause)throw Error('Lesson pause requires a following Japanese voice');
  if(!groups.length||groups.length>50)throw Error('Lesson voice limit');
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU">'+groups.map(g=>'<voice name="'+g.name+'">'+g.parts.join('')+'</voice>').join('')+'</speak>';
}

export async function renderAzureLesson(script,env=process.env,request=fetch) {
  const region=env.AZURE_SPEECH_REGION,key=env.AZURE_SPEECH_KEY;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  if(script.utterances.length>65||script.utterances.reduce((n,u)=>n+(u.reading??u.text).length,0)>3000)throw Error('Trial limit');
  const body=lessonSSML(script);
  if([...body].length>9000)throw Error('Lesson SSML limit');
  const r=await request('https://'+region+'.tts.speech.microsoft.com/cognitiveservices/v1',{
    method:'POST',headers:{'Ocp-Apim-Subscription-Key':key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm','User-Agent':'Hibiki'},
    body,signal:AbortSignal.timeout(250000)
  });
  if(!r.ok)throw Object.assign(Error('Azure Speech request failed'),{statusCode:r.status});
  const bytes=Buffer.from(await r.arrayBuffer());
  let audio;
  try{
    audio=readWav(bytes);
  }catch(e){
    if(e instanceof Error&&['Expected WAV audio','Incomplete WAV','Expected 16-bit PCM WAV','Invalid PCM format'].includes(e.message))
      throw Object.assign(Error('Invalid lesson WAV'),{statusCode:'lesson_audio_invalid'});
    throw e;
  }
  if(audio.channels!==1||audio.rate!==24000)throw Object.assign(Error('Unexpected lesson audio format'),{statusCode:'lesson_audio_format'});
  const durationMs=Math.round(audio.data.length/48);
  if(durationMs>=590000)throw Object.assign(Error('Lesson audio may be truncated'),{statusCode:'lesson_audio_may_be_truncated'});
  if(!audio.data.some(byte=>byte!==0))throw Object.assign(Error('Lesson audio is silent'),{statusCode:'lesson_audio_silent'});
  return {bytes,durationMs};
}
