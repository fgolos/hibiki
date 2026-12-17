import { createHash } from 'node:crypto';
import { readWav, pcmWav, responseCuePcm } from './wav.mjs';
import { ADAPTIVE_RECALL_POLICY } from './adaptive-recall.mjs';

export const SAMPLE_RATE=24000;
export const TICKS_PER_SECOND=10000000;
const MAX_PROVIDER_AUDIO_TICKS=600000*TICKS_PER_SECOND/1000;
const MAX_BOUNDARY_OVERLAP_TICKS=50*TICKS_PER_SECOND/1000;
const fail=message=>Object.assign(Error(message),{statusCode:'audio_bookmark_validation'});
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

export function ticksToFrames(ticks){
  if(!Number.isSafeInteger(ticks)||ticks<0||ticks>MAX_PROVIDER_AUDIO_TICKS)throw fail('Invalid bookmark offset');
  return Math.round(ticks*SAMPLE_RATE/TICKS_PER_SECOND);
}

function boundaryStartFrame(startTicks,previousEndTicks){
  // Azure can report adjacent bookmarks 50 ms apart in reverse; keep the boundary non-overlapping.
  if(startTicks<previousEndTicks-MAX_BOUNDARY_OVERLAP_TICKS)
    throw fail('Speech bookmark offsets are not monotonic or are out of range');
  return Math.max(ticksToFrames(startTicks),ticksToFrames(previousEndTicks));
}

export function validateBookmarkEvents(utterances,events,totalFrames){
  if(!Array.isArray(utterances)||!Array.isArray(events)||!Number.isSafeInteger(totalFrames)||totalFrames<1)
    throw fail('Invalid bookmark validation input');
  const expected=[];
  for(const u of utterances){
    expected.push({id:`b_${u.planIndex}_s`,utteranceId:u.id,type:'start'});
    expected.push({id:`b_${u.planIndex}_e`,utteranceId:u.id,type:'end'});
  }
  const actual=events.filter(event=>event.type==='bookmarkReached');
  if(actual.length!==expected.length)throw fail('Missing or unexpected speech bookmarks');
  const markers=[];
  let previousTicks=0;
  for(const [index,item] of expected.entries()){
    const event=actual[index];
    if(event.id!==item.id||!Number.isSafeInteger(event.ticks)||event.ticks<0)
      throw fail('Speech bookmarks are missing, duplicated, reordered or invalid');
    const rawFrame=ticksToFrames(event.ticks);
    const frame=item.type==='start'
      ?boundaryStartFrame(event.ticks,previousTicks):rawFrame;
    if((item.type==='end'&&event.ticks<previousTicks)||rawFrame>totalFrames||frame>totalFrames)
      throw fail('Speech bookmark offsets are not monotonic or are out of range');
    markers.push({...item,ticks:event.ticks,frame});
    previousTicks=event.ticks;
  }
  for(let i=0;i<markers.length;i+=2){
    if(markers[i].frame>=markers[i+1].frame)
      throw fail('Speech utterance bookmark span is empty or reversed');
  }
  return markers;
}

export function assembleBookmarkedWav(bytes,utterances,events,requestIndex){
  let wav;
  try{wav=readWav(bytes);}catch{throw Object.assign(Error('Invalid SDK provider WAV'),{statusCode:'audio_invalid'});}
  if(wav.channels!==1||wav.rate!==SAMPLE_RATE)
    throw Object.assign(Error('Unexpected SDK provider audio format'),{statusCode:'audio_format'});
  const totalProviderFrames=wav.data.length/2;
  const markers=validateBookmarkEvents(utterances,events,totalProviderFrames);
  const chunks=[];
  const segments=[];
  let providerCursor=0,insertedFrames=0;
  for(let i=0;i<utterances.length;i++){
    const u=utterances[i],start=markers[i*2],end=markers[i*2+1];
    if(start.frame<providerCursor)
      throw fail('Speech utterance bookmarks overlap');
    chunks.push(wav.data.subarray(providerCursor*2,end.frame*2));
    const startFrame=start.frame+insertedFrames;
    const speechEndFrame=end.frame+insertedFrames;
    const cueFrames=u.responseCueBeforePause?Math.round(SAMPLE_RATE*56/1000):0;
    const pauseFrames=Math.round(SAMPLE_RATE*u.pauseAfterMs/1000);
    const cueEndFrame=speechEndFrame+cueFrames;
    const endFrame=cueEndFrame+pauseFrames;
    if(cueFrames)chunks.push(responseCuePcm(SAMPLE_RATE,1));
    if(pauseFrames)chunks.push(Buffer.alloc(pauseFrames*2));
    segments.push({
      utteranceId:u.id,
      ...(u.expectedAnswerId?{expectedAnswerId:u.expectedAnswerId}:{}),
      requestIndex,
      providerStartTicks:start.ticks,
      providerEndTicks:end.ticks,
      providerStartFrame:start.frame,
      providerEndFrame:end.frame,
      startFrame,
      speechEndFrame,
      cueEndFrame,
      endFrame
    });
    insertedFrames+=cueFrames+pauseFrames;
    providerCursor=end.frame;
  }
  chunks.push(wav.data.subarray(providerCursor*2));
  const pcm=Buffer.concat(chunks);
  return {
    bytes:pcmWav(pcm,SAMPLE_RATE,1),
    durationMs:Math.round((totalProviderFrames+insertedFrames)*1000/SAMPLE_RATE),
    timeline:{sampleRate:SAMPLE_RATE,providerFrames:totalProviderFrames,totalFrames:totalProviderFrames+insertedFrames,segments}
  };
}

