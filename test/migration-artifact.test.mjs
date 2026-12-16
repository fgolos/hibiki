import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pcmWav} from '../src/wav.mjs';
import {validateMigrationArtifact} from '../scripts/validate-migration-artifact.mjs';

const id='abcdef12-0000-4000-8000-000000000001';
const script={version:1,title:'Fixture',categories:[],utterances:[{id:'one',locale:'ja-JP',text:'日本語'}]};
const bytes=pcmWav(Buffer.alloc(48000));
const digest=createHash('sha256').update(bytes).digest('hex');
const timeline={version:1,sampleRate:24000,totalFrames:24000,audioSha256:digest,
  segments:[{utteranceId:'one',startFrame:0,speechEndFrame:23000,cueEndFrame:23000,endFrame:24000}]};
const row={episode_id:id,script,audio_key:`episodes/${id}/1.wav`,duration_ms:1000,audio_timeline:timeline};

test('migration artifact validation binds exact PCM frames, script, timeline and audio hash',()=>{
 assert.equal(validateMigrationArtifact(row,bytes),digest);
 assert.equal(validateMigrationArtifact({...row,audio_timeline:null},bytes),digest);
 for(const change of [
  {script:{...script,utterances:[]}},
  {audio_key:'unexpected/path.wav'},
  {duration_ms:999},
  {audio_timeline:{...timeline,audioSha256:'0'.repeat(64)}},
  {audio_timeline:{...timeline,totalFrames:23999}},
  {audio_timeline:{...timeline,segments:[{...timeline.segments[0],utteranceId:'other'}]}}
 ])assert.throws(()=>validateMigrationArtifact({...row,...change},bytes));
});
