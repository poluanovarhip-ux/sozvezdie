import { createHash, randomUUID } from 'node:crypto';
import { parse, day, month } from './business.js';
import { tg } from './telegram.js';
const json=(x,s=200)=>Response.json(x,{status:s});
const keys=async(e,p)=>(await e.LIMITS.list({prefix:p})).keys.map(x=>x.name);
const rows=async(e,p)=> (await Promise.all((await keys(e,p)).map(k=>e.LIMITS.get(k)))).map(parse).filter(Boolean);
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
export async function tariffs(e){return parse(await e.LIMITS.get('biz:tariffs'))||{};}
export async function recordAI(e,entry){try{await e.LIMITS.put('ai-event:'+randomUUID(),JSON.stringify({...entry,at:Date.now()}),{expirationTtl:90*86400});}catch{console.warn('AI telemetry unavailable');}}
export async function redeem(e,id,code){if(await e.LIMITS.get('blocked:'+id))return false;let attempts=0;await e.LIMITS.update('promo-attempt:'+id,v=>String(attempts=(Number(v)||0)+1),{expirationTtl:3600});if(attempts>10)return false;code=String(code||'').trim().toUpperCase();if(!/^[A-Z0-9_-]{3,32}$/.test(code))return false;return e.LIMITS.transaction(tx=>{const k='promo:'+code,p=parse(tx.get(k));if(!p||p.until<Date.now()||p.used>=p.max||tx.get('promo-used:'+code+':'+id))return false;p.used++;tx.put(k,JSON.stringify(p));tx.put('promo-used:'+code+':'+id,'1');const ck='credits:'+id;tx.put(ck,String((Number(tx.get(ck))||0)+p.credits));return true;});}
export async function businessAdmin(e,actor,b){
 const a=b.action;
 if(a==='analytics'){
 const first=await keys(e,'first:'), dates=await Promise.all(first.map(k=>e.LIMITS.get(k))), pays=await rows(e,'pay:'), active=await keys(e,'active:');
 const registered=new Set(first.map(k=>k.slice(6))), paid=new Set(pays.filter(p=>!p.refunded&&!p.count&&registered.has(String(p.uid))).map(p=>String(p.uid)));
 const series=Array.from({length:30},(_,i)=>{const d=new Date(Date.now()-(29-i)*86400000).toISOString().slice(0,10);return {date:d,users:dates.filter(x=>x===d).length,active:active.filter(k=>k.startsWith('active:'+d+':')).length,stars:pays.filter(p=>!p.refunded&&new Date(p.at).toISOString().slice(0,10)===d).reduce((s,p)=>s+p.amount,0)};});return json({series,registered:registered.size,paid:paid.size});}
 if(a==='ai-monitor'){const events=await rows(e,'ai-event:');return json({total:events.length,failed:events.filter(x=>!x.success).length,rows:events.sort((a,b)=>b.at-a.at).slice(0,100)});}
 if(a==='tariffs')return json(await tariffs(e));
 if(a==='promos')return json({rows:await rows(e,'promo:')});
 if(a==='expenses'){const r=await rows(e,'expense:');return json({count:r.length,total:r.reduce((s,x)=>s+x.amount,0),monthly:r.filter(x=>x.date.startsWith(month())).reduce((s,x)=>s+x.amount,0)});}
 if(a==='broadcasts')return json({rows:(await rows(e,'broadcast:')).sort((a,b)=>b.at-a.at).slice(0,30)});
 if(!['save-tariffs','create-promo','import-expenses','send-broadcast'].includes(a))return null;
 if(b.confirm!==true)return json({error:'Требуется подтверждение'},400);
 let result;
 if(a==='save-tariffs'){const {price,free,pro}=b;if(!integer(price,1,10000)||!integer(free,1,100)||!integer(pro,free,1000))return json({error:'Некорректный тариф'},400);await e.LIMITS.put('biz:tariffs',JSON.stringify({price,free,pro}));result='Тариф сохранён';}
 if(a==='create-promo'){const code=String(b.code||'').trim().toUpperCase();if(!/^[A-Z0-9_-]{3,32}$/.test(code)||!integer(b.credits,1,150)||!integer(b.max,1,1000)||!integer(b.days,1,90))return json({error:'Некорректный промокод'},400);const ok=e.LIMITS.transaction(tx=>{if(tx.get('promo:'+code))return false;tx.put('promo:'+code,JSON.stringify({code,credits:b.credits,max:b.max,used:0,until:Date.now()+b.days*86400000}));return true;});if(!ok)return json({error:'Код уже существует'},409);result='Промокод создан';}
 if(a==='import-expenses'){if(!Array.isArray(b.rows)||b.rows.length>500||!b.rows.every(x=>typeof x.date==='string'&&Number.isFinite(Date.parse(x.date))&&typeof x.amount==='number'&&x.amount>=0&&x.amount<10000&&typeof x.key==='string'&&x.key.length<=500))return json({error:'Некорректная выгрузка'},400);let n=0;e.LIMITS.transaction(tx=>{for(const x of b.rows){const k='expense:'+createHash('sha256').update(x.key).digest('hex');if(!tx.get(k)){tx.put(k,JSON.stringify({date:x.date,amount:x.amount}));n++;}}});result='Добавлено операций: '+n;}
 if(a==='send-broadcast'){const text=String(b.text||'').trim(),id=String(b.job||'');if(!text||text.length>3000||!/^[-a-f0-9]{36}$/.test(id))return json({error:'Некорректная рассылка'},400);const ids=(await keys(e,'first:')).map(k=>k.slice(6)).filter(x=>/^\d+$/.test(x));const offset=Number(b.offset||0);if(!integer(offset,0,ids.length))return json({error:'Некорректная страница'},400);const batch=ids.sort().slice(offset,offset+5);let sent=0,failed=0;for(const uid of batch){const k='broadcast-sent:'+id+':'+uid;const ok=e.LIMITS.transaction(tx=>{if(tx.get(k))return false;tx.put(k,'1');return true;});if(!ok)continue;try{const r=await tg(e,'sendMessage',{chat_id:uid,text},3000);if(r.ok)sent++;else failed++;}catch{failed++;}}await e.LIMITS.put('broadcast:'+id+':'+offset,JSON.stringify({at:Date.now(),sent,failed,offset}));result=`Отправлено: ${sent}; ошибок: ${failed}`;await e.LIMITS.flush?.();return json({result,next:offset+batch.length,total:ids.length});}
 await e.LIMITS.put('web-audit:'+randomUUID(),JSON.stringify({actor,operation:a,result,at:Date.now()}),{expirationTtl:90*86400});await e.LIMITS.flush?.();return json({result});
}
