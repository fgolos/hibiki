import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { renderSimulatedTts } from '../src/local-tts.mjs';
import { encodeFinalWavToMp3,inspectMp3,MP3_PROFILE,preparePublishedMp3 } from '../src/mp3.mjs';
import { verifyAudio } from '../scripts/local-snapshot.mjs';
import { transcriptAtTime,transcriptTimeline } from '../ui.mjs';

const ffmpeg=process.env.HIBIKI_FFMPEG_PATH||'ffmpeg';
const ffmpegAvailable=spawnSync(ffmpeg,['-version'],{stdio:'ignore',timeout:5000}).status===0;

test('simulated TTS encodes to gapless 64 kb/s MP3 with a decoded-frame-aligned timeline',{
  skip:ffmpegAvailable?false:'FFmpeg is required for this integration test'
},async()=>{
  const script={version:1,title:'MP3 fixture',categories:[],utterances:[
    {id:'cue',locale:'ru-RU',text:'Скажите ответ.',responseCueBeforePause:true,pauseAfterMs:700},
    {id:'answer',locale:'ja-JP',text:'答えです。'}
  ]};
  const simulated=await renderSimulatedTts(script);
  const encoded=await encodeFinalWavToMp3(simulated.bytes);
  const published=preparePublishedMp3(encoded,simulated.timeline.totalFrames,simulated.timeline);
  const inspected=await inspectMp3(published.bytes);
  const episode={
    id:'fixture',status:'ready',audioUrl:'/audio',
    audio_sha256:published.audioSha256,audio_timeline:published.audioTimeline,script
  };

  assert.deepEqual(MP3_PROFILE,{bitrateKbps:64,channels:1,sampleRate:24000});
  assert.equal(inspected.bitrateKbps,64);
  assert.equal(inspected.channels,1);
  assert.equal(inspected.sampleRate,24000);
  assert.equal(inspected.totalFrames,published.audioTimeline.totalFrames);
  assert.equal(published.audioTimeline.codecPaddingFrames,
    inspected.totalFrames-simulated.timeline.totalFrames);
  assert.equal(published.durationMs,Math.round(inspected.totalFrames*1000/24000));
  assert.equal(published.audioTimeline.audioSha256,published.audioSha256);
  assert.deepEqual(published.audioTimeline.segments,simulated.timeline.segments);
  assert.equal(transcriptTimeline(episode),published.audioTimeline);
  assert.equal(transcriptAtTime(published.audioTimeline,0.1),'cue');
  await verifyAudio(published.bytes,{sha256:published.audioSha256,durationMs:published.durationMs});
  await assert.rejects(verifyAudio(published.bytes,{sha256:published.audioSha256,durationMs:1}),
    /duration does not match/);
});

test('encoding and decoded-output validation share the same deadline',{
  skip:ffmpegAvailable?false:'FFmpeg is required for this integration test'
},async t=>{
  const simulated=await renderSimulatedTts({utterances:[{id:'one',locale:'ja-JP',text:'test'}]});
  let calls=0;
  t.mock.method(Date,'now',()=>++calls<=2?0:2000);
  await assert.rejects(encodeFinalWavToMp3(simulated.bytes,{binary:ffmpeg,timeoutMs:1000}),
    error=>error.statusCode==='audio_encode_failed'&&/timed out/.test(error.message));
  assert.equal(calls,3);
});
