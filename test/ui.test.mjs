import test from 'node:test';
import assert from 'node:assert/strict';
import {formatDuration,formatGeneratedAt,transcriptBlocks} from '../ui.mjs';
test('ready audio duration rounds to seconds, including numeric strings',()=>{
  assert.equal(formatDuration('343815'),'5:44');
  assert.equal(formatDuration('66550'),'1:07');
  assert.equal(formatDuration(null),'');
  assert.equal(formatDuration('bad'),'');
  assert.equal(formatGeneratedAt(null),'');
  assert.ok(formatGeneratedAt('2026-12-08T09:04:00Z').includes('2026'));
});
test('merge only adjacent identical translations, keeping explanation and original script',()=>{
 const ja={locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра еду в Японию.'};
 const ru={locale:'ru-RU',text:'Завтра еду в Японию. Просто сообщаю о планах.'};
 const script=[ja,ru,{locale:'ru-RU',text:'Завтра еду в Японию.'},ja,{locale:'ru-RU',text:'Завтра я еду в Японию.'}];
 const before=JSON.stringify(script), out=transcriptBlocks(script);
 assert.equal(out.length,4);assert.equal(out[0].explanation,'Просто сообщаю о планах.');
 assert.equal(out[1].text,'Завтра еду в Японию.');
 assert.equal(out[3].text,'Завтра я еду в Японию.');
 assert.equal(JSON.stringify(script),before);
 assert.equal(transcriptBlocks([ja,{locale:'ru-RU',text:ja.translation}]).length,1);
});
