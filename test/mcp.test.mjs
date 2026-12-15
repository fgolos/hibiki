import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {makeServer,makeHandler,boundedMcpBody} from '../api/mcp.mjs';
import {authConfig,READ,WRITE,CLIENT,COPILOT_CLIENT,REDIRECT,hash,bindCodeChallenge,authorizationRequest,tokenRequest,now} from '../src/mcp-auth.mjs';
import {renderAzure} from '../src/azure-tts.mjs';
import {libraryOps} from '../src/mcp-library.mjs';
import {validateScript} from '../src/script.mjs';
const env={VERCEL_ENV:'preview',HIBIKI_MCP_ORIGIN:'https://example.test',HIBIKI_MCP_KEY:'unit-test-key-not-a-real-secret-12345'};
const config=authConfig(env);
const id='350f22e6-64f0-4879-9741-6c7d93c2ac28';
const script={version:1,title:'Test',categories:['Test'],utterances:[{id:'a',locale:'ja-JP',text:'日本語'},{id:'b',locale:'ru-RU',text:'Японский язык'}]};
test('OAuth fails closed in production/unconfigured, checks PKCE and callback',()=>{
  assert.equal(authConfig({...env,VERCEL_ENV:'production'}),null);
  assert.equal(authConfig({...env,HIBIKI_MCP_KEY:'short'}),null);
  const q={client_id:CLIENT,redirect_uri:REDIRECT,resource:config.resource,response_type:'code',code_challenge_method:'S256',code_challenge:hash('v'.repeat(43)),state:'test',scope:READ+' '+WRITE};
  assert.equal(authorizationRequest(q,config),READ+' '+WRITE);
  for(const change of [{redirect_uri:'https://other.test'},{resource:'https://other.test'},{code_challenge_method:'plain'},{scope:'admin'}])assert.ok(!authorizationRequest({...q,...change},config));
  const b={grant_type:'authorization_code',client_id:CLIENT,redirect_uri:REDIRECT,resource:config.resource,code:hash('code'),code_verifier:'v'.repeat(43)};
  assert.ok(tokenRequest(b,config));assert.ok(!tokenRequest({...b,code_verifier:'short'},config));
});
test('Copilot OAuth permits only a loopback callback and binds PKCE to its client and redirect',()=>{
  const redirect='http://127.0.0.1:33418/';
  const q={client_id:COPILOT_CLIENT,redirect_uri:redirect,response_type:'code',resource:config.resource,code_challenge_method:'S256',code_challenge:hash('v'.repeat(43)),state:'test',scope:READ+' '+WRITE};
  assert.equal(authorizationRequest(q,config),READ+' '+WRITE);
  for(const change of [{redirect_uri:'https://example.test/callback'},{redirect_uri:'http://localhost:33418/'},{redirect_uri:'http://127.0.0.1/'},{redirect_uri:'http://127.0.0.1:33418/callback'},{redirect_uri:'http://user@127.0.0.1:33418/'}])assert.ok(!authorizationRequest({...q,...change},config));
  assert.ok(!authorizationRequest({...q,client_id:CLIENT},config));
  const bound=bindCodeChallenge(q.code_challenge,COPILOT_CLIENT,redirect);
  assert.equal(bound,bindCodeChallenge(hash('v'.repeat(43)),COPILOT_CLIENT,redirect));
  assert.notEqual(bound,bindCodeChallenge(q.code_challenge,COPILOT_CLIENT,'http://127.0.0.1:33419/'));
  assert.notEqual(bound,bindCodeChallenge(q.code_challenge,CLIENT,redirect));
  assert.notEqual(bound,bindCodeChallenge(hash('wrong-verifier'),COPILOT_CLIENT,redirect));
});
test('access tokens reject tampering, wrong audience and expiry',()=>{
  const claims={iss:config.issuer,aud:config.resource,sub:'owner',client_id:CLIENT,scope:READ,exp:now()+60};
  const token=config.sign('access',claims);
  const access=t=>config.access({headers:{authorization:'Bearer '+t}});
  assert.deepEqual(access(token),claims);assert.ok(!access(token+'x'));
  const copilotClaims={...claims,client_id:COPILOT_CLIENT};
  assert.deepEqual(access(config.sign('access',copilotClaims)),copilotClaims);
  for(const change of [{aud:'other'},{exp:now()-1},{sub:'other'},{scope:'admin'},{client_id:'other'}])assert.ok(!access(config.sign('access',{...claims,...change})));
  assert.ok(!access(config.sign('flow',claims)));
});
test('initial MCP challenge requests write scope only in Preview',async()=>{
  const keys=['VERCEL_ENV','HIBIKI_MCP_ORIGIN','HIBIKI_MCP_KEY'];
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  const response=()=>({headers:{},statusCode:200,body:null,setHeader(key,value){this.headers[key.toLowerCase()]=value;},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
  try{
    Object.assign(process.env,env);
    const preview=response();
    await makeHandler()({method:'GET',headers:{}},preview);
    assert.equal(preview.statusCode,401);
    assert.equal(preview.headers['www-authenticate'],config.challenge(READ+' '+WRITE));

    process.env.VERCEL_ENV='production';
    const production=response();
    await makeHandler()({method:'GET',headers:{}},production);
    assert.equal(production.statusCode,503);
    assert.equal(production.headers['www-authenticate'],undefined);
  }finally{
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});
async function connected(scope,ops){
  const server=makeServer({claims:{scope},ops,challenge:config.challenge});
  const client=new Client({name:'test',version:'1'});const [ct,st]=InMemoryTransport.createLinkedPair();
  await server.connect(st);await client.connect(ct);return {client,close:async()=>{await client.close();await server.close();}};
}
test('real SDK handshake lists 9 annotated tools; read-only token cannot create or render',async()=>{
  let calls=0;const {client,close}=await connected(READ,{list_episodes:async()=>[{id}],create_episode:async()=>{calls++;},render_episode:async()=>{calls++;}});
  try{
    const {tools}=await client.listTools();assert.equal(tools.length,9);
    assert.equal(tools.find(t=>t.name==='delete_episode').annotations.destructiveHint,true);
    const r=await client.callTool({name:'list_episodes',arguments:{}});assert.equal(JSON.parse(r.content[0].text)[0].id,id);
    const denied=await client.callTool({name:'create_episode',arguments:{script,idempotency_key:'test'}});assert.equal(denied.isError,true);assert.equal(calls,0);
    const render=await client.callTool({name:'render_episode',arguments:{id,revision:1}});assert.equal(render.isError,true);assert.equal(calls,0);
  }finally{await close();}
});
test('write token sends original structured utterances and stable key',async()=>{
  const {client,close}=await connected(READ+' '+WRITE,{create_episode:async args=>args});
  const scriptWithCue={...script,learnerProficiency:'intermediate',utterances:[
    {...script.utterances[0],expectedAnswerId:'b',adaptiveDifficulty:'standard'},
    script.utterances[1],
    {id:'c',locale:'ja-JP',text:'回答。',pauseAfterMs:4000,responseCueBeforePause:true}
  ]};
  try{const r=await client.callTool({name:'create_episode',arguments:{script:scriptWithCue,idempotency_key:'test'}});assert.deepEqual(JSON.parse(r.content[0].text),{script:scriptWithCue,idempotency_key:'test'});}finally{await close();}
});
test('MCP discovers readingAnnotations and preserves display and speech annotations through create and revise storage',async()=>{
  const calls=[];
  const sql=async(strings,...values)=>{
    calls.push({query:strings.join(' '),values});
    return [{id,revision:calls.length,status:'queued'}];
  };
  const {client,close}=await connected(READ+' '+WRITE,libraryOps(sql,{origin:'https://example.test'}));
  const annotated={...script,utterances:[
    {id:'a',locale:'ja-JP',text:'日本語。',reading:'にほんご。',
      readingAnnotations:[{start:0,end:3,surface:'日本語',kana:'にほんご'}]},
    {id:'b',locale:'ja-JP',text:'人気',readingAnnotations:[{start:0,end:2,surface:'人気',kana:'ひとけ'}],
      ttsAnnotations:[{start:0,end:2,surface:'人気',ttsAlias:'ひとけ'}]}
  ]};
  try{
    assert.deepEqual(validateScript(annotated),[]);
    const {tools}=await client.listTools();
    for(const name of ['create_episode','revise_episode']){
      const tool=tools.find(item=>item.name===name);
      assert.ok(tool);
      assert.match(tool.description,/readingAnnotations.*display furigana/);
      assert.ok(tool.inputSchema.properties.script.properties.utterances.items.properties.readingAnnotations);
    }
    for(const [name,args] of [
      ['create_episode',{script:annotated,idempotency_key:'test'}],
      ['revise_episode',{script:annotated,id,expected_revision:1}]
    ]){
      const result=await client.callTool({name,arguments:args});
      assert.equal(result.isError,undefined);
    }
    assert.equal(calls.length,2);
    for(const call of calls){
      const stored=call.values.find(value=>value===JSON.stringify(annotated));
      assert.equal(stored,JSON.stringify(annotated));
      assert.deepEqual(JSON.parse(stored),annotated);
    }
    const invalid=structuredClone(annotated);
    invalid.utterances[0].readingAnnotations[0].kana='not-kana';
    for(const [name,args] of [
      ['create_episode',{script:invalid,idempotency_key:'invalid-test'}],
      ['revise_episode',{script:invalid,id,expected_revision:2}]
    ]){
      const result=await client.callTool({name,arguments:args});
      assert.equal(result.isError,true);
    }
    assert.equal(calls.length,2);
  }finally{await close();}
});
test('adaptive timing render requirement is reported explicitly',async()=>{
  const {client,close}=await connected(READ+' '+WRITE,{
    prepare_render:async()=>{throw Error('Adaptive recall timing requires Speech SDK bookmark timelines');}
  });
  try{
    const result=await client.callTool({name:'prepare_render',arguments:{id,revision:1,transport:'rest'}});
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/Adaptive recall timing requires Speech SDK bookmark timelines/);
  }finally{await close();}
});
test('render disabled before database or provider access',async()=>{
  const ops=libraryOps(()=>{throw Error('SQL should not be called');},{origin:'https://example.test',env:{}});
  await assert.rejects(ops.render_episode({id,revision:1}),/Rendering disabled/);
});
test('render failure never issues active revision update',async()=>{
  const calls=[];const sql=async(strings,...vals)=>{calls.push(strings.join(' '));return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:1}]:[{revision:2}];};
  sql.transaction=()=>{throw Error('unexpected transaction');};
  const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview'},render:async()=>{throw Error('provider failed');}});
  const r=await ops.render_episode({id,revision:2});assert.equal(r.status,'failed');assert.ok(calls.at(-1).includes("status='failed'"));assert.ok(!calls.some(s=>s.includes('SET active_revision')));
});

