
// Usage: node cap.mjs <outdir> <url> <scriptfile>   scriptfile exports async (p)=>{...} with p.eval, p.wait, p.click(text), p.shot(name)
import fs from 'node:fs';
const [,, out, url, scriptFile] = process.argv;
fs.mkdirSync(out,{recursive:true});
const base='http://127.0.0.1:9396';
const t = await (await fetch(base+'/json/new?'+encodeURIComponent('about:blank'),{method:'PUT'})).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,m=>m.error?rej(new Error(JSON.stringify(m.error))):res(m.result));ws.send(JSON.stringify({id:i,method,params}))});
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',{width:+(process.env.VW||1400),height:+(process.env.VH||788),deviceScaleFactor:+(process.env.DSF||1.3714),mobile:false});
await send('Emulation.setFocusEmulationEnabled',{enabled:true});
await send('Page.navigate',{url}); await new Promise(r=>setTimeout(r,2500));
let n=0, frames=[], rec=true, t0=Date.now();
const loop=(async()=>{while(rec){const s=Date.now();try{const r=await send('Page.captureScreenshot',{format:'jpeg',quality:80});const f=String(n++).padStart(5,'0')+'.jpg';fs.writeFileSync(out+'/'+f,Buffer.from(r.data,'base64'));frames.push({f,t:(s-t0)/1000});}catch(e){}
 const d=Date.now()-s; if(d<100) await new Promise(r=>setTimeout(r,100-d));}})();
const ev=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});return r.result?.value};
const p={ev, wait:ms=>new Promise(r=>setTimeout(r,ms)), send, log:(...a)=>console.log(((Date.now()-t0)/1000).toFixed(1),...a),
 mark:(name)=>{p.marks=p.marks||{};p.marks[name]=(Date.now()-t0)/1000;p.log('MARK',name)},
 click: async(sel,text)=>ev(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>!${JSON.stringify(text||'')}||x.innerText.includes(${JSON.stringify(text||'')}));if(!e)return 'none';e.scrollIntoView({block:'center'});e.click();return 'ok'})()`)};
try{ const fn=(await import(scriptFile)).default; await fn(p);}catch(e){console.error('SCRIPT ERR',e)}
rec=false; await loop;
fs.writeFileSync(out+'/frames.json',JSON.stringify({frames,marks:p.marks||{}}));
await fetch(base+'/json/close/'+t.id); process.exit(0);
