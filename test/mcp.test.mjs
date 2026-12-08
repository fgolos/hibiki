import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {makeServer} from '../api/mcp.mjs';
import {authConfig,READ,WRITE,CLIENT,REDIRECT,hash,authorizationRequest,tokenRequest,now} from '../src/mcp-auth.mjs';
import {libraryOps} from '../src/mcp-library.mjs';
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
test('access tokens reject tampering, wrong audience and expiry',()=>{
  const claims={iss:config.issuer,aud:config.resource,sub:'owner',client_id:CLIENT,scope:READ,exp:now()+60};
  const token=config.sign('access',claims);
  const access=t=>config.access({headers:{authorization:'Bearer '+t}});
  assert.deepEqual(access(token),claims);assert.ok(!access(token+'x'));
  for(const change of [{aud:'other'},{exp:now()-1},{sub:'other'},{scope:'admin'}])assert.ok(!access(config.sign('access',{...claims,...change})));
  assert.ok(!access(config.sign('flow',claims)));
});
async function connected(scope,ops){
  const server=makeServer({claims:{scope},ops,challenge:config.challenge});
  const client=new Client({name:'test',version:'1'});const [ct,st]=InMemoryTransport.createLinkedPair();
  await server.connect(st);await client.connect(ct);return {client,close:async()=>{await client.close();await server.close();}};
}
test('real SDK handshake lists 8 annotated tools; read-only token cannot write',async()=>{
  let calls=0;const {client,close}=await connected(READ,{list_episodes:async()=>[{id}],create_episode:async()=>{calls++;}});
  try{
    const {tools}=await client.listTools();assert.equal(tools.length,8);
    assert.equal(tools.find(t=>t.name==='delete_episode').annotations.destructiveHint,true);
    const r=await client.callTool({name:'list_episodes',arguments:{}});assert.equal(JSON.parse(r.content[0].text)[0].id,id);
    const denied=await client.callTool({name:'create_episode',arguments:{script,idempotency_key:'test'}});assert.equal(denied.isError,true);assert.equal(calls,0);
  }finally{await close();}
});
test('write token sends original structured utterances and stable key',async()=>{
  const {client,close}=await connected(READ+' '+WRITE,{create_episode:async args=>args});
  try{const r=await client.callTool({name:'create_episode',arguments:{script,idempotency_key:'test'}});assert.deepEqual(JSON.parse(r.content[0].text),{script,idempotency_key:'test'});}finally{await close();}
});
test('render disabled before database or provider access',async()=>{
  const ops=libraryOps(()=>{throw Error('SQL should not be called');},{origin:'https://example.test',env:{}});
  await assert.rejects(ops.render_episode({id,revision:1}),/Rendering disabled/);
});
test('render failure never issues active revision update',async()=>{
  const calls=[];const sql=async(strings,...vals)=>{calls.push(strings.join(' '));return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:1}]:[{revision:2}];};
  sql.transaction=()=>{throw Error('unexpected transaction');};
  const ops=libraryOps(sql,{origin:'https://example.test',env:{VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'2'},render:async()=>{throw Error('provider failed');}});
  const r=await ops.render_episode({id,revision:2});assert.equal(r.status,'failed');assert.ok(calls.at(-1).includes("status='failed'"));assert.ok(!calls.some(s=>s.includes('SET active_revision')));
});

test('invalid one-request lesson audio cannot replace the active revision',async()=>{
  const {renderSpeech,pcmToWav}=await import('../src/speech.mjs');
  const calls=[];const sql=async(strings,...vals)=>{calls.push(strings.join(' '));return calls.length===1?[{id,revision:2,status:'queued',script,active_revision:null}]:[{revision:2}];};
  sql.transaction=()=>{throw Error('unexpected transaction');};
  const env={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'2',HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging-single',AZURE_SPEECH_REGION:'westeurope',AZURE_SPEECH_KEY:'unit-test-key'};
  const render=(s,e,_request,grant)=>renderSpeech(s,e,async()=>({ok:true,arrayBuffer:async()=>pcmToWav(Buffer.alloc(4800))}),grant);
  const result=await libraryOps(sql,{origin:'https://example.test',env,render}).render_episode({id,revision:2});
  assert.equal(result.status,'failed');assert.ok(calls.at(-1).includes("status='failed'"));assert.ok(!calls.some(s=>s.includes('SET active_revision')));
});

test('one-request audition refuses to render over an active episode',async()=>{
  let queries=0;const sql=async()=>{queries++;return [{id,revision:2,status:'queued',script,active_revision:1}];};
  const env={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'2',HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging-single'};
  const ops=libraryOps(sql,{env,render:async()=>{throw Error('must not render');}});
  await assert.rejects(ops.render_episode({id,revision:2}),/without active audio/);
  assert.equal(queries,1);
});

test('one-request audition keeps active-audio guards in the claim and publication updates',async()=>{
  const calls=[];const sql=(strings,...values)=>{
    const query=strings.join('?');calls.push({query,values});
    if(query.includes('SELECT e.id, e.title'))return Promise.resolve([{id,revision:1,status:'queued',script,active_revision:null}]);
    if(query.includes("SET status='running'"))return Promise.resolve([{revision:1}]);
    return Promise.resolve([]);
  };
  sql.transaction=async queries=>Promise.all(queries);
  const env={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'1',HIBIKI_RENDER_PROFILE:'azure-masha-mai-encouraging-single'};
  const ops=libraryOps(sql,{env,origin:'https://example.test',render:async()=>({bytes:Buffer.alloc(1),durationMs:100}),storage:()=>({put:async()=>{}})});
  assert.equal((await ops.render_episode({id,revision:1})).status,'ready');
  for(const clause of ["SET status='running'",'SET active_revision']){
    const call=calls.find(c=>c.query.includes(clause));assert.ok(call);assert.ok(call.values.includes(false));assert.match(call.query,/active_revision IS NULL/);
  }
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
  }finally{
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});

test('render grant is exact, preview-only, and failed revisions cannot be retried',async()=>{
  const grant={VERCEL_ENV:'preview',HIBIKI_RENDER_EPISODE_ID:id,HIBIKI_RENDER_REVISION:'2'};
  const sql=async()=>[{id,revision:2,status:'failed',script,active_revision:1}];
  const noRender=async()=>{throw Error('must not synthesize');};
  const ops=libraryOps(sql,{origin:'https://example.test',env:grant,render:noRender});
  await assert.rejects(ops.render_episode({id,revision:1}),/Rendering disabled/);
  await assert.rejects(ops.render_episode({id:'other',revision:2}),/Rendering disabled/);
  assert.equal((await ops.render_episode({id,revision:2})).status,'failed');
  await assert.rejects(libraryOps(sql,{env:{...grant,VERCEL_ENV:'production'}}).render_episode({id,revision:2}),/Rendering disabled/);
});
