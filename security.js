import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
const hash=x=>createHash('sha256').update(String(x)).digest('hex');
const json=(error,status)=>Response.json({error},{status});
const parse=x=>{try{return JSON.parse(x)}catch{return null}};
export async function audit(e,id,event){try{await e.LIMITS.put('security:'+randomBytes(12).toString('hex'),JSON.stringify({id,event,at:Date.now()}),{expirationTtl:7*86400})}catch{}}
export async function adminGate(e,id,b){
 if(!e.ADMIN_PIN || String(e.ADMIN_PIN).length<8)return json('admin_pin_not_configured',503);
 if(b.action==='login'){
 const k='pin-attempt:'+id;let n=0;await e.LIMITS.update(k,v=>String(n=(Number(v)||0)+1),{expirationTtl:900});if(n>5)return json('pin_locked',429);
 const age=Date.now()/1000-Number(new URLSearchParams(b.initData).get('auth_date'));if(age>900)return json('reopen_telegram',401);
 if(!timingSafeEqual(Buffer.from(hash(b.pin)),Buffer.from(hash(e.ADMIN_PIN)))){await audit(e,id,'bad_pin');return json('bad_pin',403)}
 await e.LIMITS.delete(k);const token=randomBytes(32).toString('hex');await e.LIMITS.put('session:'+hash(token),id,{expirationTtl:900});await e.LIMITS.put('bot-admin:'+id,'1',{expirationTtl:900});return Response.json({token});}
 if(typeof b.session!=='string'||b.session.length!==64||await e.LIMITS.get('session:'+hash(b.session))!==id)return json('admin_session_required',401);
 if(b.action==='logout'){await e.LIMITS.delete('session:'+hash(b.session));await e.LIMITS.delete('bot-admin:'+id);return Response.json({ok:true})}
 const mutations=['save-tariffs','create-promo','import-expenses','send-broadcast','security-save','block-user'];
 if(b.action==='prepare-change'){if(!mutations.includes(b.change?.action))return json('invalid_action',400);const token=randomBytes(24).toString('hex');await e.LIMITS.put('change:'+token,JSON.stringify({id,session:hash(b.session),digest:hash(JSON.stringify(b.change))}),{expirationTtl:120});return Response.json({token})}
 if(mutations.includes(b.action)){const {initData,session,confirmation,...change}=b;let ok=false;await e.LIMITS.update('change:'+String(confirmation||''),raw=>{const x=parse(raw);if(x?.id===id&&x.session===hash(session)&&x.digest===hash(JSON.stringify(change))){ok=true;return null}});if(!ok)return json('confirmation_required',409);e.LIMITS.flush?.()}
 return null;
}
const locks=new WeakMap();
export function acquire(e,id){let s=locks.get(e);if(!s)locks.set(e,s=new Set());if(s.has(id)||s.size>=4)return null;s.add(id);return ()=>s.delete(id)}
export function validState(x){if(!x||typeof x!=='object'||Array.isArray(x)||!x.done||typeof x.done!=='object'||Array.isArray(x.done))return false;let count=0;function walk(v,d){if(++count>100000||d>24)return false;if(v===null||typeof v==='boolean')return true;if(typeof v==='number')return Number.isFinite(v);if(typeof v==='string')return v.length<=30000;if(typeof v!=='object')return false;return Object.entries(v).every(([k,a])=>!['__proto__','constructor','prototype'].includes(k)&&k.length<=200&&walk(a,d+1))}return walk(x,0)&&['tasks','goals','chat','custom'].every(k=>x[k]===undefined||Array.isArray(x[k]))&&Object.values(x.done).every(Array.isArray)}
