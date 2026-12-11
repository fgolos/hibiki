export const RESPONSE_CUE_DURATION_MS=56;
const RESPONSE_CUE_FREQUENCY_HZ=932;
const RESPONSE_CUE_PEAK_AMPLITUDE=0.042;

export function readWav(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 44 || b.toString('ascii',0,4)!=='RIFF' || b.toString('ascii',8,12)!=='WAVE') throw Error('Expected WAV audio');
  let format, data;
  for(let i=12;i+8<=b.length;) {
    const size=b.readUInt32LE(i+4), end=i+8+size;
    if(end>b.length) throw Error('Incomplete WAV');
    const tag=b.toString('ascii',i,i+4);
    if(tag==='fmt ') format=b.subarray(i+8,end);
    if(tag==='data') data=b.subarray(i+8,end);
    i=end+(size%2);
  }
  if(!format||format.length<16||!data||!data.length||format.readUInt16LE(0)!==1||format.readUInt16LE(14)!==16) throw Error('Expected 16-bit PCM WAV');
  const channels=format.readUInt16LE(2), rate=format.readUInt32LE(4);
  if(![1,2].includes(channels)||rate<8000||rate>48000||data.length%(channels*2)) throw Error('Invalid PCM format');
  return {channels,rate,data};
}
export function responseCuePcm(rate,channels) {
  const sampleCount=Math.round(rate*RESPONSE_CUE_DURATION_MS/1000),frameBytes=channels*2;
  const pcm=Buffer.alloc(sampleCount*frameBytes);
  const amplitude=Math.round(32767*RESPONSE_CUE_PEAK_AMPLITUDE);
  for(let i=0;i<sampleCount;i++){
    const progress=sampleCount<=1?1:i/(sampleCount-1);
    const envelope=Math.pow(Math.sin(Math.PI*progress),2.35);
    const value=Math.round(Math.sin(2*Math.PI*RESPONSE_CUE_FREQUENCY_HZ*i/rate)*amplitude*envelope);
    for(let channel=0;channel<channels;channel++)pcm.writeInt16LE(value,i*frameBytes+channel*2);
  }
  return pcm;
}
export function pcmWav(data,rate=24000,channels=1) {
  const frameBytes=channels*2;
  if(!Buffer.isBuffer(data)||!data.length||!Number.isInteger(rate)||rate<8000||rate>48000||
    !Number.isInteger(channels)||![1,2].includes(channels)||data.length%frameBytes)
    throw Error('Invalid PCM format');
  const head=Buffer.alloc(44);
  head.write('RIFF');head.writeUInt32LE(36+data.length,4);head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(channels,22);
  head.writeUInt32LE(rate,24);head.writeUInt32LE(rate*frameBytes,28);
  head.writeUInt16LE(frameBytes,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(data.length,40);
  return Buffer.concat([head,data]);
}
export function combineWav(clips) {
  if(!clips.length) throw Error('No audio');
  const decoded=clips.map(x=>({...readWav(x.bytes),pauseAfterMs:x.pauseAfterMs??0,responseCueBeforePause:x.responseCueBeforePause===undefined?false:x.responseCueBeforePause}));
  const {channels,rate}=decoded[0], frameBytes=channels*2;
  const blocks=[];
  for(const clip of decoded) {
    if(clip.channels!==channels||clip.rate!==rate) throw Error('Inconsistent audio format');
    if(!Number.isInteger(clip.pauseAfterMs)||clip.pauseAfterMs<0||clip.pauseAfterMs>30000) throw Error('Invalid pause');
    if(typeof clip.responseCueBeforePause!=='boolean'||(clip.responseCueBeforePause&&clip.pauseAfterMs<=0))throw Error('Invalid response cue');
    blocks.push(clip.data);
    if(clip.responseCueBeforePause)blocks.push(responseCuePcm(rate,channels));
    blocks.push(Buffer.alloc(Math.round(rate*clip.pauseAfterMs/1000)*frameBytes));
  }
  const pcm=Buffer.concat(blocks), head=Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(36+pcm.length,4); head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16); head.writeUInt16LE(1,20); head.writeUInt16LE(channels,22);
  head.writeUInt32LE(rate,24); head.writeUInt32LE(rate*frameBytes,28);
  head.writeUInt16LE(frameBytes,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(pcm.length,40);
  return {bytes:Buffer.concat([head,pcm]),durationMs:Math.round(pcm.length/frameBytes/rate*1000)};
}