export function bindRequestAudioTimeline(timeline,audioBytes,{episodeId,jobId,requestIndex,planFingerprint}){
  let wav;
  try{wav=readWav(audioBytes);}catch{throw fail('Request audio is not a valid WAV');}
  if(wav.channels!==1||wav.rate!==SAMPLE_RATE||timeline?.sampleRate!==SAMPLE_RATE||
    !Number.isSafeInteger(timeline.providerFrames)||timeline.providerFrames<1||
    !Number.isSafeInteger(timeline.totalFrames)||timeline.totalFrames!==wav.data.length/2||
    !Array.isArray(timeline.segments))
    throw fail('Request audio and timeline formats or frame counts differ');
  return {
    version:1,
    episodeId,
    jobId,
    requestIndex,
    planFingerprint,
    audioSha256:sha256(audioBytes),
    sampleRate:wav.rate,
    channels:wav.channels,
    providerFrames:timeline.providerFrames,
    totalFrames:timeline.totalFrames,
    segments:timeline.segments
  };
}

export function validateRequestAudioTimeline(timeline,audioBytes,utterances,metadata){
  let wav;
  try{wav=readWav(audioBytes);}catch{throw fail('Request audio is not a valid WAV');}
  const actualFrames=wav.data.length/2;
  if(wav.channels!==1||wav.rate!==SAMPLE_RATE||timeline?.version!==1||
    timeline.episodeId!==metadata.episodeId||timeline.jobId!==metadata.jobId||
    timeline.requestIndex!==metadata.requestIndex||timeline.planFingerprint!==metadata.planFingerprint||
    timeline.audioSha256!==sha256(audioBytes)||timeline.sampleRate!==wav.rate||
    timeline.channels!==wav.channels||!Number.isSafeInteger(timeline.providerFrames)||
    timeline.providerFrames<1||timeline.totalFrames!==actualFrames||
    !Array.isArray(timeline.segments)||timeline.segments.length!==utterances.length)
    throw fail('Request audio timeline identity, hash or format does not match');

  let insertedFrames=0,previousProviderEndTicks=0;
  for(const [index,utterance] of utterances.entries()){
    const segment=timeline.segments[index];
    if(!segment||segment.utteranceId!==utterance.id||segment.requestIndex!==metadata.requestIndex||
      segment.expectedAnswerId!==(utterance.expectedAnswerId??undefined))
      throw fail('Request audio timeline does not match the approved utterance plan');
    const ticks=[segment.providerStartTicks,segment.providerEndTicks];
    if(ticks.some(value=>!Number.isSafeInteger(value)||value<0))
      throw fail('Request audio timeline has invalid provider offsets');
    const providerStartFrame=boundaryStartFrame(segment.providerStartTicks,previousProviderEndTicks);
    const providerEndFrame=ticksToFrames(segment.providerEndTicks);
    if(segment.providerStartFrame!==providerStartFrame||segment.providerEndFrame!==providerEndFrame||
      segment.providerEndTicks<segment.providerStartTicks||providerEndFrame<=providerStartFrame||providerEndFrame>timeline.providerFrames)
      throw fail('Request audio timeline provider offsets are inconsistent');
    const cueFrames=utterance.responseCueBeforePause?Math.round(SAMPLE_RATE*56/1000):0;
    const pauseFrames=Math.round(SAMPLE_RATE*(utterance.pauseAfterMs??0)/1000);
    if(segment.startFrame!==providerStartFrame+insertedFrames||
      segment.speechEndFrame!==providerEndFrame+insertedFrames||
      segment.cueEndFrame!==segment.speechEndFrame+cueFrames||
      segment.endFrame!==segment.cueEndFrame+pauseFrames)
      throw fail('Request audio timeline assembly positions differ from the approved plan');
    insertedFrames+=cueFrames+pauseFrames;
    previousProviderEndTicks=segment.providerEndTicks;
  }
  if(actualFrames!==timeline.providerFrames+insertedFrames)
    throw fail('Request audio timeline frame total differs from its PCM assembly');
  return timeline;
}

