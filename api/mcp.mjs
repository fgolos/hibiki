import { neon } from '@neondatabase/serverless';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { authConfig, READ, WRITE, noStore } from '../src/mcp-auth.mjs';
import { libraryOps } from '../src/mcp-library.mjs';
const id=z.string().uuid(), revision=z.number().int().min(1).max(1000000);
const title=z.string().trim().min(1).max(160), description=z.string().max(2000);
const categories=z.array(z.string().trim().min(1).max(80)).max(12);
const script=z.object({version:z.literal(1),title,description:description.optional(),categories,
  learnerProficiency:z.enum(['beginner','intermediate','advanced']).optional(),
  utterances:z.array(z.object({
  id:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),locale:z.enum(['ja-JP','ru-RU','en-US']),text:z.string().min(1).max(2000),reading:z.string().min(1).max(2000).optional(),readingAnnotations:z.array(z.object({start:z.number().int().min(0),end:z.number().int().min(1),surface:z.string().min(1).max(2000),kana:z.string().min(1).max(200)}).strict()).min(1).max(100).optional(),ttsAnnotations:z.array(z.object({start:z.number().int().min(0),end:z.number().int().min(1),surface:z.string().min(1).max(2000),ttsAlias:z.string().min(1).max(200).optional(),ipa:z.string().min(1).max(200).optional()}).strict()).min(1).max(100).optional(),translation:z.string().min(1).max(2000).optional(),voice:z.enum(['speaker-b']).optional(),rate:z.number().min(0.5).max(1.5).optional(),pauseAfterMs:z.number().int().min(0).max(30000).optional(),responseCueBeforePause:z.boolean().optional(),expectedAnswerId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),adaptiveDifficulty:z.enum(['easy','standard','hard']).optional()
}).strict()).min(1).max(200)}).strict();
const tools=[
  ['list_episodes','Find episodes by title/description or category; returns stable IDs, status and links.',{search:z.string().max(160).optional(),category:z.string().max(80).optional(),limit:z.number().int().min(1).max(100).optional()},false,false,true],
  ['get_episode','Read the latest script, current playable revision, rendering status and any revision-bound audio timeline.',{id},false,false,true],
  ['list_categories','List categories and episode counts.',{},false,false,true],
  ['create_episode','Save an original complete learning script. Optional readingAnnotations contain author-verified Japanese display furigana in ordered, non-overlapping UTF-16 spans; they do not change canonical text or speech and are separate from the spoken reading override and TTS-only ttsAnnotations. Optional ttsAnnotations use ordered, non-overlapping UTF-16 start/end offsets into text, exact surface and exactly one of ttsAlias or ipa; they are pronunciation overrides and cannot be combined with reading. Optional expectedAnswerId links a spoken recall cue to its answer. Pair adaptiveDifficulty with learnerProficiency for deterministic pauses from the already-rendered answer; explicit pauseAfterMs, including zero, takes precedence. Adaptive timing requires the speech-sdk render plan and adds no speech request. No TTS call here. Use a stable unique idempotency key for retries. Spoken translations must be separate Russian utterances; translation is display-only.',{script,idempotency_key:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)},true,false,true],
  ['update_metadata','Rename, describe or recategorize an episode without changing its audio; unspecified fields are preserved.',{id,title:title.optional(),description:description.optional(),categories:categories.optional()},true,false,true],
  ['revise_episode','Save a new immutable script revision; use latest revision from get_episode. Optional readingAnnotations contain author-verified Japanese display furigana in ordered, non-overlapping UTF-16 spans; they do not change canonical text or speech and are separate from the spoken reading override and TTS-only ttsAnnotations. Existing playable audio is preserved. Does not render or change catalog metadata.',{id,expected_revision:revision,script},true,false,true],
  ['prepare_render','Optionally inspect the queued revision render plan and limits. REST is the default; select speech-sdk for bookmarked multi-voice requests and adaptive timing. No audio is generated.',{id,revision,transport:z.enum(['rest','speech-sdk']).optional()},true,false,true],
  ['render_episode','Start rendering a queued revision directly when the user requests audio. REST is the default; select speech-sdk for adaptive timing. No automatic provider retry or transport fallback; never replace working audio on failure.',{id,revision,transport:z.enum(['rest','speech-sdk']).optional()},true,false,false],
  ['delete_episode','Permanently delete an episode, all revisions, audio, and render artifacts ONLY after the owner explicitly confirms its exact title.',{id,confirm_title:title},true,true,true]
];
const safeError=e=>/^(Episode not found|Episode cannot be deleted|Episode hidden,|Episode audio metadata is invalid|Episode render metadata is invalid|Episode deletion could not be started|Deletion disabled outside Preview|Audio was removed, but episode records remain|Revision conflict|Invalid episode deletion request|Invalid script:|Invalid idempotency key|Idempotency key conflict|Provide metadata|Rendering disabled|Unsupported render transport|Adaptive recall timing requires|Render exceeds|Render unavailable|Render start outcome unknown|Invalid HIBIKI_MAX_EPISODE_DURATION_MS configuration)/.test(e?.message??'')?e.message:'Operation failed. Read the episode before retrying.';
export function makeServer({claims,ops,challenge}){
  const server=new McpServer({name:'hibiki',version:'0.1.0'});
  for(const [name,description,inputSchema,write,destructive,idempotent] of tools){
    const scopes=write?[READ,WRITE]:[READ];
    server.registerTool(name,{description,inputSchema,annotations:{readOnlyHint:!write,destructiveHint:destructive,idempotentHint:idempotent,openWorldHint:false},_meta:{securitySchemes:[{type:'oauth2',scopes}]}},async args=>{
      if(write&&!claims.scope.split(' ').includes(WRITE))return {isError:true,content:[{type:'text',text:'Write permission required. No change was made.'}],_meta:{'mcp/www_authenticate':[challenge(scopes.join(' '))+', error="insufficient_scope"']}};
      try{return {content:[{type:'text',text:JSON.stringify(await ops[name](args))}]};}
      catch(e){return {isError:true,content:[{type:'text',text:safeError(e)}]};}
    });
  }
  return server;
}
// Bound untrusted input before SDK/Zod validation. This reduces exposure to
// GHSA-mrhx-c7xc-m3w5; it is not a substitute for a patched dependency.
export function boundedMcpBody(body){
  const maxBytes=128*1024;
  try{
    if(typeof body==='string'){
      if(Buffer.byteLength(body)>maxBytes)return null;
      body=JSON.parse(body);
    }
    if(!body||typeof body!=='object'||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>maxBytes)return null;
    const args=body.params?.arguments;
    for(const [value,max] of [[args?.categories,12],[args?.script?.categories,12],[args?.script?.utterances,200]])
      if(Array.isArray(value)&&value.length>max)return null;
    return body;
  }catch{return null;}
}
export function makeHandler({startLongRender}={}){
 return async function handler(req,res){
  noStore(res);
  const config=authConfig();if(!config)return res.status(503).json({error:'MCP not configured'});
  // Authenticate before opening the database or even listing tools.
  const claims=config.access(req);
  if(!claims){
    const scope=process.env.VERCEL_ENV==='preview'?READ+' '+WRITE:READ;
    res.setHeader('WWW-Authenticate',config.challenge(scope));
    return res.status(401).json({error:'Unauthorized'});
  }
  if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).end();}
  if(req.headers.origin&&req.headers.origin!==config.issuer)return res.status(403).end();
  const body=boundedMcpBody(req.body);
  if(!body)return res.status(400).json({error:'Invalid or oversized MCP request'});
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Database unavailable'});
  const server=makeServer({claims,ops:libraryOps(neon(process.env.DATABASE_URL),{origin:process.env.HIBIKI_WEB_ORIGIN??config.issuer,startLongRender}),challenge:config.challenge});
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  res.on('close',()=>{void transport.close();void server.close();});
  try{await server.connect(transport);await transport.handleRequest(req,res,body);}
  catch{if(!res.headersSent)res.status(500).json({jsonrpc:'2.0',id:null,error:{code:-32603,message:'Internal error'}});}
 };
}
export default makeHandler();
