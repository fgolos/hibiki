import { combineWav, readWav, RESPONSE_CUE_DURATION_MS } from './wav.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateTtsAnnotations } from './script.mjs';

export const SPEECH_PROFILE = 'azure-svetlana-listen-v3';
export const MASHA_PROFILE = 'azure-masha-mai-encouraging-v1';
export const LIMITS = Object.freeze({maxUtterances:65,maxCharacters:3000,maxFragments:45,maxDurationMs:900000});
const MAX_FRAGMENT_CHARACTERS=600;
const MAX_CLIP_MS=120000;
export const REQUEST_INTERVAL_MS=3500; // <=18 starts in any rolling 60s for this one render.
const DEADLINE_MS=225000;
const RUSSIAN='ru-RU-SvetlanaNeural';
const MASHA='ru-RU-Masha:MAI-Voice-2.1';
const JAPANESE={default:'ja-JP-NanamiNeural','speaker-b':'ja-JP-KeitaNeural'};
const RUSSIAN_VOICES=Object.freeze({
  [SPEECH_PROFILE]:{voice:RUSSIAN},
  [MASHA_PROFILE]:{voice:MASHA,style:'encouraging'}
});
export const escapeXml=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const fail=(code,message)=>Object.assign(Error(message),{statusCode:code});

export function speechLength(utterance){
  return utterance.text.length+(utterance.ttsAnnotations??[]).reduce((n,a)=>n+Math.max(0,(a.ttsAlias??a.ipa).length-a.surface.length),0);
}

export function speechQualityText(utterance){
  let cursor=0,spoken='';
  for(const a of utterance.ttsAnnotations??[]){
    spoken+=utterance.text.slice(cursor,a.start);
    spoken+=a.ttsAlias??a.ipa;
    cursor=a.end;
  }
  return spoken+utterance.text.slice(cursor);
}

export function pronunciationMarkup(text,annotations=[]){
  let cursor=0,output='';
  for(const a of annotations){
    output+=escapeXml(text.slice(cursor,a.start));
    const surface=escapeXml(a.surface);
    output+=a.ttsAlias!==undefined
      ?`<sub alias="${escapeXml(a.ttsAlias)}">${surface}</sub>`
      :`<phoneme alphabet="ipa" ph="${escapeXml(a.ipa)}">${surface}</phoneme>`;
    cursor=a.end;
  }
  return output+escapeXml(text.slice(cursor));
}

export function speechUtterance(u,profile=SPEECH_PROFILE){
  if(!['ru-RU','ja-JP'].includes(u.locale))throw Error('Unsupported speech locale');
  const annotationErrors=validateTtsAnnotations(u);
  if(annotationErrors.length)throw Error('Invalid pronunciation annotations: '+annotationErrors.join('; '));
  const russian=RUSSIAN_VOICES[profile];
  if(!russian)throw Error('Unsupported speech profile');
  const rate=u.rate??1, text=u.reading??u.text;
  if(typeof text!=='string'||!/[\p{L}\p{N}]/u.test(text)||speechLength({text,ttsAnnotations:u.ttsAnnotations})>MAX_FRAGMENT_CHARACTERS)throw Error('Invalid speech fragment length');
  if(!Number.isFinite(rate)||rate<0.5||rate>1.5)throw Error('Invalid speech rate');
  if(!Number.isInteger(u.pauseAfterMs??0)||(u.pauseAfterMs??0)<0||(u.pauseAfterMs??0)>30000)throw Error('Invalid pause');
  if(u.responseCueBeforePause!==undefined&&typeof u.responseCueBeforePause!=='boolean')throw Error('Invalid response cue');
  if(u.responseCueBeforePause===true&&u.pauseAfterMs===undefined&&u.adaptiveDifficulty===undefined)
    throw Error('Response cue requires an authored or adaptive pause');
  if(u.locale==='ru-RU'){
    if(u.reading!==undefined||u.voice!==undefined||rate!==1)throw Error('Russian narrator uses default pace and no reading or speaker override');
    if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text))throw Error('Russian speech must not contain Japanese text');
  }else{
    if(u.voice!==undefined&&u.voice!=='speaker-b')throw Error('Unsupported Japanese speaker');
    if(/\p{Script=Cyrillic}/u.test(text))throw Error('Japanese speech must not contain Russian text');
  }
  return {locale:u.locale,voice:u.locale==='ru-RU'?russian.voice:JAPANESE[u.voice??'default'],style:u.locale==='ru-RU'?russian.style:undefined,rate,text,pauseAfterMs:u.pauseAfterMs??0,responseCueBeforePause:u.responseCueBeforePause??false,...(u.ttsAnnotations?{ttsAnnotations:u.ttsAnnotations}:{})};
}

