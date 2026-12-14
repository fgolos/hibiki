import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateScript } from '../src/script.mjs';
const fixture = () => JSON.parse(readFileSync(new URL('../examples/lesson-26.json', import.meta.url), 'utf8'));
test('valid multilingual lesson', () => assert.deepEqual(validateScript(fixture()), []));
test('invalid shape and empty script', () => {
  assert.ok(validateScript(null).length);
  assert.ok(validateScript({...fixture(), utterances: []}).length);
});
test('duplicate IDs, unsupported locale and malformed timing rejected', () => {
  const s = fixture();
  s.utterances[1].id = s.utterances[0].id;
  s.utterances[1].locale = 'invalid';
  s.utterances[1].pauseAfterMs = -100;
  assert.equal(validateScript(s).length, 4);
});
test('response cue supports explicit, including zero, and adaptive pauses',()=>{
  const s=fixture();
  s.utterances[1].pauseAfterMs=4000;
  s.utterances[1].responseCueBeforePause=true;
  assert.deepEqual(validateScript(s),[]);
  s.utterances[1].pauseAfterMs=0;
  assert.deepEqual(validateScript(s),[]);
  delete s.utterances[1].pauseAfterMs;
  assert.ok(validateScript(s).some(e=>e.includes('requires an authored or adaptive pause')));
  s.utterances[1].responseCueBeforePause='yes';
  assert.ok(validateScript(s).some(e=>e.includes('must be boolean')));
  const adaptive=fixture();
  adaptive.learnerProficiency='intermediate';
  adaptive.utterances[0].adaptiveDifficulty='easy';
  adaptive.utterances[0].expectedAnswerId=adaptive.utterances[1].id;
  adaptive.utterances[0].responseCueBeforePause=true;
  assert.deepEqual(validateScript(adaptive),[]);
});
test('unbounded input rejected', () => {
  const s = fixture();
  s.utterances[0].text = 'a'.repeat(30001);
  s.utterances[0].rate = Infinity;
  assert.ok(validateScript(s).length >= 3);
});
test('answer links require a different utterance in the same revision',()=>{
  const s=fixture();
  s.utterances[0].expectedAnswerId=s.utterances[1].id;
  assert.deepEqual(validateScript(s),[]);
  s.utterances[0].expectedAnswerId='missing';
  assert.ok(validateScript(s).some(e=>e.includes('expectedAnswerId must reference')));
  s.utterances[0].expectedAnswerId=s.utterances[0].id;
  assert.ok(validateScript(s).some(e=>e.includes('expectedAnswerId must reference')));
});

test('pronunciation annotations validate exact UTF-16 spans, locale and exclusive values',()=>{
  const s={version:1,title:'Pronunciation',categories:[],utterances:[
    {id:'ja',locale:'ja-JP',text:'😀人気とは。',ttsAnnotations:[
      {start:2,end:4,surface:'人気',ttsAlias:'ひとけ'},
      {start:5,end:6,surface:'は',ttsAlias:'わ'}
    ]},
    {id:'ru',locale:'ru-RU',text:'Это замок.',ttsAnnotations:[
      {start:4,end:9,surface:'замок',ipa:'ˈzamək'}
    ]}
  ]};
  assert.deepEqual(validateScript(s),[]);
  s.utterances[1].ttsAnnotations[0]={start:4,end:9,surface:'замок',ttsAlias:'за́мок'};
  assert.deepEqual(validateScript(s),[]);
  const invalid=[
    a=>a.start=1,
    a=>a.end=999,
    a=>a.surface='人気違い',
    a=>a.ttsAlias='ни́нки',
    a=>a.ipa='ˈninki',
    a=>a.extra='ignored',
    a=>{delete a.ttsAlias;a.ipa='замок';},
    a=>{delete a.ttsAlias;a.ipa='ˈ<bad>';},
    a=>{delete a.ttsAlias;delete a.ipa;}
  ];
  for(const mutate of invalid){
    const copy=structuredClone(s);mutate(copy.utterances[0].ttsAnnotations[0]);
    assert.ok(validateScript(copy).some(e=>e.includes('ttsAnnotations')));
  }
  const overlap=structuredClone(s);
  overlap.utterances[0].ttsAnnotations[1]={start:3,end:4,surface:'気',ttsAlias:'き'};
  assert.ok(validateScript(overlap).some(e=>e.includes('overlaps')));
  const conflicting=structuredClone(s);conflicting.utterances[0].reading='ひとけとは。';
  assert.ok(validateScript(conflicting).some(e=>e.includes('cannot be combined')));
  const wrongLocale=structuredClone(s);wrongLocale.utterances[1].ttsAnnotations[0].ttsAlias='かな';
  assert.ok(validateScript(wrongLocale).some(e=>e.includes('ttsAlias')));
});

test('furigana annotations validate author-supplied kana spans independently of TTS annotations',()=>{
  const s={version:1,title:'Furigana',categories:[],utterances:[
    {id:'ja',locale:'ja-JP',text:'😀食べる。',readingAnnotations:[
      {start:2,end:6,surface:'食べる。',kana:'たべる'}
    ],ttsAnnotations:[{start:2,end:3,surface:'食',ttsAlias:'た'}]}
  ]};
  assert.deepEqual(validateScript(s),[]);
  const invalid=[
    a=>a.start=1,
    a=>a.end=99,
    a=>a.surface='食べた。',
    a=>a.kana='tabe',
    a=>a.kana='たべる。',
    a=>a.extra='ignored'
  ];
  for(const mutate of invalid){
    const copy=structuredClone(s);mutate(copy.utterances[0].readingAnnotations[0]);
    assert.ok(validateScript(copy).some(e=>e.includes('readingAnnotations')));
  }
  const katakana=structuredClone(s);
  katakana.utterances[0].readingAnnotations[0].kana='タベル';
  assert.deepEqual(validateScript(katakana),[]);
  const overlap=structuredClone(s);
  overlap.utterances[0].readingAnnotations.push({start:4,end:5,surface:'る',kana:'る'});
  assert.ok(validateScript(overlap).some(e=>e.includes('overlaps')));
  const outOfOrder=structuredClone(s);
  outOfOrder.utterances[0].readingAnnotations=[
    {start:4,end:5,surface:'る',kana:'る'},
    {start:2,end:3,surface:'食',kana:'しょく'}
  ];
  assert.ok(validateScript(outOfOrder).some(e=>e.includes('overlaps or precedes')));
  const wrongLocale=structuredClone(s);
  wrongLocale.utterances[0].locale='ru-RU';
  assert.ok(validateScript(wrongLocale).some(e=>e.includes('readingAnnotations require ja-JP')));
  const withReading=structuredClone(s);
  delete withReading.utterances[0].ttsAnnotations;
  withReading.utterances[0].reading='たべる。';
  assert.deepEqual(validateScript(withReading),[]);
  withReading.utterances[0].ttsAnnotations=s.utterances[0].ttsAnnotations;
  assert.ok(validateScript(withReading).some(e=>e.includes('.ttsAnnotations cannot be combined with reading')));
  const empty=structuredClone(s);
  empty.utterances[0].readingAnnotations=[];
  assert.ok(validateScript(empty).some(e=>e.includes('must contain 1–100 annotations')));
});
