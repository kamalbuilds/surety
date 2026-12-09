// node yt_upload.mjs <mp4> <title> : upload unlisted via a background tab in the deepsurge profile, prints the watch URL
import fs from 'node:fs';
const [,, file, title, descr=''] = process.argv;
const base='http://127.0.0.1:9396';
const t = await (await fetch(base+'/json/new?'+encodeURIComponent('about:blank'),{method:'PUT'})).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,m=>m.error?rej(new Error(JSON.stringify(m.error))):res(m.result));ws.send(JSON.stringify({id:i,method,params}))});
const ev=async(e)=>{const r=await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const shot=async n=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/yt_'+n+'.png',Buffer.from(r.data,'base64'))};
await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable');
await send('Emulation.setDeviceMetricsOverride',{width:1400,height:788,deviceScaleFactor:1,mobile:false});
await send('Emulation.setFocusEmulationEnabled',{enabled:true});
await send('Page.navigate',{url:'https://www.youtube.com/upload'}); 
for(let i=0;i<40;i++){await sleep(1000); if(await ev("!!document.querySelector('input[type=file]')"))break;}
const doc=await send('DOM.getDocument',{depth:-1,pierce:true});
const q=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'input[type=file]'});
await send('DOM.setFileInputFiles',{nodeId:q.nodeId,files:[file]}); console.log('file set');
for(let i=0;i<60;i++){await sleep(1000); if(await ev("!!document.querySelector('#title-textarea #textbox')"))break;}
await sleep(1500);
console.log(await ev(`(()=>{const b=document.querySelector('#title-textarea #textbox');b.focus();document.execCommand('selectAll');document.execCommand('insertText',false,${JSON.stringify(title)});return b.innerText})()`));
if(descr) await ev(`(()=>{const b=document.querySelector('#description-textarea #textbox');b.focus();document.execCommand('insertText',false,${JSON.stringify(descr)});return 1})()`);
await ev("document.querySelector('[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]')?.click()");
await sleep(800); await shot('details');
for(let i=0;i<3;i++){await ev("document.querySelector('#next-button')?.click()");await sleep(1500);}
await ev("document.querySelector('[name=UNLISTED]')?.click()"); await sleep(1000); await shot('vis');
// wait until upload finished (done button enabled)
for(let i=0;i<300;i++){const st=await ev("(()=>{const d=document.querySelector('#done-button');return d?(d.getAttribute('aria-disabled')||'false'):'none'})()");if(st==='false'){break;}await sleep(2000);}
const url=await ev("document.querySelector('.video-url-fadeable a')?.href||''");
await ev("document.querySelector('#done-button')?.click()"); await sleep(4000); await shot('done');
console.log('URL',url);
await fetch(base+'/json/close/'+t.id); process.exit(0);