// Group only adjacent compatible utterances. A pause, speaker, language or rate
// change is a hard boundary. Never rewrite content or synthesize display translations.
export function planFragments(script,limits=LIMITS,profile=limits.profile??SPEECH_PROFILE){
  if(!Array.isArray(script.utterances)||!script.utterances.length||script.utterances.length>limits.maxUtterances)throw Error('Render exceeds utterance limit');
  const fragments=[];let pauses=0,cueDuration=0;
  for(const u of script.utterances){
    if(u.adaptiveDifficulty!==undefined&&u.pauseAfterMs===undefined)
      throw Error('Adaptive recall timing requires Speech SDK bookmark timelines');
    const f=speechUtterance(u,profile);pauses+=f.pauseAfterMs;if(f.responseCueBeforePause)cueDuration+=RESPONSE_CUE_DURATION_MS;
    const prev=fragments.at(-1);
    if(prev&&prev.voice===f.voice&&prev.locale===f.locale&&prev.rate===f.rate&&prev.style===f.style&&!prev.pauseAfterMs&&!prev.responseCueBeforePause&&speechLength(prev)+1+speechLength(f)<=MAX_FRAGMENT_CHARACTERS){
      if(f.ttsAnnotations){
        const offset=prev.text.length+1;
        prev.ttsAnnotations=[...(prev.ttsAnnotations??[]),...f.ttsAnnotations.map(a=>({...a,start:a.start+offset,end:a.end+offset}))];
      }
      prev.text+=' '+f.text;prev.pauseAfterMs=f.pauseAfterMs;prev.responseCueBeforePause=f.responseCueBeforePause;prev.utteranceIds.push(u.id);
    }else fragments.push({...f,utteranceIds:[u.id]});
  }
  if(fragments.reduce((n,f)=>n+speechLength(f),0)>limits.maxCharacters)throw Error('Render exceeds character limit');
  if(fragments.length>limits.maxFragments)throw Error('Render exceeds fragment limit');
  if(pauses+cueDuration>=limits.maxDurationMs)throw Error('Render exceeds duration limit');
  return fragments;
}

export function fragmentSSML(f){
  const content=pronunciationMarkup(f.text,f.ttsAnnotations);
  const head='<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis"';
  if(f.locale==='ru-RU'){
    if(f.style)return head+' xmlns:mstts="http://www.w3.org/2001/mstts" xml:lang="ru-RU"><voice name="'+f.voice+'"><mstts:express-as style="'+f.style+'">'+content+'</mstts:express-as></voice></speak>';
    return head+' xml:lang="ru-RU"><voice name="'+RUSSIAN+'">'+content+'</voice></speak>';
  }
  const rate=Math.round((f.rate-1)*100);
  return head+' xml:lang="ja-JP"><voice name="'+f.voice+'"><prosody rate="'+(rate>=0?'+':'')+rate+'%">'+content+'</prosody></voice></speak>';
}

export function utteranceSSML(u,profile=SPEECH_PROFILE){return fragmentSSML(speechUtterance(u,profile));}

// Heuristic rejection of clearly broken clips, not proof of pronunciation or fidelity.
// Inspect provider audio BEFORE intentional pedagogical pauses are appended.
export function checkSpeechClip(bytes,text,onWarning=()=>{},maxDurationMs=MAX_CLIP_MS){
  let wav;
  try{wav=readWav(bytes);}catch{throw fail('audio_invalid','Invalid speech WAV');}
  if(wav.channels!==1||wav.rate!==24000)throw fail('audio_format','Unexpected speech WAV format');
  const durationMs=wav.data.length/48;
  if(durationMs>maxDurationMs)throw fail('audio_too_long','Speech clip exceeds duration limit');
  const samples=wav.data.length/2, window=480; // 20ms at 24 kHz
  let quietSamples=0,continuous=0,longest=0,runStart=0,longestStart=0;
  for(let start=0;start<samples;start+=window){
    const end=Math.min(samples,start+window);let peak=0;
    for(let i=start;i<end;i++)peak=Math.max(peak,Math.abs(wav.data.readInt16LE(i*2)));
    if(peak<328){
      if(!continuous)runStart=start;
      quietSamples+=end-start;continuous+=end-start;
      if(continuous>longest){longest=continuous;longestStart=runStart;}
    }
    else continuous=0;
  }
  // Onset distinguishes leading/trailing provider padding from a gap after a particular sentence.
  const metrics={durationMs:Math.round(durationMs),longestQuietMs:Math.round(longest/24),longestQuietStartMs:Math.round(longestStart/24),quietPercent:Math.round(100*quietSamples/samples)};
  const spokenCharacters=[...text].filter(c=>/[\p{L}\p{N}]/u.test(c)).length;
  const activeMs=(samples-quietSamples)/24;
  if(activeMs<Math.max(100,spokenCharacters*18)||quietSamples/samples>=0.95)throw Object.assign(fail('audio_too_short','Speech clip is practically empty or implausibly short'),{audioMetrics:metrics});
  if(longest>=24000*4||quietSamples/samples>0.65)onWarning(metrics);
  return durationMs;
}

