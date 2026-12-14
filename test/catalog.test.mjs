import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { catalog } from '../src/catalog.mjs';
const script = JSON.parse(await readFile(new URL('../examples/lesson-26.json', import.meta.url)));
const result = { id: 'b6b9eee4-1746-4e73-a0f6-e92cf08bb41d', revision: 1, status: 'queued' };
test('valid create passes bound values and returns stable id', async () => {
  const calls = [];
  const c = catalog(async (strings, ...values) => {
    calls.push(values);
    return [result];
  });
  assert.deepEqual(await c.create(script, 'fixture-key'), result);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('fixture-key'));
  assert.ok(calls[0].includes(JSON.stringify(script)));
});
test('identical retry returns original episode; different script conflicts', async () => {
  let calls = 0;
  const c = catalog(async () => ++calls === 1 ? [] : [{ ...result, same: true }]);
  assert.deepEqual(await c.create(script, 'fixture-key'), result);
  const conflict = catalog(async () => []);
  await assert.rejects(conflict.create(script, 'fixture-key'), /conflict/);
});
test('validation rejects malformed inputs before doing SQL', async () => {
  const c = catalog(() => { throw new Error('Unexpected SQL call'); });
  await assert.rejects(c.create({}, 'fixture-key'));
  await assert.rejects(c.create(script, 'bad key'), /idempotency/);
  await assert.rejects(c.get('bad id'), /episode ID/);
  await assert.rejects(c.list({ limit: 1000 }), /Invalid search/);
  await assert.rejects(c.list({ offset: -1 }), /Invalid search/);
  await assert.rejects(c.list({ offset: Number.MAX_SAFE_INTEGER + 1 }), /Invalid search/);
});

test('list and detail return metadata of the playable revision, never draft duration',async()=>{
  const calls=[];
  const c=catalog(async (parts)=>{calls.push(parts.join(' '));return [];});
  await c.list();await c.get(result.id);
  for(const query of calls){
    assert.match(query,/active\.duration_ms/);
    assert.match(query,/active\.updated_at AS generated_at/);
    assert.match(query,/active\.revision = e\.active_revision AND active\.status = 'ready'/);
  }
  assert.match(calls[1],/CASE WHEN active\.revision <> latest\.revision THEN active\.script END AS active_script/);
  assert.match(calls[1],/active\.audio_timeline/);
  assert.match(calls[1],/active\.revision AS audio_timeline_revision/);
  assert.match(calls[1],/jsonb_build_object/);
  assert.match(calls[1],/LEFT JOIN render_jobs job/);
  assert.match(calls[1],/'warnings',job\.warnings/);
  assert.match(calls[1],/'cleanup_pending',job\.cleanup_pending/);
  assert.match(calls[1],/WHEN job\.status='ready' THEN 'ready'/);
  assert.match(calls[1],/WHEN job\.status='failed' THEN 'failed'/);
});
