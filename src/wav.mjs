// Assemble complete PCM WAVE chunks without re-encoding, preserving exact pauses.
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
export function combineWav(clips) {
  if(!clips.length) throw Error('No audio');
  const decoded=clips.map(x=>({...readWav(x.bytes),pauseAfterMs:x.pauseAfterMs??0}));
  const {channels,rate}=decoded[0], frameBytes=channels*2;
  const blocks=[];
  for(const clip of decoded) {
    if(clip.channels!==channels||clip.rate!==rate) throw Error('Inconsistent audio format');
    if(!Number.isInteger(clip.pauseAfterMs)||clip.pauseAfterMs<0||clip.pauseAfterMs>30000) throw Error('Invalid pause');
    blocks.push(clip.data,Buffer.alloc(Math.round(rate*clip.pauseAfterMs/1000)*frameBytes));
  }
  const pcm=Buffer.concat(blocks), head=Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(36+pcm.length,4); head.write('WAVEfmt ',8);
  head.writeUInt32LE(16,16); head.writeUInt16LE(1,20); head.writeUInt16LE(channels,22);
  head.writeUInt32LE(rate,24); head.writeUInt32LE(rate*frameBytes,28);
  head.writeUInt16LE(frameBytes,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(pcm.length,40);
  return {bytes:Buffer.concat([head,pcm]),durationMs:Math.round(pcm.length/frameBytes/rate*1000)};
}