test('OAuth consent form permits same-origin browser POST, retains nonce and origin checks',async()=>{
  const {default:handler}=await import('../api/oauth.mjs');
  const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const res=()=>({headers:{},statusCode:200,body:null,setHeader(k,v){this.headers[k.toLowerCase()]=v;},status(n){this.statusCode=n;return this;},send(v){this.body=v;return this;},json(v){this.body=v;return this;},end(){return this;}});
  try {
    const get=res();
    await handler({method:'GET',query:{route:'authorize',client_id:CLIENT,redirect_uri:REDIRECT,response_type:'code',resource:config.resource,code_challenge_method:'S256',code_challenge:hash('v'.repeat(43)),state:'test',scope:READ},headers:{}},get);
    assert.equal(get.statusCode,200);
    assert.equal(get.headers['referrer-policy'],'same-origin');
    assert.equal(get.headers['content-security-policy'],"default-src 'none'; form-action 'self' "+REDIRECT+"; frame-ancestors 'none'; base-uri 'none'");
    const cookie=get.headers['set-cookie'].split(';')[0];
    const flow=get.body.match(/name="flow" value="([^"]+)"/)[1];
    const post=async(origin,sessionCookie=cookie)=>{
      const out=res();
      await handler({method:'POST',query:{route:'authorize'},headers:{origin,cookie:sessionCookie},body:{flow,password:'deliberately-wrong-test-password'}},out);
      return out;
    };
    const same=await post(config.issuer);
    assert.equal(same.statusCode,403);
    assert.match(same.body,/Неверный ключ/);
    assert.equal((await post('https://other.test')).body,'Invalid origin');
    assert.equal((await post('null')).body,'Invalid origin');
    assert.equal((await post(config.issuer,'')).body,'Expired session');
    const copilotGet=res();
    await handler({method:'GET',query:{route:'authorize',client_id:COPILOT_CLIENT,redirect_uri:'http://127.0.0.1:33418/',response_type:'code',resource:config.resource,code_challenge_method:'S256',code_challenge:hash('v'.repeat(43)),state:'copilot',scope:READ+' '+WRITE},headers:{}},copilotGet);
    assert.equal(copilotGet.statusCode,200);assert.match(copilotGet.body,/Разрешить Copilot читать и редактировать/);
    const copilotPolicy="default-src 'none'; form-action 'self' "+REDIRECT+" http://127.0.0.1:33418/; frame-ancestors 'none'; base-uri 'none'";
    assert.equal(copilotGet.headers['content-security-policy'],copilotPolicy);
    const copilotCookie=copilotGet.headers['set-cookie'].split(';')[0],copilotFlow=copilotGet.body.match(/name="flow" value="([^"]+)"/)[1];
    const copilotDenied=res();
    await handler({method:'POST',query:{route:'authorize'},headers:{origin:config.issuer,cookie:copilotCookie},body:{flow:copilotFlow,password:'deliberately-wrong-test-password'}},copilotDenied);
    assert.equal(copilotDenied.statusCode,403);assert.match(copilotDenied.body,/Разрешить Copilot читать и редактировать/);
    assert.equal(copilotDenied.headers['content-security-policy'],copilotPolicy);
    const invalidRedirect=res();
    await handler({method:'GET',query:{route:'authorize',client_id:COPILOT_CLIENT,redirect_uri:'http://localhost:33418/',response_type:'code',resource:config.resource,code_challenge_method:'S256',code_challenge:hash('v'.repeat(43)),state:'copilot'},headers:{}},invalidRedirect);
    assert.equal(invalidRedirect.statusCode,400);
    assert.equal(invalidRedirect.headers['content-security-policy'],get.headers['content-security-policy']);
  }finally{
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});

