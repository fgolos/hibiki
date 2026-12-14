import {test} from 'node:test';
import assert from 'node:assert/strict';
import {combineWav,readWav} from '../src/wav.mjs';
import {validateScript} from '../src/script.mjs';
import script from '../examples/first-lesson.mjs';
function wav(){const b=Buffer.alloc(44+1600);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(1600,40);b.fill(1,44);return b}
test('two 100 ms clips and exact 300 ms pause yield 500 ms',()=>{const {bytes,durationMs}=combineWav([{bytes:wav(),pauseAfterMs:300},{bytes:wav()}]);assert.equal(durationMs,500);const d=readWav(bytes).data;assert.equal(d.length,8000);assert.ok(d.subarray(1600,6400).every(n=>n===0));assert.ok(d.subarray(6400).every(n=>n===1));});
test('response cue is a quiet 56 ms tone before the exact authored pause',()=>{
 const {bytes,durationMs}=combineWav([{bytes:wav(),pauseAfterMs:300,responseCueBeforePause:true},{bytes:wav()}]);
 const {data,rate}=readWav(bytes),frameBytes=2,firstClipSamples=800,cueSamples=448,pauseSamples=2400;
 assert.equal(rate,8000);assert.equal(durationMs,556);
 const cue=data.subarray(firstClipSamples*frameBytes,(firstClipSamples+cueSamples)*frameBytes);
 assert.equal(cue.readInt16LE(0),0);assert.ok(Math.max(...Array.from({length:cueSamples},(_,i)=>Math.abs(cue.readInt16LE(i*2))))>1000);
 assert.ok(cue.subarray(-frameBytes).every(b=>b===0));
 assert.ok(data.subarray((firstClipSamples+cueSamples)*frameBytes,(firstClipSamples+cueSamples+pauseSamples)*frameBytes).every(b=>b===0));
 assert.ok(data.subarray((firstClipSamples+cueSamples+pauseSamples)*frameBytes).every(b=>b===1));
});
test('response cue preserves an explicit zero pause',()=>{
 const {bytes,durationMs}=combineWav([{bytes:wav(),pauseAfterMs:0,responseCueBeforePause:true},{bytes:wav()}]);
 assert.equal(durationMs,256);
 assert.ok(readWav(bytes).data.subarray((800+448)*2).every(b=>b===1));
});
test('response cue rejects non-boolean values',()=>assert.throws(()=>combineWav([{bytes:wav(),pauseAfterMs:300,responseCueBeforePause:null}]),/Invalid response cue/));
test('reject invalid audio instead of publishing',()=>assert.throws(()=>combineWav([{bytes:Buffer.from('not audio')}]),/WAV/));
test('first original lesson passes script validation',()=>assert.deepEqual(validateScript(script),[]));
