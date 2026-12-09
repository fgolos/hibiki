import express from 'express';
import { start } from 'workflow/api';
import { longRender } from '../workflows/long-render.mjs';
import { makeHandler } from '../api/mcp.mjs';
import oauth from '../api/oauth.mjs';

const app=express();
app.use(express.json({limit:'128kb'}));
app.use(express.urlencoded({extended:false,limit:'128kb'}));
app.use((error,_req,res,next)=>{
  if(error.type==='entity.too.large')return res.status(413).json({error:'Request too large'});
  if(error.type==='entity.parse.failed')return res.status(400).json({error:'Invalid request'});
  next(error);
});
const mcp=makeHandler({startLongRender:(id,revision,batches)=>start(longRender,[id,revision,batches])});
app.all('/mcp',mcp);
for(const [path,route] of [
  ['/authorize','authorize'],['/token','token'],
  ['/.well-known/oauth-authorization-server','metadata'],
  ['/.well-known/oauth-protected-resource/mcp','resource'],
  ['/.well-known/oauth-protected-resource','resource']
]){
  app.all(path,(req,res)=>{
    Object.defineProperty(req,'query',{value:{...req.query,route},configurable:true});
    return oauth(req,res);
  });
}
app.use((_req,res)=>res.status(404).end());
export default app;
