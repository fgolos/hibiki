import { combineWav } from './wav.mjs';
const voices={'ja-JP':'ja-JP-NanamiNeural','ru-RU':'ru-RU-SvetlanaNeural','en-US':'en-US-JennyNeural'};
const escapeXml=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
export function utteranceSSML(u) {
  if(!voices[u.locale])throw Error('Unsupported voice locale');
  // Use provider-native voices and only the supplied script, never AI rewriting.
  const name=u.locale==='ja-JP'&&u.voice==='speaker-b'?'ja-JP-KeitaNeural':voices[u.locale];
  const rate=Math.round(((u.rate??1)-1)*100);
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="'+u.locale+'"><voice name="'+name+'"><prosody rate="'+(rate>=0?'+':'')+rate+'%">'+escapeXml(u.reading??u.text)+'</prosody></voice></speak>';
}
export async function renderAzure(script,env=process.env,request=fetch) {
  const region=env.AZURE_SPEECH_REGION,key=env.AZURE_SPEECH_KEY;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  // Bound the initial evaluation. No retries or fallback calls; explicit pauses are assembled locally.
  if(script.utterances.length>12||script.utterances.reduce((n,u)=>n+(u.reading??u.text).length,0)>1500)throw Error('Trial limit');
  const clips=[];
  for(const u of script.utterances){
    const r=await request('https://'+region+'.tts.speech.microsoft.com/cognitiveservices/v1',{
      method:'POST',headers:{'Ocp-Apim-Subscription-Key':key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm','User-Agent':'Hibiki'},
      body:utteranceSSML(u),signal:AbortSignal.timeout(20000)
    });
    if(!r.ok)throw Object.assign(Error('Azure Speech request failed'),{statusCode:r.status});
    clips.push({bytes:await r.arrayBuffer(),pauseAfterMs:u.pauseAfterMs});
  }
  return combineWav(clips);
}
