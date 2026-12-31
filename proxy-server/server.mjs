import http from "node:http";
import { Readable } from "node:stream";

const PREFIX = "/odproxy/";
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 8;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const ROOTS = Object.freeze(["boomlings.com","robtopgames.org","ngfiles.com","newgrounds.com","geometrydashfiles.b-cdn.net","geometrydashfiles.com","geode-sdk.org","songfilehub.com","gdmobilewrlist.com"]);
const REQUEST_HOP = new Set(["connection","keep-alive","proxy-authenticate","proxy-authorization","te","trailer","transfer-encoding","upgrade","host","content-length","accept-encoding","origin","referer","cookie","cookie2","expect"]);
const RESPONSE_HOP = new Set([...REQUEST_HOP,"content-encoding","set-cookie","set-cookie2"]);

export function isAllowedHost(value) {
  let host=String(value||"").toLowerCase();
  if(host.endsWith("."))host=host.slice(0,-1);
  if(!host||host.length>253)return false;
  const labels=host.split(".");
  if(labels.some(x=>!x||x.length>63||!/^[a-z0-9-]+$/.test(x)||x.startsWith("-")||x.endsWith("-")))return false;
  return ROOTS.some(root=>host===root||host.endsWith("."+root));
}
export function resolveUpstreamUrl(requestUrl) {
  const incoming=new URL(requestUrl);
  if(!incoming.pathname.startsWith(PREFIX))throw new TypeError("Outside proxy route");
  const rest=incoming.pathname.slice(PREFIX.length), slash=rest.indexOf("/");
  const host=(slash<0?rest:rest.slice(0,slash)).toLowerCase(), path=slash<0?"/":rest.slice(slash);
  if(!isAllowedHost(host))throw new TypeError("Upstream host is not allowed");
  const target=new URL("https://"+host+path+incoming.search);
  if(target.protocol!=="https:"||target.username||target.password||target.port||target.hostname!==host)throw new TypeError("Invalid upstream authority");
  return target;
}
function allowedOrigin(origin) {
  if(!origin||origin==="null")return true;
  try {
    const u=new URL(origin), pages=u.hostname==="gd-webport.pages.dev"||u.hostname.endsWith(".gd-webport.pages.dev");
    const local=(u.hostname==="localhost"||u.hostname==="127.0.0.1")&&(u.protocol==="http:"||u.protocol==="https:");
    return (u.protocol==="https:"&&pages)||local;
  } catch { return false; }
}
function errorResponse(message,status,request,allowCors=true) {
  const headers=new Headers({"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});
  const origin=request.headers.get("Origin");
  if(allowCors&&origin&&allowedOrigin(origin))headers.set("Access-Control-Allow-Origin","*");
  return new Response(message,{status,headers});
}
function corsHeaders(request) {
  const h=new Headers({"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":[...METHODS,"OPTIONS"].join(", "),"Access-Control-Max-Age":"86400","Access-Control-Expose-Headers":"Content-Type, Content-Length, Location","Cache-Control":"no-store"});
  const requested=request.headers.get("Access-Control-Request-Headers");
  if(requested){
    const names=requested.split(",").map(x=>x.trim().toLowerCase());
    if(names.some(x=>!/^[a-z0-9-]+$/.test(x)))throw new TypeError("Invalid CORS header");
    h.set("Access-Control-Allow-Headers",names.join(", "));
  } else h.set("Access-Control-Allow-Headers","content-type, authorization, x-requested-with");
  return h;
}
function requestHeaders(request) {
  const h=new Headers(request.headers);
  for(const name of [...h.keys()]){
    const lower=name.toLowerCase();
    if(REQUEST_HOP.has(lower)||lower.startsWith("cf-")||lower.startsWith("sec-")||lower.startsWith("x-forwarded-"))h.delete(name);
  }
  return h;
}
function responseHeaders(response,request) {
  const h=new Headers(response.headers);
  for(const name of [...h.keys()]){
    const lower=name.toLowerCase();
    if(RESPONSE_HOP.has(lower)||lower.startsWith("cf-"))h.delete(name);
  }
  const origin=request.headers.get("Origin");
  if(origin&&allowedOrigin(origin)){
    h.set("Access-Control-Allow-Origin","*");
    h.set("Access-Control-Expose-Headers","Content-Type, Content-Length, Location");
  }
  h.set("Cache-Control","no-store");
  return h;
}
async function readBody(request,limit=MAX_BODY_BYTES) {
  if(!request.body)return undefined;
  const reader=request.body.getReader(),chunks=[];let total=0;
  try {
    while(true){
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>limit){await reader.cancel();throw new RangeError("Request body too large");}
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks,total);
}
async function fetchRedirects(fetchImpl,initialUrl,method,headers,body,signal) {
  let target=initialUrl,currentMethod=method,currentBody=body,currentHeaders=new Headers(headers);
  for(let redirects=0;;redirects++){
    const response=await fetchImpl(target.href,{method:currentMethod,headers:currentHeaders,body:currentMethod==="GET"||currentMethod==="HEAD"?undefined:currentBody,redirect:"manual",signal});
    const location=response.headers.get("Location");
    if(!REDIRECTS.has(response.status)||!location)return response;
    if(redirects>=MAX_REDIRECTS){try{await response.body?.cancel();}catch{}return new Response("Too many upstream redirects.",{status:508});}
    const next=new URL(location,target);
    if(next.protocol!=="https:"||next.username||next.password||next.port||!isAllowedHost(next.hostname)){
      try{await response.body?.cancel();}catch{}return new Response("Upstream redirect target is not allowed.",{status:502});
    }
    if(next.origin!==target.origin){for(const name of [...currentHeaders.keys()])if(/^(authorization|proxy-authorization|cookie2?)$|(?:auth|token|secret|api[-_]?key|session|csrf|xsrf|credential|password)/i.test(name))currentHeaders.delete(name);}
    if(response.status===303||((response.status===301||response.status===302)&&currentMethod==="POST")){
      currentMethod="GET";currentBody=undefined;currentHeaders.delete("content-type");currentHeaders.delete("content-encoding");
    }
    try{await response.body?.cancel();}catch{}
    target=next;
  }
}
export function createProxyHandler({fetchImpl=globalThis.fetch,upstreamMode=process.env.UPSTREAM_MODE||"direct"}={}) {
  if(!["direct","opendash"].includes(upstreamMode))throw new TypeError("UPSTREAM_MODE must be direct or opendash");
  const selectedFetch=upstreamMode==="opendash"
    ? (url,init)=>{
        const target=new URL(url);
        const bridgeUrl="https://opendashweb.com/odproxy/"+target.hostname+target.pathname+target.search;
        const headers=new Headers(init.headers);
        headers.set("Origin","https://opendashweb.com");
        headers.set("Referer","https://opendashweb.com/");
        return fetchImpl(bridgeUrl,{...init,headers});
      }
    : fetchImpl;
  return async function handle(request) {
    const incoming=new URL(request.url);
    if(incoming.pathname==="/healthz"&&(request.method==="GET"||request.method==="HEAD"))return new Response(request.method==="HEAD"?null:"ok",{status:200,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"}});
    const origin=request.headers.get("Origin");
    if(!allowedOrigin(origin))return errorResponse("Origin is not allowed.",403,request,false);
    if(request.method==="OPTIONS"&&request.headers.has("Access-Control-Request-Method")){
      const method=request.headers.get("Access-Control-Request-Method").toUpperCase();
      if(!METHODS.has(method))return errorResponse("Requested method is not allowed.",405,request);
      try{return new Response(null,{status:204,headers:corsHeaders(request)});}catch{return errorResponse("Invalid CORS request.",400,request);}
    }
    if(!METHODS.has(request.method))return errorResponse("Method is not allowed.",405,request);
    let target;try{target=resolveUpstreamUrl(request.url);}catch{return errorResponse("Upstream host is not allowed.",403,request);}
    let body;
    try{body=request.method==="GET"||request.method==="HEAD"?undefined:await readBody(request);}
    catch(error){if(error instanceof RangeError)return errorResponse("Request body is too large.",413,request);throw error;}
    try{
      const upstream=await fetchRedirects(selectedFetch,target,request.method,requestHeaders(request),body,request.signal);
      return new Response([204,205,304].includes(upstream.status)?null:upstream.body,{status:upstream.status,statusText:upstream.statusText,headers:responseHeaders(upstream,request)});
    }catch(error){
      if(request.signal.aborted||error?.name==="AbortError")throw error;
      return errorResponse("Upstream request failed.",502,request);
    }
  };
}
async function readIncomingBody(request,limit=MAX_BODY_BYTES) {
  const chunks=[];let total=0;
  for await(const chunk of request){
    total+=chunk.length;
    if(total>limit){const error=new RangeError("Request body too large");error.statusCode=413;throw error;}
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,total);
}
function writeResponse(response,outgoing) {
  outgoing.writeHead(response.status,Object.fromEntries(response.headers));
  if(!response.body){outgoing.end();return;}
  const stream=Readable.fromWeb(response.body);
  stream.on("error",()=>outgoing.destroy());
  stream.pipe(outgoing);
}
export function createProxyServer(options={}) {
  const handler=createProxyHandler(options);
  const server=http.createServer(async(incoming,outgoing)=>{
    const abort=new AbortController();
    incoming.once("aborted",()=>abort.abort());
    outgoing.once("close",()=>{if(!outgoing.writableEnded)abort.abort();});
    try{
      const headers=new Headers(incoming.headers);
      for(const name of ["host","connection","transfer-encoding","expect"])headers.delete(name);
      const method=incoming.method||"GET";
      const body=method==="GET"||method==="HEAD"?undefined:await readIncomingBody(incoming);
      const request=new Request("http://"+(incoming.headers.host||"localhost")+(incoming.url||"/"),{method,headers,body,signal:abort.signal});
      writeResponse(await handler(request),outgoing);
    }catch(error){
      if(outgoing.destroyed)return;
      const status=error?.statusCode===413?413:400;
      outgoing.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});
      outgoing.end(status===413?"Request body is too large.":"Invalid proxy request.");
    }
  });
  server.headersTimeout=30_000;server.requestTimeout=120_000;server.keepAliveTimeout=5_000;
  return server;
}
if(process.argv[1]&&import.meta.url===new URL(process.argv[1],"file:").href){
  const server=createProxyServer(),port=Number(process.env.PORT)||10000;
  server.listen(port,"0.0.0.0",()=>process.stdout.write("Geometry Dash proxy listening on port "+port+"\n"));
  const shutdown=()=>server.close(()=>process.exit(0));
  process.once("SIGTERM",shutdown);process.once("SIGINT",shutdown);
}
