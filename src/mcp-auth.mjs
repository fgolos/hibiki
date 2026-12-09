import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
export const CLIENT = 'hibiki-chatgpt';
export const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const COPILOT_CLIENT = 'hibiki-copilot';
export const READ = 'library.read', WRITE = 'library.write';
export const hash = value => createHash('sha256').update(value).digest('base64url');
export const random = () => randomBytes(32).toString('base64url');
export const now = () => Math.floor(Date.now()/1000);
export const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)));
export function validOAuthClient(clientId,redirectUri){
  if(clientId===CLIENT)return redirectUri===REDIRECT;
  if(clientId!==COPILOT_CLIENT||typeof redirectUri!=='string'||redirectUri.length>256)return false;
  try{
    const url=new URL(redirectUri);
    return url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=1&&Number(url.port)<=65535&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash;
  }catch{return false;}
}
export const isOAuthClient=clientId=>clientId===CLIENT||clientId===COPILOT_CLIENT;
export const bindCodeChallenge=(challenge,clientId,redirectUri)=>hash(challenge+'\n'+clientId+'\n'+redirectUri);
export function normalizeScope(value) {
  if(typeof value !== 'string')return null;
  const scopes=new Set(value.split(' '));
  if(!scopes.has(READ)||[...scopes].some(s=>s!==READ&&s!==WRITE))return null;
  return scopes.has(WRITE)?READ+' '+WRITE:READ;
}
export function authConfig(env=process.env) {
  if(env.VERCEL_ENV!=='preview'||!env.HIBIKI_MCP_ORIGIN||!env.HIBIKI_MCP_KEY||env.HIBIKI_MCP_KEY.length<32)return null;
  let url;try{url=new URL(env.HIBIKI_MCP_ORIGIN);}catch{return null;}
  if(url.protocol!=='https:'||url.origin!==env.HIBIKI_MCP_ORIGIN)return null;
  const issuer=url.origin, resource=issuer+'/mcp', secret=env.HIBIKI_MCP_KEY;
  const signature=(kind,payload)=>createHmac('sha256',secret).update(kind+'.'+payload).digest('base64url');
  function sign(kind,claims){const payload=Buffer.from(JSON.stringify(claims)).toString('base64url');return payload+'.'+signature(kind,payload);}
  function verify(kind,token){
    if(typeof token!=='string'||token.length>8192)return null;
    const [payload,mac,extra]=token.split('.');
    if(!payload||!mac||extra!==undefined||!equal(mac,signature(kind,payload)))return null;
    try{const c=JSON.parse(Buffer.from(payload,'base64url').toString());return Number.isInteger(c.exp)&&c.exp>now()?c:null;}catch{return null;}
  }
  return {issuer,resource,sign,verify,keyOK:k=>typeof k==='string'&&k.length<=256&&equal(k,secret),
    access(req){const m=/^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.authorization??'');const c=m&&verify('access',m[1]);return c&&c.iss===issuer&&c.aud===resource&&c.sub==='owner'&&isOAuthClient(c.client_id)&&normalizeScope(c.scope)===c.scope?c:null;},
    challenge:scope=>'Bearer resource_metadata="'+issuer+'/.well-known/oauth-protected-resource/mcp", scope="'+scope+'"'
  };
}
export function noStore(res){res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');}
export function form(req){if(typeof req.body==='string')return Object.fromEntries(new URLSearchParams(req.body));return req.body??{};}
export function authorizationRequest(q,c){
  return validOAuthClient(q.client_id,q.redirect_uri)&&q.response_type==='code'&&q.resource===c.resource&&q.code_challenge_method==='S256'&&typeof q.code_challenge==='string'&&/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)&&typeof q.state==='string'&&q.state.length>0&&q.state.length<=2048&&normalizeScope(q.scope??READ);
}
export function tokenRequest(b,c){
  return b.grant_type==='authorization_code'&&validOAuthClient(b.client_id,b.redirect_uri)&&b.resource===c.resource&&typeof b.code==='string'&&/^[A-Za-z0-9_-]{43}$/.test(b.code)&&typeof b.code_verifier==='string'&&/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier);
}
