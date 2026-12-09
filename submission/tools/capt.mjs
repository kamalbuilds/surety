
import fs from 'node:fs';
const [,, jsonFile, outdir] = process.argv; const items=JSON.parse(fs.readFileSync(jsonFile)); fs.mkdirSync(outdir,{recursive:true});
const base='http://127.0.0.1:9396';
const t = await (await fetch(base+'/json/new?'+encodeURIComponent('about:blank'),{method:'PUT'})).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,m=>m.error?rej(new Error(JSON.stringify(m.error))):res(m.result));ws.send(JSON.stringify({id:i,method,params}))});
await send('Page.enable'); await send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
await send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}});
await send('Page.navigate',{url:'http://127.0.0.1:8899/blank.html'}); await new Promise(r=>setTimeout(r,800));
for(const it of items){
 const html = it.kind==='cap2' ? '<div style="position:absolute;left:0;top:910px;width:1920px;height:170px;display:flex;align-items:center;justify-content:center;text-align:center"><span style="max-width:1760px;font:600 38px/1.3 -apple-system,Helvetica,Arial;color:#fff">'+it.text+'</span></div>' : it.kind==='callout' ? '<div style="position:absolute;left:0;width:1920px;top:104px;text-align:center"><span style="display:inline-block;font:700 54px/1.15 -apple-system,Helvetica,Arial;color:#fff;background:'+(it.color||'#1c1a17')+';padding:16px 40px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.35)">'+it.text+'</span></div>' : it.kind==='tag'
  ? '<div style="position:absolute;left:18px;top:16px;font:600 26px -apple-system,Helvetica,Arial;color:#fff;background:rgba(20,20,20,.82);padding:9px 18px;border-radius:8px;letter-spacing:.02em">'+it.text+'</div>'
  : '<div style="position:absolute;left:0;width:1920px;bottom:46px;text-align:center"><span style="display:inline-block;max-width:1560px;font:600 40px/1.28 -apple-system,Helvetica,Arial;color:#fff;background:rgba(14,14,14,.80);padding:12px 28px;border-radius:12px">'+it.text+'</span></div>';
 await send('Runtime.evaluate',{expression:'document.body.innerHTML='+JSON.stringify(html)});
 await new Promise(r=>setTimeout(r,120));
 const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
 fs.writeFileSync(outdir+'/'+it.file,Buffer.from(r.data,'base64'));
}
await fetch(base+'/json/close/'+t.id); process.exit(0);
