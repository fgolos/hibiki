import { combineWav } from './wav.mjs';
const voices={'ja-JP':'ja-JP-NanamiNeural','ru-RU':'ru-RU-SvetlanaNeural','en-US':'en-US-JennyNeural'};
const escapeXml=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const expressiveVoices=new Set(['ru-RU-Masha:MAI-Voice-2.1','ru-RU-Lev:MAI-Voice-2.1']);
export function utteranceSSML(u, russianVoice=voices["ru-RU"]) {
  if(!voices[u.locale])throw Error('Unsupported voice locale');
  // Use provider-native voices and only the supplied script, never AI rewriting.
  if(!(['ru-RU-SvetlanaNeural','ru-RU-DmitryNeural','ru-RU-DariyaNeural'].includes(russianVoice)||expressiveVoices.has(russianVoice)))throw Error('Unsupported Russian voice');
  const name=u.locale==='ru-RU'?russianVoice:u.locale==='ja-JP'&&u.voice==='speaker-b'?'ja-JP-KeitaNeural':voices[u.locale];
  // MAI audition: fixed provider-supported style; no interpolated markup or changes to Japanese.
  if(u.locale==='ru-RU'&&expressiveVoices.has(name)){
    return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="'+name+'"><mstts:express-as style="friendlycheerful">'+escapeXml(u.reading??u.text)+'</mstts:express-as></voice></speak>';
  }
  const rate=Math.round(((u.rate??1)-1)*100);
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="'+u.locale+'"><voice name="'+name+'"><prosody rate="'+(rate>=0?'+':'')+rate+'%">'+escapeXml(u.reading??u.text)+'</prosody></voice></speak>';
}
export async function renderAzure(script,env=process.env,request=fetch,{maxUtterances=12,maxCharacters=1500,russianVoice=voices["ru-RU"]}={}) {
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
      body:utteranceSSML(u,russianVoice),signal:AbortSignal.timeout(Math.min(20000,remaining))
    });
    if(!r.ok)throw Object.assign(Error('Azure Speech request failed'),{statusCode:r.status});
    clips.push({bytes:await r.arrayBuffer(),pauseAfterMs:u.pauseAfterMs});
  }
  return combineWav(clips);
}
