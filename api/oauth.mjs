import { neon } from '@neondatabase/serverless';
import { authConfig, CLIENT, COPILOT_CLIENT, REDIRECT, READ, WRITE, hash, random, equal, now, normalizeScope, validOAuthClient, bindCodeChallenge, authorizationRequest, tokenRequest, noStore, form } from '../src/mcp-auth.mjs';
const cookie='__Host-hibiki_oauth';
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function consentPolicy(res,clientId,redirectUri){
  const callback=clientId===COPILOT_CLIENT?' '+new URL(redirectUri).origin+'/':'';
  res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self' "+REDIRECT+callback+"; frame-ancestors 'none'; base-uri 'none'");
}
function page(res,flow,scope,status=200,clientId=CLIENT){
  res.setHeader('Content-Type','text/html; charset=utf-8');
  const client=clientId===COPILOT_CLIENT?'Copilot':'ChatGPT';
  return res.status(status).send('<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hibiki · 響き</title><body><h1>Hibiki · 響き</h1><p>Разрешить '+client+' '+(scope.includes(WRITE)?'читать и редактировать':'читать')+' личную библиотеку учебных аудиозаписей.</p>'+(status===403?'<p>Неверный ключ.</p>':'')+'<form method="post" action="/authorize"><input type="hidden" name="flow" value="'+escape(flow)+'"><label>Персональный ключ подключения <input type="password" name="password" required autocomplete="current-password"></label><button>Разрешить</button></form></body></html>');
}
export default async function(req,res){
  noStore(res);
  const c=authConfig();if(!c)return res.status(503).json({error:'MCP not configured'});
  const route=req.query?.route;
  if(route==='resource'&&req.method==='GET')return res.json({resource:c.resource,authorization_servers:[c.issuer],scopes_supported:[READ,WRITE],bearer_methods_supported:['header']});
  if(route==='metadata'&&req.method==='GET')return res.json({issuer:c.issuer,authorization_endpoint:c.issuer+'/authorize',token_endpoint:c.issuer+'/token',response_types_supported:['code'],grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:[READ,WRITE],authorization_response_iss_parameter_supported:true});
  try {
    if(route==='authorize'){
      res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self' "+REDIRECT+"; frame-ancestors 'none'; base-uri 'none'");
      // no-referrer on a form document makes Chromium send Origin: null on POST.
      // Send the origin on same-origin submissions; suppress it on the external callback.
      res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');
      if(req.method==='GET'){
        const q=req.query,scope=authorizationRequest(q,c);
        if(!scope)return res.status(400).send('Invalid OAuth request');
        consentPolicy(res,q.client_id,q.redirect_uri);
        const nonce=random();
        res.setHeader('Set-Cookie',cookie+'='+nonce+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600');
        return page(res,c.sign('flow',{exp:now()+600,nonce:hash(nonce),challenge:q.code_challenge,state:q.state,scope,client_id:q.client_id,redirect_uri:q.redirect_uri}),scope,200,q.client_id);
      }
      if(req.method!=='POST')return res.status(405).end();
      if(req.headers.origin!==c.issuer)return res.status(403).send('Invalid origin');
      const b=form(req), f=c.verify('flow',b.flow);
      const nonce=(req.headers.cookie??'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
      if(!f||!nonce||!equal(hash(nonce),f.nonce)||!normalizeScope(f.scope)||!validOAuthClient(f.client_id,f.redirect_uri))return res.status(400).send('Expired session');
      consentPolicy(res,f.client_id,f.redirect_uri);
      if(!c.keyOK(b.password))return page(res,b.flow,f.scope,403,f.client_id);
      const code=random(),sql=neon(process.env.DATABASE_URL);
      await sql.transaction([sql`DELETE FROM mcp_oauth_codes WHERE expires_at<=now()`,sql`INSERT INTO mcp_oauth_codes(code_hash,challenge,scope,expires_at) VALUES (${hash(code)},${bindCodeChallenge(f.challenge,f.client_id,f.redirect_uri)},${f.scope},now()+interval '2 minutes')`]);
      res.setHeader('Set-Cookie',cookie+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
      const u=new URL(f.redirect_uri);u.searchParams.set('code',code);u.searchParams.set('state',f.state);u.searchParams.set('iss',c.issuer);
      res.setHeader('Referrer-Policy','no-referrer');
      return res.redirect(303,u.toString());
    }
    if(route==='token'&&req.method==='POST'){
      const b=form(req);if(!tokenRequest(b,c))return res.status(400).json({error:'invalid_grant'});
      const sql=neon(process.env.DATABASE_URL);
      const rows=await sql`DELETE FROM mcp_oauth_codes WHERE code_hash=${hash(b.code)} AND challenge=${bindCodeChallenge(hash(b.code_verifier),b.client_id,b.redirect_uri)} AND expires_at>now() RETURNING scope`;
      const scope=normalizeScope(rows[0]?.scope);if(!scope)return res.status(400).json({error:'invalid_grant'});
      const ttl=7*86400;
      return res.json({access_token:c.sign('access',{iss:c.issuer,aud:c.resource,sub:'owner',client_id:b.client_id,scope,iat:now(),exp:now()+ttl,jti:random()}),token_type:'Bearer',expires_in:ttl,scope});
    }
    return res.status(405).end();
  }catch{return res.status(503).json({error:'OAuth unavailable'});}
}
