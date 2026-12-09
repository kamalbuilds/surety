import fs from 'node:fs';
const [,, vid, title, descr] = process.argv;
const base='http://127.0.0.1:9396';
const t = await (await fetch(base+'/json/new?'+encodeURIComponent('about:blank'),{method:'PUT'})).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pend=new Map(); ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id)}};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,m=>m.error?rej(new Error(JSON.stringify(m.error))):res(m.result));ws.send(JSON.stringify({id:i,method,params}))});
const ev=async(e)=>{const r=await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const shot=async n=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/ytf_'+n+'.png',Buffer.from(r.data,'base64'))};
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',{width:1400,height:788,deviceScaleFactor:1,mobile:false});
await send('Emulation.setFocusEmulationEnabled',{enabled:true});
await send('Page.navigate',{url:'https://studio.youtube.com/video/'+vid+'/edit'}); await sleep(7000);
console.log(await ev("(()=>{const b=[...document.querySelectorAll('ytcp-button,button')].find(x=>/Edit draft/.test(x.innerText));if(!b)return 'nobtn';b.click();return 'clicked'})()"));
for(let i=0;i<30;i++){await sleep(1000); if(await ev("!!document.querySelector('ytcp-uploads-dialog #title-textarea #textbox')"))break;}
await sleep(1500);
console.log(await ev(`(()=>{const b=document.querySelector('ytcp-uploads-dialog #title-textarea #textbox');b.focus();document.execCommand('selectAll');document.execCommand('insertText',false,${JSON.stringify(title)});const d=document.querySelector('ytcp-uploads-dialog #description-textarea #textbox');d.focus();document.execCommand('selectAll');document.execCommand('insertText',false,${JSON.stringify(descr)});return b.innerText})()`));
const rc=await ev("(()=>{const e=document.querySelector('ytcp-uploads-dialog [name=VIDEO_MADE_FOR_KIDS_NOT_MFK] #radioContainer');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
await sleep(500); const rc2=await ev("(()=>{const e=document.querySelector('ytcp-uploads-dialog [name=VIDEO_MADE_FOR_KIDS_NOT_MFK] #radioContainer');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x:rc2.x,y:rc2.y,button:'left',clickCount:1});
await sleep(1000); await shot('kids');
for(let i=0;i<3;i++){await ev("document.querySelector('ytcp-uploads-dialog #next-button')?.click()");await sleep(1500);}
await ev("document.querySelector('ytcp-uploads-dialog [name=UNLISTED]')?.click()"); await sleep(800);
let url=await ev("document.querySelector('ytcp-uploads-dialog .video-url-fadeable a')?.href||''");
for(let i=0;i<12;i++){
  await ev("document.querySelector('ytcp-uploads-dialog #done-button')?.click()"); await sleep(3000);
  const dlg=await ev("(()=>{const d=[...document.querySelectorAll('tp-yt-paper-dialog')].find(x=>/still checking/.test(x.innerText));return d?'checking':'none'})()");
  await shot('loop'+i); console.log('try',i,dlg);
  if(dlg==='none')break;
  if(i>=6){await ev("[...document.querySelectorAll('ytcp-button,button')].find(x=>/Publish anyway/.test(x.innerText))?.click()");await sleep(3000);break;}
  await ev("[...document.querySelectorAll('ytcp-button,button')].find(x=>x.innerText.trim()==='Got it')?.click()"); await sleep(25000);
}
await sleep(3000); await shot('end');
console.log('URL',url);
await fetch(base+'/json/close/'+t.id); process.exit(0);