export async function renderAzureFragment(fragment,env=process.env,request=fetch,timeoutMs=20000,signal){
  const region=env.AZURE_SPEECH_REGION,key=env.AZURE_SPEECH_KEY;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  const r=await request('https://'+region+'.tts.speech.microsoft.com/cognitiveservices/v1',{
    method:'POST',headers:{'Ocp-Apim-Subscription-Key':key,'Content-Type':'application/ssml+xml','X-Microsoft-OutputFormat':'riff-24khz-16bit-mono-pcm','User-Agent':'Hibiki'},
    body:fragmentSSML(fragment),signal:signal
      ?AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,Math.min(20000,Math.floor(timeoutMs))))])
      :AbortSignal.timeout(Math.max(1,Math.min(20000,Math.floor(timeoutMs))))
  });
  if(!r.ok)throw fail(r.status,'Azure Speech request failed');
  const bytes=await r.arrayBuffer(),warnings=[];
  const durationMs=checkSpeechClip(bytes,speechQualityText(fragment),metrics=>warnings.push(metrics));
  return {bytes,durationMs,warnings};
}

export async function renderAzureFragments(fragments,env=process.env,request=fetch,limits=LIMITS,{now=()=>performance.now(),wait=sleep,waitAfterLast=false,onFragment,signal}={}){
  const region=env.AZURE_SPEECH_REGION,key=env.AZURE_SPEECH_KEY;
  if(!key||!region||!/^[a-z0-9]+$/.test(region))throw Error('Azure Speech not configured');
  if(!Array.isArray(fragments)||!fragments.length)throw Error('No speech fragments');
  const deadline=limits.maxProcessingMs===null?Infinity:now()+(limits.maxProcessingMs??DEADLINE_MS);
  let nextStart=now(),totalMs=0;
  const clips=[],warnings=[];
  for(const [index,fragment] of fragments.entries()){
    if(signal?.aborted)throw fail('render_deadline','Render deadline');
    const delay=Math.max(0,nextStart-now());
    if(now()+delay>=deadline)throw fail('render_deadline','Render deadline');
    if(delay)await wait(delay);
    if(signal?.aborted)throw fail('render_deadline','Render deadline');
    const remaining=deadline-now();
    if(remaining<=0)throw fail('render_deadline','Render deadline');
    nextStart=now()+REQUEST_INTERVAL_MS;
    let result;
    try{result=await renderAzureFragment(fragment,env,request,remaining,signal);}
    catch(e){if(typeof e?.statusCode==='string'&&e.statusCode.startsWith('audio_'))e.fragmentIndex=index+1;throw e;}
    if(signal?.aborted||now()>=deadline)throw fail('render_deadline','Render deadline');
    warnings.push(...result.warnings.map(metrics=>({fragmentIndex:index+1,...metrics})));
    totalMs+=result.durationMs+fragment.pauseAfterMs+(fragment.responseCueBeforePause?RESPONSE_CUE_DURATION_MS:0);
    if(totalMs>limits.maxDurationMs)throw fail('audio_duration_limit','Render exceeds duration limit');
    clips.push({bytes:result.bytes,pauseAfterMs:fragment.pauseAfterMs,responseCueBeforePause:fragment.responseCueBeforePause});
    if(typeof onFragment==='function')await onFragment(index+1);
  }
  if(waitAfterLast){
    const delay=Math.max(0,nextStart-now());
    if(now()+delay>=deadline)throw fail('render_deadline','Render deadline');
    if(delay)await wait(delay);
  }
  return {...combineWav(clips),warnings};
}

export async function renderAzure(script,env=process.env,request=fetch,limits=LIMITS,timing={}){
  if(!env.AZURE_SPEECH_KEY||!env.AZURE_SPEECH_REGION||!/^[a-z0-9]+$/.test(env.AZURE_SPEECH_REGION))throw Error('Azure Speech not configured');
  return renderAzureFragments(planFragments(script,limits),env,request,limits,timing);
}