test('rendering is preview-only and failed revisions cannot be retried',async()=>{
  const sql=async()=>[{id,revision:2,status:'failed',script,active_revision:1}];
  const noRender=async()=>{throw Error('must not synthesize');};
  const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview'},render:noRender});
  await assert.rejects(ops.render_episode({id,revision:1}),/Revision conflict/);
  assert.equal((await ops.render_episode({id,revision:2})).status,'failed');
  await assert.rejects(libraryOps(sql,{env:{VERCEL_ENV:'production'}}).render_episode({id,revision:2}),/Rendering disabled/);
});

test('invalid speech plan does not claim or synthesize a revision',async()=>{
 let calls=0;
 const sql=async()=>{calls++;return [{id,revision:2,status:'queued',script:{...script,utterances:[{id:'a',locale:'ru-RU',text:'Привет 日本語'}]},active_revision:1}];};
 const ops=libraryOps(sql,{env:{VERCEL_ENV:'preview'},render:async()=>{throw Error('unexpected render');}});
 await assert.rejects(ops.render_episode({id,revision:2}),/unsupported script/);assert.equal(calls,1);
});
test('one claim succeeds; new revision stores audio before activating it',async()=>{
 let status='queued',active=1,renders=0;const events=[];
 const sql=(strings,...vals)=>{
   const query=strings.join(' ');
   if(query.includes('SELECT e.id, e.title'))return Promise.resolve([{id,revision:2,status,script,active_revision:active}]);
   if(query.includes("SET status='running'")){if(status!=='queued')return Promise.resolve([]);status='running';events.push('claim');return Promise.resolve([{revision:2}]);}
   if(query.includes("SET status='ready'")){assert.equal(events.at(-1),'store');events.push('ready');status='ready';return Promise.resolve([]);}
   if(query.includes('SET active_revision')){assert.equal(status,'ready');active=2;events.push('activate');return Promise.resolve([]);}
   throw Error('Unexpected query');
 };
 sql.transaction=async queries=>Promise.all(queries);
 const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview'},
 render:async()=>{renders++;assert.equal(active,1);return {bytes:Buffer.alloc(44),durationMs:1000};},
 storage:()=>({put:async()=>{assert.equal(active,1);events.push('store');}})});
 const [a,b]=await Promise.all([ops.render_episode({id,revision:2}),ops.render_episode({id,revision:2})]);
 assert.equal(renders,1);assert.equal(active,2);assert.equal(a.status,'ready');assert.ok(['running','ready'].includes(b.status));
 assert.deepEqual(events,['claim','store','ready','activate']);
});
test('real adapter quality failure is recorded without uploading or changing active audio',async()=>{
 const calls=[];const sql=async(strings)=>{calls.push(strings.join(' '));return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:1}]:[{revision:2}];};
 sql.transaction=()=>{throw Error('unexpected transaction');};
 const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview',AZURE_SPEECH_REGION:'test',AZURE_SPEECH_KEY:'fake'},
 render:(s,e,_req,g)=>renderAzure(s,e,async()=>({ok:true,arrayBuffer:async()=>Buffer.alloc(10)}),g),
 storage:()=>{throw Error('unexpected upload');}});
 const result=await ops.render_episode({id,revision:2});
 assert.equal(result.status,'failed');assert.equal(result.code,'audio_invalid');
 assert.ok(calls.at(-1).includes("status='failed'"));assert.ok(!calls.some(s=>s.includes('SET active_revision')));
});
test('later silent clip after a valid one fails the whole revision: no partial upload, old revision stays active',async()=>{
 const pcm=(ms,quietFromMs=Infinity)=>{const n=ms*24,b=Buffer.alloc(44+n*2);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);
  for(let i=0;i<n&&i/24<quietFromMs;i++)b.writeInt16LE(i%2?3000:-3000,44+i*2);return b;};
 const calls=[];const sql=async(strings,...vals)=>{calls.push({sql:strings.join(' '),vals});return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:1}]:[{revision:2}];};
 sql.transaction=()=>{throw Error('unexpected transaction');};
 let requests=0;
 const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview',AZURE_SPEECH_REGION:'test',AZURE_SPEECH_KEY:'fake'},
 render:(s,e,_req,g)=>renderAzure(s,e,async()=>({ok:true,arrayBuffer:async()=>++requests===1?pcm(1000):pcm(9000,20)}),g,{now:()=>0,wait:async()=>{}}),
 storage:()=>{throw Error('unexpected upload');}});
 const r=await ops.render_episode({id,revision:2});
 assert.equal(requests,2);assert.equal(r.status,'failed');
 assert.deepEqual(r.diagnostic,{fragmentIndex:2,durationMs:9000,longestQuietMs:8980,longestQuietStartMs:20,quietPercent:100});
 assert.ok(calls.at(-1).sql.includes("status='failed'")&&calls.at(-1).sql.includes("status='running'"));
 assert.ok(calls.at(-1).vals.includes('audio_too_short_f2'));
 assert.ok(!calls.some(c=>c.sql.includes('SET active_revision')||c.sql.includes("SET status='ready'")));
});

