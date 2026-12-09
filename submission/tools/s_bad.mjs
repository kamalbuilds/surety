export default async p=>{
 await p.wait(3000); p.mark('idle');
 // seller record before
 p.log('REPBEFORE', await p.ev("(document.querySelector('aside')||document.body).innerText.split('SELLER RECORD')[1]?.slice(0,200)"));
 await p.ev("(()=>{const f=window.fetch;window.fetch=(u,o={})=>{if(String(u).includes('/decide')){o={...o,headers:{...(o.headers||{}),Authorization:'Bearer "+process.env.TOK+"'}}}return f(u,o)}})()"); await p.ev("document.querySelector('.manual input').click()");
 p.log(await p.click('button','Run a bad delivery')); p.mark('click');
 let armed=false, finished=false, clicked=false;
 for(let i=0;i<200;i++){ await p.wait(1000);
  const t=await p.ev("document.querySelector('.run')?.innerText||''");
  if(i%5==0)p.log(t.replace(/\n/g,' | ').slice(0,300));
  const hasBtn=await p.ev("!![...document.querySelectorAll('button')].find(b=>b.innerText.includes('Refund to buyer'))");
  if(hasBtn&&!clicked){ clicked=true; p.mark('arbiter_panel'); await p.ev("document.querySelector('.desk').scrollIntoView()"); await p.wait(5000);
    p.log(await p.ev("document.querySelector('.desk').innerText.slice(0,1500)"));
    p.log(await p.click('button','Refund to buyer')); await p.wait(2500); p.mark('armed');
    p.log(await p.click('button','Confirm Refund')); p.mark('confirmed');
    for(let k=0;k<60;k++){ await p.wait(1000); if(/Refunded/.test(await p.ev("document.querySelector('.desk')?.innerText.slice(0,200)"))){p.mark('refunded');break;} }
    await p.wait(4000); finished=true; break; }
  }
 await p.wait(3000); p.mark('detail');
 p.log(await p.ev("document.querySelector('.desk').innerText.slice(0,1800)"));
 await p.wait(2500);
 await p.ev("window.scrollTo({top:0})");
 await p.ev("window.scrollTo({top:document.querySelector('.desk').offsetTop-40,behavior:'smooth'})"); await p.wait(3000); p.mark('verif');
 await p.ev("window.scrollTo({top:700,behavior:'smooth'})"); await p.wait(4500); p.mark('verif2');
 await p.ev("window.scrollTo({top:99999,behavior:'smooth'})"); await p.wait(3000); p.mark('bottom');
 p.log(await p.click('button','Re-run the dispute')); p.mark('rerun'); await p.wait(5000);
 p.log(await p.ev("document.body.innerText.split('RE-RUN THE DISPUTE')[1]?.slice(0,1200)")); await p.wait(3000); p.mark('rerun_done');
 await p.ev("[...document.querySelectorAll('.lbl')].find(e=>/Ledger/.test(e.innerText))?.scrollIntoView()");
 await p.ev("window.scrollTo({top:document.querySelector('aside').offsetTop+document.querySelector('aside').offsetHeight-700,behavior:'smooth'})"); await p.wait(4000); p.mark('rep');
 p.log('REPAFTER', await p.ev("(document.querySelector('aside')||document.body).innerText.split('SELLER RECORD')[1]?.slice(0,200)"));
}