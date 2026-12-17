Server · JS
// Quotex AI Signals Pro: zero-dependency Node 18+ server. The API key stays here, never in the browser.
const http=require('http'),fs=require('fs'),path=require('path');
try{fs.readFileSync(path.join(__dirname,'.env'),'utf8').split('\n').forEach(l=>{const m=l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);if(m&&!(m[1] in process.env))process.env[m[1]]=m[2]})}catch(e){}
const E=process.env,KEY=E.TWELVEDATA_API_KEY||'',BASE=E.PROVIDER_URL||'https://api.twelvedata.com',PORT=+E.PORT||3000,DB=E.DB_FILE||path.join(__dirname,'data.json'),AUTH=E.BASIC_AUTH||'';
const GRACE=+E.VERIFY_GRACE_MS||60000,EVERY=+E.VERIFY_EVERY_MS||30000;
const PAIRS=['EUR/USD','GBP/USD','USD/JPY','AUD/USD','USD/CAD','EUR/JPY','GBP/JPY','USD/CHF'];
let db={signals:[],n:0};try{db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch(e){}
const saveDb=()=>fs.writeFile(DB,JSON.stringify(db),()=>{});
const cache={},inflight={},st={lastOk:null,lastErr:null};
const clean=m=>String(m).split(KEY||'\u0000').join('***');
async function fetchCandles(pair){
  if(!KEY)throw new Error('API key not configured on the server');
  const r=await fetch(`${BASE}/time_series?symbol=${encodeURIComponent(pair)}&interval=1min&outputsize=2000&timezone=UTC&apikey=${KEY}`),j=await r.json();
  if(j.status!=='ok'||!Array.isArray(j.values))throw new Error(j.message||'Bad provider response');
  const a=j.values.map(v=>({time:Date.parse(String(v.datetime).replace(' ','T')+'Z')/1000,open:+v.open,high:+v.high,low:+v.low,close:+v.close}))
   .filter(x=>[x.time,x.open,x.high,x.low,x.close].every(Number.isFinite)&&x.high>=x.low).sort((a,b)=>a.time-b.time);
  if(a.length<60)throw new Error('Provider returned too little data');
  return{pair,source:'twelvedata',fetchedAt:new Date().toISOString(),at:Date.now(),candles:a};
}
async function get(pair){ // 55s cache: at most 1 provider call per pair per minute
  const c=cache[pair];if(c&&Date.now()-c.at<55000)return c;
  if(!inflight[pair])inflight[pair]=fetchCandles(pair).then(d=>{cache[pair]=d;st.lastOk=d.fetchedAt;st.lastErr=null;return d}).catch(e=>{st.lastErr=clean(e.message);throw new Error(st.lastErr)}).finally(()=>delete inflight[pair]);
  return inflight[pair];
}
async function record(b){
  if(!PAIRS.includes(b.pair)||!['CALL','PUT'].includes(b.type))throw new Error('Invalid signal');
  const m=+b.exp;if(![1,2,5,10,15].includes(m))throw new Error('Invalid expiry');
  const d=await get(b.pair),last=d.candles[d.candles.length-1];
  if(Date.now()/1000-last.time>600)throw new Error('Market data is stale (market closed?)');
  if(db.signals.some(g=>g.res==='pending'&&g.pair===b.pair&&g.type===b.type))throw new Error('Duplicate pending signal');
  const t=Date.now(),g={id:'L-'+(++db.n),pair:b.pair,type:b.type,entry:last.close,t,exp:Math.ceil((t+m*60000)/60000)*60000,conf:Math.max(0,Math.min(100,Math.round(+b.conf)||0)),tf:+b.tf||1,res:'pending',live:true};
  db.signals.push(g);db.signals=db.signals.slice(-5000);saveDb();return{id:g.id};
}
async function verify(){ // outcome = provider close of the 1-min candle ending at expiry; the browser is never trusted
  for(const g of db.signals.filter(g=>g.res==='pending'&&Date.now()>g.exp+GRACE)){
    try{const d=await get(g.pair),c=d.candles.find(x=>x.time*1000===g.exp-60000);
      if(c){g.close=c.close;g.res=c.close===g.entry?'tie':(c.close>g.entry)===(g.type==='CALL')?'win':'loss';g.verifiedAt=new Date().toISOString()}
      else if(Date.now()>g.exp+3600000)g.res='void'}catch(e){}
  }saveDb();
}
setInterval(verify,EVERY);
const send=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(o))};
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.ico':'image/x-icon'},hits={};
setInterval(()=>{for(const k in hits)delete hits[k]},60000);
const pub=path.join(__dirname,'public');
http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:");
  const ip=req.socket.remoteAddress;if((hits[ip]=(hits[ip]||0)+1)>180)return send(res,429,{error:'Too many requests'});
  if(AUTH&&req.headers.authorization!=='Basic '+Buffer.from(AUTH).toString('base64')){res.writeHead(401,{'WWW-Authenticate':'Basic realm="Quotex AI Signals Pro"'});return res.end()}
  const u=new URL(req.url,'http://x');
  try{
    if(u.pathname==='/api/status')return send(res,200,{configured:!!KEY,provider:'twelvedata',lastOk:st.lastOk,lastError:st.lastErr});
    if(u.pathname==='/api/candles'){const p=u.searchParams.get('pair');if(!PAIRS.includes(p))return send(res,400,{error:'Unknown pair'});
      try{const d=await get(p);return send(res,200,{pair:d.pair,source:d.source,fetchedAt:d.fetchedAt,candles:d.candles})}catch(e){return send(res,503,{error:e.message})}}
    if(u.pathname==='/api/signals'&&req.method==='GET')return send(res,200,{signals:db.signals.slice(-500).reverse()});
    if(u.pathname==='/api/signals'&&req.method==='POST'){let b='';for await(const c of req){b+=c;if(b.length>2000)return send(res,413,{error:'Too large'})}
      try{return send(res,200,await record(JSON.parse(b)))}catch(e){return send(res,400,{error:clean(e.message)})}}
    const idx=fs.existsSync(path.join(pub,'index.html'))?path.join(pub,'index.html'):path.join(__dirname,'index.html');
    const f=u.pathname==='/'?idx:path.normalize(path.join(pub,u.pathname));
    if(u.pathname!=='/'&&!f.startsWith(pub))return send(res,403,{error:'Forbidden'});
    fs.readFile(f,(e,d)=>{if(e){res.writeHead(404);return res.end('Not found')}res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'});res.end(d)});
  }catch(e){send(res,500,{error:'Server error'})}
}).listen(PORT,()=>console.log(`Quotex AI Signals Pro on :${PORT} · live data ${KEY?'ENABLED':'DISABLED (no API key, demo mode)'}`));