test('MCP rejects oversized or batched requests and oversized collections before Zod',()=>{
 const valid={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'create_episode',arguments:{script,idempotency_key:'test'}}};
 assert.deepEqual(boundedMcpBody(valid),valid);
 assert.deepEqual(boundedMcpBody(JSON.stringify(valid)),valid);
 for(const b of [undefined,[],[valid],{...valid,extra:'a'.repeat(131072)},'x'.repeat(131073),'bad-json',
   {...valid,params:{arguments:{script:{utterances:Array(201).fill({})}}}},
   {...valid,params:{arguments:{categories:Array(13).fill('x')}}}])assert.equal(boundedMcpBody(b),null);
});

test('clip failure records ordinal and returns only safe numeric diagnostic fields',async()=>{
 const calls=[];
 const sql=async(strings,...vals)=>{calls.push({sql:strings.join(' '),vals});return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:1}]:[{revision:2}];};
 sql.transaction=()=>{throw Error('unexpected transaction');};
 const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview'},render:async()=>{throw Object.assign(Error('private provider response'),{statusCode:'audio_excess_silence',fragmentIndex:2,audioMetrics:{durationMs:10000,longestQuietMs:4800,longestQuietStartMs:2000,quietPercent:48,private:'not exposed'}});}});
 const r=await ops.render_episode({id,revision:2});
 assert.equal(r.status,'failed');assert.equal(r.code,'audio_excess_silence');
 assert.deepEqual(r.diagnostic,{fragmentIndex:2,durationMs:10000,longestQuietMs:4800,longestQuietStartMs:2000,quietPercent:48});
 assert.ok(calls.at(-1).vals.includes('audio_excess_silence_f2'));
 assert.ok(!calls.some(c=>c.sql.includes('SET active_revision')));
 assert.doesNotMatch(JSON.stringify(r),/private/);
});