export function applyAdaptivePauses(audioBytes,timeline,pausesByUtteranceId){
  let wav;
  try{wav=readWav(audioBytes);}catch{throw fail('Request audio is not a valid WAV');}
  const frameBytes=wav.channels*2,totalFrames=wav.data.length/frameBytes;
  if(wav.channels!==1||wav.rate!==SAMPLE_RATE||timeline?.sampleRate!==SAMPLE_RATE||
    timeline.totalFrames!==totalFrames||!Array.isArray(timeline.segments)||
    !(pausesByUtteranceId instanceof Map))
    throw fail('Adaptive pause audio and timeline do not match');
  const chunks=[],segments=[],seen=new Set();
  let sourceFrame=0,addedFrames=0;
  for(const segment of timeline.segments){
    const positions=[segment.startFrame,segment.speechEndFrame,segment.cueEndFrame,segment.endFrame];
    if(positions.some(position=>!Number.isSafeInteger(position))||
      segment.startFrame<sourceFrame||segment.startFrame<0||
      segment.startFrame>segment.speechEndFrame||segment.speechEndFrame>segment.cueEndFrame||
      segment.cueEndFrame>segment.endFrame||segment.endFrame>totalFrames)
      throw fail('Adaptive pause source timeline positions are invalid');
    const pauseMs=pausesByUtteranceId.get(segment.utteranceId)??0;
    if(!Number.isInteger(pauseMs)||pauseMs<0||pauseMs>ADAPTIVE_RECALL_POLICY.maxPauseMs||
      (pauseMs>0&&segment.endFrame!==segment.cueEndFrame))
      throw fail('Adaptive pause conflicts with authored timing');
    chunks.push(wav.data.subarray(sourceFrame*frameBytes,segment.endFrame*frameBytes));
    const pauseFrames=pauseMs*SAMPLE_RATE/1000;
    if(pauseFrames)chunks.push(Buffer.alloc(pauseFrames*frameBytes));
    segments.push({
      ...segment,
      startFrame:segment.startFrame+addedFrames,
      speechEndFrame:segment.speechEndFrame+addedFrames,
      cueEndFrame:segment.cueEndFrame+addedFrames,
      endFrame:segment.endFrame+addedFrames+pauseFrames
    });
    if(pausesByUtteranceId.has(segment.utteranceId))seen.add(segment.utteranceId);
    sourceFrame=segment.endFrame;
    addedFrames+=pauseFrames;
  }
  if(seen.size!==pausesByUtteranceId.size)
    throw fail('Adaptive pause references an unknown utterance');
  chunks.push(wav.data.subarray(sourceFrame*frameBytes));
  const data=Buffer.concat(chunks);
  const bytes=pcmWav(data,wav.rate,wav.channels);
  return {
    bytes,
    timeline:{
      ...timeline,
      audioSha256:sha256(bytes),
      totalFrames:data.length/frameBytes,
      segments
    }
  };
}

export function combineAudioTimelines(timelines,script,totalFrames,audioBytes){
  let frameOffset=0;
  const segments=[];
  for(const timeline of timelines){
    if(timeline.sampleRate!==SAMPLE_RATE||!Number.isSafeInteger(timeline.totalFrames)||timeline.totalFrames<1||
      !Array.isArray(timeline.segments))
      throw fail('Invalid request timeline');
    for(const segment of timeline.segments){
      const positions=[segment.startFrame,segment.speechEndFrame,segment.cueEndFrame,segment.endFrame];
      if(positions.some(position=>!Number.isSafeInteger(position))||
        segment.startFrame<0||segment.startFrame>segment.speechEndFrame||
        segment.speechEndFrame>segment.cueEndFrame||segment.cueEndFrame>segment.endFrame||
        segment.endFrame>timeline.totalFrames)
        throw fail('Invalid request timeline positions');
      segments.push({
        ...segment,
        startFrame:segment.startFrame+frameOffset,
        speechEndFrame:segment.speechEndFrame+frameOffset,
        cueEndFrame:segment.cueEndFrame+frameOffset,
        endFrame:segment.endFrame+frameOffset
      });
    }
    frameOffset+=timeline.totalFrames;
  }
  if(frameOffset!==totalFrames)throw fail('Audio and timeline frame counts differ');
  const byId=new Map(segments.map(segment=>[segment.utteranceId,segment]));
  if(byId.size!==segments.length||segments.length!==script.utterances.length)
    throw fail('Audio timeline does not cover the exact script');
  if(segments.some((segment,index)=>segment.utteranceId!==script.utterances[index].id))
    throw fail('Audio timeline order differs from the exact script');
  const answerSpans=[];
  for(const cue of script.utterances){
    if(!cue.expectedAnswerId)continue;
    const answer=byId.get(cue.expectedAnswerId);
    if(!answer)throw fail('Linked spoken answer is missing from the timeline');
    answerSpans.push({
      cueUtteranceId:cue.id,
      answerUtteranceId:cue.expectedAnswerId,
      startFrame:answer.startFrame,
      endFrame:answer.speechEndFrame,
      frames:answer.speechEndFrame-answer.startFrame,
      providerStartTicks:answer.providerStartTicks,
      providerEndTicks:answer.providerEndTicks,
      requestIndex:answer.requestIndex
    });
  }
  return {
    version:1,
    sampleRate:SAMPLE_RATE,
    totalFrames,
    audioSha256:createHash('sha256').update(audioBytes).digest('hex'),
    segments,
    answerSpans
  };
}
