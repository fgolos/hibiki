import {test} from 'node:test';
import assert from 'node:assert/strict';
import {combineWav,readWav} from '../src/wav.mjs';
import {validateScript} from '../src/script.mjs';
import script from '../examples/first-lesson.mjs';
function wav(){const b=Buffer.alloc(44+1600);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(1600,40);b.fill(1,44);return b}
test('two 100 ms clips and exact 300 ms pause yield 500 ms',()=>{const {bytes,durationMs}=combineWav([{bytes:wav(),pauseAfterMs:300},{bytes:wav()}]);assert.equal(durationMs,500);const d=readWav(bytes).data;assert.equal(d.length,8000);assert.ok(d.subarray(1600,6400).every(n=>n===0));assert.ok(d.subarray(6400).every(n=>n===1));});
test('reject invalid audio instead of publishing',()=>assert.throws(()=>combineWav([{bytes:Buffer.from('not audio')}]),/WAV/));
test('first original lesson passes script validation',()=>assert.deepEqual(validateScript(script),[]));
