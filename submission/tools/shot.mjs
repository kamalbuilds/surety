// node shot.mjs <url> <out.png> [waitMs] [evalJs]  one screenshot of a background tab in the deepsurge profile
import fs from 'node:fs';
const [,, url, out, wait='4000', js] = process.argv;
const base='http://127.0.0.1:9396';
const t = await (await fetch(base+'/json/new?'+encodeURIComponent('about:blank'),{method:'PUT'})).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,m=>m.error?rej(new Error(JSON.stringify(m.error))):res(m.result));ws.send(JSON.stringify({id:i,method,params}))});
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',{width:1400,height:788,deviceScaleFactor:1.3714,mobile:false});
await send('Emulation.setFocusEmulationEnabled',{enabled:true});
await send('Page.navigate',{url}); await new Promise(r=>setTimeout(r,+wait));
if(js){const r=await send('Runtime.evaluate',{expression:js,awaitPromise:true,returnByValue:true});console.log(JSON.stringify(r.result?.value));await new Promise(r=>setTimeout(r,800));}
const r=await send('Page.captureScreenshot',{format:'png'});
fs.writeFileSync(out,Buffer.from(r.data,'base64'));
await fetch(base+'/json/close/'+t.id); process.exit(0);
