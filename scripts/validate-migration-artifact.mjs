import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateScript} from '../src/script.mjs';
import {readWav} from '../src/wav.mjs';
import {validPublishedKey} from '../src/render-keys.mjs';
import {transcriptTimeline} from '../ui.mjs';

export function validateMigrationArtifact({episode_id,script,audio_key,duration_ms,audio_timeline},bytes){
  if(validateScript(script).length)throw Error('Invalid script');
  if(!validPublishedKey(episode_id,audio_key))throw Error('Invalid audio key');
  const wav=readWav(bytes),frames=wav.data.length/(wav.channels*2);
  if(wav.channels!==1||wav.rate!==24000||!Number.isSafeInteger(Number(duration_ms))||
    Number(duration_ms)!==Math.round(frames*1000/wav.rate))
    throw Error('Audio format or duration mismatch');
  const audioSha256=createHash('sha256').update(bytes).digest('hex');
  if(audio_timeline!==null){
    if(audio_timeline?.sampleRate!==wav.rate||audio_timeline?.totalFrames!==frames||
      !transcriptTimeline({id:episode_id,status:'ready',audioUrl:'verified-local',audio_sha256:audioSha256,
        audio_timeline,script}))
      throw Error('Timeline or audio integrity mismatch');
  }
  return audioSha256;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    if(process.argv.length!==3)throw Error('Provide one protected inventory file');
    const inventory=JSON.parse(await readFile(process.argv[2],'utf8'));
    if(typeof inventory.wav_path!=='string'||!inventory.wav_path)throw Error('Missing local audio path');
    const bytes=await readFile(inventory.wav_path);
    console.log(JSON.stringify({audio_sha256:validateMigrationArtifact(inventory,bytes)}));
  }catch{
    console.error('Artifact validation failed; inspect the protected inventory and local audio privately.');
    process.exitCode=1;
  }
}
