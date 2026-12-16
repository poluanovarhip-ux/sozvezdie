import {validState} from './security.js';
import { businessAdmin } from './admin-business.js';
import { randomUUID } from 'node:crypto';
import { status } from './payments.js';
import { resetChat, validId } from './admin-users.js';
import { dashboard, month, parse } from './business.js';
const json=(x,s=200)=>Response.json(x,{status:s});
const keys=async(e,p)=>(await e.LIMITS.list({prefix:p})).keys.map(k=>k.name);
export async function adminWeb(e,actor,b){
 if(b.action==='security'){return json({disabled:!!await e.LIMITS.get('ai:disabled'),limits:parse(await e.LIMITS.get('security:limits'))||{},events:(await Promise.all((await keys(e,'security:')).filter(k=>k!=='security:limits').slice(-100).map(k=>e.LIMITS.get(k)))).map(parse)});}
 if(b.action==='security-save'){if(typeof b.disabled!=='boolean'||!Number.isSafeInteger(b.cap)||b.cap<1||b.cap>1000000000)return json({error:'invalid_limits'},400);if(b.disabled)await e.LIMITS.put('ai:disabled','1');else await e.LIMITS.delete('ai:disabled');await e.LIMITS.put('security:limits',JSON.stringify({cap:b.cap}));e.LIMITS.flush?.();return json({result:'Сохранено'});}
 if(b.action==='block-user'){if(!validId(String(b.id))||String(b.id)===actor||typeof b.blocked!=='boolean')return json({error:'invalid_user'},400);if(b.blocked)await e.LIMITS.put('blocked:'+b.id,'1');else await e.LIMITS.delete('blocked:'+b.id);e.LIMITS.flush?.();return json({result:'Сохранено'});}
 const extra=await businessAdmin(e,actor,b);if(extra)return extra;
 const id=String(b.id||'');
 if(b.action==='overview')return json(await dashboard(e));
 if(b.action==='users'){
  const ids=[...new Set((await Promise.all(['u:','first:','sub:'].map(p=>keys(e,p)))).flat().map(k=>k.split(':')[1]))].filter(validId).sort();
  const q=String(b.query||'').slice(0,32);const filtered=ids.filter(i=>i.includes(q));const offset=Math.max(0,Math.floor(Number(b.offset)||0));
  const rows=await Promise.all(filtered.slice(offset,offset+30).map(async id=>{const s=await status(e,id),u=parse(parse(await e.LIMITS.get('u:'+id))?.data);return {id,pro:s.pro,until:s.until,left:s.left,limit:s.limit,credits:s.credits,synced:!!u,intro:!!u?.introDone,messages:u?.chat?.length||0,reservedBYN:(Number(await e.LIMITS.get(`money:${month()}:${id}`))||0)/1e6};}));return json({rows,total:filtered.length});
 }
 if(b.action==='payments'){
  const rows=(await Promise.all((await keys(e,'pay:')).map(async k=>({id:k.slice(4),...parse(await e.LIMITS.get(k))})))).filter(x=>x.uid).sort((a,b)=>b.at-a.at);return json({rows:rows.slice(Math.max(0,Number(b.offset)||0),Math.max(0,Number(b.offset)||0)+30),total:rows.length});
 }
 if(b.action==='audit'){const rows=(await Promise.all((await keys(e,'web-audit:')).map(async k=>parse(await e.LIMITS.get(k))))).filter(Boolean).sort((a,b)=>b.at-a.at);return json({rows:rows.slice(0,100)});}
 if(b.action==='prepare'){
  if(!validId(id)||!['chat','intro','quota','gift','revoke','recover'].includes(b.operation))return json({error:'Некорректное действие'},400);
  if(!await e.LIMITS.get('u:'+id)&&!await e.LIMITS.get('first:'+id)&&!await e.LIMITS.get('sub:'+id))return json({error:'Пользователь не найден'},404);
  const n=Number(b.count);if(['quota','gift'].includes(b.operation)&&(!Number.isInteger(n)||n<1||n>(b.operation==='quota'?150:365)))return json({error:'Некорректное количество'},400);
  const token=randomUUID();await e.LIMITS.put('web-confirm:'+token,JSON.stringify({actor,id,op:b.operation,n}),{expirationTtl:300});return json({token});
 }
 if(b.action==='execute'){
  let a;await e.LIMITS.update('web-confirm:'+String(b.token||''),raw=>{const v=parse(raw);if(v?.actor!==actor)return undefined;a=v;return null});if(!a)return json({error:'Подтверждение истекло или уже использовано'},409);await e.LIMITS.flush?.();
  let result;
  if(a.op==='chat'||a.op==='intro'){if(!await resetChat(e,a.id,a.op==='intro'))return json({error:'Нет синхронизированных данных'},409);result='Диалог сброшен';}
  else if(a.op==='quota'){const k=`${a.id}:${month()}`;const n=e.LIMITS.transaction(tx=>{const used=Number(tx.get(k))||0,r=Math.min(used,a.n);tx.put(k,String(used-r));return r});result=`Восстановлено: ${n}`;}
  else if(a.op==='gift'){await e.LIMITS.update('sub:'+a.id,raw=>{const old=parse(raw);return JSON.stringify({...old,gift:true,until:Math.max(Date.now(),old?.until||0)+a.n*86400000})});result='PLUS продлён';}
  else if(a.op==='recover'){
   if(await e.LIMITS.get('erased:'+a.id))return json({error:'Аккаунт удалён'},409);
   const k='u:'+a.id, snapshots=(await keys(e,'recovery:'+a.id+':')).sort().reverse();
   const previous=parse(await e.LIMITS.get(snapshots[0]||'missing'));
   if(!previous||!validState(parse(previous.data)))return json({error:'Нет сохранённой копии'},404);
   e.LIMITS.transaction(tx=>{const current=parse(tx.get(k));if(current)tx.put('recovery:'+a.id+':'+current.rev,JSON.stringify(current),30*86400);tx.put(k,JSON.stringify({rev:Math.max(Date.now(),(current?.rev||0)+1),data:previous.data}));});result='Предыдущая версия прогресса восстановлена';
  }
  else if(a.op==='revoke'){const changed=e.LIMITS.transaction(tx=>{const old=parse(tx.get('sub:'+a.id));if(!old||old.until<=Date.now())return false;tx.put('sub:'+a.id,JSON.stringify({...old,until:0,revokedAt:Date.now()}));return true});result=changed?'PLUS отозван (без возврата Stars)':'Активного PLUS нет';}
  await e.LIMITS.put('web-audit:'+randomUUID(),JSON.stringify({actor,id:a.id,operation:a.op,result,at:Date.now()}),{expirationTtl:90*86400});await e.LIMITS.flush?.();return json({result});
 }
 return json({error:'Неизвестное действие'},400);
}
