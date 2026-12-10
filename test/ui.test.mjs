import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {formatDuration,formatGeneratedAt,transcriptBlocks} from '../ui.mjs';
for(const immediate of [true,false]) test(`audio errors appear next to the player (${immediate?'immediate':'asynchronous'} failure)`, async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const script=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
   .replace('import {formatDuration,formatGeneratedAt,transcriptBlocks} from "./ui.mjs";',
     'const {formatDuration,formatGeneratedAt,transcriptBlocks}=helpers;');
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.listeners={}}
  append(...children){this.children.push(...children)}
  replaceChildren(...children){this.children=children}
  setAttribute(){}
  addEventListener(event,handler){this.listeners[event]=handler}
  set src(value){if(immediate)this.listeners.error?.()}
 }
 const host=new Element('section');
 runInNewContext(script,{
  document:{querySelector:()=>host,createElement:tag=>new Element(tag)},
  window:{addEventListener(){}},location:{hash:'#episode'},
  fetch:async()=>({ok:true,json:async()=>({title:'Episode',categories:[],audioUrl:'/api/audio?id=episode',script:{utterances:[]}})}),
  helpers:{formatDuration,formatGeneratedAt,transcriptBlocks}
 });
 await new Promise(resolve=>setImmediate(resolve));
 const card=host.children.find(child=>child.tag==='article');
 const playerIndex=card.children.findIndex(child=>child.tag==='audio');
 if(!immediate)card.children[playerIndex].listeners.error();
 const notice=card.children[playerIndex+1];
 assert.ok(notice.textContent?.includes('Не удалось загрузить аудио'));
 assert.notEqual(notice.hidden,true);
});
test('ready audio duration rounds to seconds, including numeric strings',()=>{
  assert.equal(formatDuration('343815'),'5:44');
  assert.equal(formatDuration('66550'),'1:07');
  assert.equal(formatDuration(null),'');
  assert.equal(formatDuration('bad'),'');
  assert.equal(formatGeneratedAt(null),'');
  assert.ok(formatGeneratedAt('2026-12-08T09:04:00Z').includes('2026'));
});
test('merge only adjacent identical translations, keeping explanation and original script',()=>{
 const ja={id:'ja',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра еду в Японию.'};
 const ru={id:'ru',locale:'ru-RU',text:'Завтра еду в Японию. Просто сообщаю о планах.'};
 const script=[ja,ru,{locale:'ru-RU',text:'Завтра еду в Японию.'},ja,{locale:'ru-RU',text:'Завтра я еду в Японию.'}];
 const before=JSON.stringify(script), out=transcriptBlocks(script);
 assert.equal(out.length,4);assert.equal(out[0].explanation,'Просто сообщаю о планах.');
 assert.deepEqual(out[0].utteranceIds,['ja','ru']);
 assert.equal(out[1].text,'Завтра еду в Японию.');
 assert.equal(out[3].text,'Завтра я еду в Японию.');
 assert.equal(JSON.stringify(script),before);
 assert.equal(transcriptBlocks([ja,{locale:'ru-RU',text:ja.translation}]).length,1);
});
test('hide only an immediately preceding duplicate Russian prompt from a Japanese translation',()=>{
 const first={id:'first',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const repeated={id:'repeated',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const answer={id:'answer',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра еду в Японию.'};
 const script=[first,repeated,answer], before=JSON.stringify(script);
 const out=transcriptBlocks(script);
 assert.deepEqual(out.map(row=>row.id),['first','repeated','answer']);
 assert.equal(out[0].text,first.text);
 assert.equal(out[1].text,repeated.text);
 assert.equal(out[2].text,answer.text);
 assert.equal(out[2].translation,undefined);
 assert.equal(JSON.stringify(script),before);
});
test('preserve a nonmatching Russian prompt and Japanese translation',()=>{
 const prompt={id:'prompt',locale:'ru-RU',text:'Завтра еду в Японию.'};
 const answer={id:'answer',locale:'ja-JP',text:'明日、日本へ行きます。',translation:'Завтра лечу в Японию.'};
 const out=transcriptBlocks([prompt,answer]);
 assert.equal(out[1].translation,answer.translation);
});
