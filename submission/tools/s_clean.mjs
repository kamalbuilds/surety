export default async p=>{
 await p.wait(3500); p.mark('idle');
 await p.ev("window.scrollTo(0,0)");
 p.log(await p.click('button','Run a clean job')); p.mark('click');
 for(let i=0;i<120;i++){ await p.wait(1000); const t=await p.ev("document.querySelector('.run')?.innerText||''"); if(i%5==0)p.log(t.replace(/\n/g,' | ').slice(0,300)); if(/Run finished|Run failed/.test(t)){p.mark('finished');break;} }
 await p.wait(2500);
 p.log(await p.ev("document.querySelector('.run')?.innerText"));
 await p.ev("[...document.querySelectorAll('.ledger ul li button.row')].pop()?.click()"); // newest
 await p.wait(1500); p.mark('detail');
 p.log(await p.ev("document.querySelector('.desk')?.innerText.slice(0,500)"));
 await p.wait(4000);
 await p.ev("document.querySelector('.desk').scrollIntoView()"); 
 await p.wait(1000);
 await p.ev("window.scrollTo({top:520,behavior:'smooth'})"); p.mark('verif'); await p.wait(4500);
}