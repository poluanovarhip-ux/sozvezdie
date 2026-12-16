import { queueNotice } from './notifications.js';
import { tg } from './telegram.js';
export const parse = s => {try{return JSON.parse(s)}catch{return null}};
export const month = () => new Date().toISOString().slice(0,7);
export const day = () => new Date().toISOString().slice(0,10);
export const packages = [{count:50,price:150},{count:100,price:280},{count:300,price:750}];
export function reserveMoney(tx,env,id,pro,factor=1){
 const cost=Number(env.AI_RESERVE_MICRO_BYN)*factor, cap=Math.min(Number(env.AI_MONTH_MICRO_BYN),parse(tx.get("security:limits"))?.cap??Infinity), personal=Number(pro?env.AI_PRO_MICRO_BYN:env.AI_FREE_MICRO_BYN);
 if(![cost,cap,personal].every(v=>Number.isSafeInteger(v)&&v>0)) return 'budget';
 const keys=[`money:${month()}`,`money:${month()}:${id}`], limits=[cap,personal];
 if(keys.some((k,i)=>(Number(tx.get(k))||0)+cost>limits[i]))return 'budget';
 keys.forEach(k=>tx.put(k,String((Number(tx.get(k))||0)+cost)));return null;
}
export function activity(env,user){
 const d=day(), id=user.id;
 env.LIMITS.transaction(tx=>{
  if(!tx.get('first:'+id)){
   tx.put('first:'+id,d);
   if(!tx.get('u:'+id)) queueNotice(tx,env,user,'registration');
  }
  tx.put('active:'+d+':'+id,'1',90*86400);
 });
}
export async function dashboard(env){
 const list=async p=>(await env.LIMITS.list({prefix:p})).keys.map(x=>x.name);
 const first=await list('first:'), active=await list('active:'), now=Date.now(), d=day();
 const dates=n=>new Date(now-n*86400000).toISOString().slice(0,10);
 const ids=new Set(active.filter(k=>k.slice(7,17)>=dates(29)).map(k=>k.slice(18)));
 const pays=(await Promise.all((await list('pay:')).map(k=>env.LIMITS.get(k)))).map(parse).filter(Boolean);
 const subs=(await Promise.all((await list('sub:')).map(k=>env.LIMITS.get(k)))).map(parse).filter(x=>x?.until>now);
 const retention={};for(const n of [1,7,30]){let eligible=0,returned=0;for(const k of first){const f=await env.LIMITS.get(k);const target=new Date(Date.parse(f)+n*86400000).toISOString().slice(0,10);if(target>=d)continue;eligible++;if(await env.LIMITS.get(`active:${target}:${k.slice(6)}`))returned++;}retention[n]={eligible,returned};}
 const current=pays.filter(p=>new Date(p.at).toISOString().slice(0,7)===month());
 const stars=current.reduce((s,p)=>s+(p.refunded?0:p.amount),0), reserved=Number(await env.LIMITS.get(`money:${month()}`))||0;
 let balance=null;try{const r=await tg(env,'getMyStarBalance');if(r.ok)balance=r.result}catch{}
 return {month:month(),users:first.length,dau:active.filter(k=>k.startsWith(`active:${d}:`)).length,mau:ids.size,activeSubscriptions:subs.length,payingUsers:new Set(pays.filter(p=>!p.refunded).map(p=>p.uid)).size,stars,reservedBYN:reserved/1e6,retention,balance,estimatedProfitBYN:stars*Number(env.STAR_NET_BYN||0)-reserved/1e6-Number(env.HOST_MONTH_BYN||0)};
}
