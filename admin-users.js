import { randomUUID } from 'node:crypto';
import { tg } from './telegram.js';
const parse=s=>{try{return JSON.parse(s)}catch{return null}};
export const validId=id=>/^\d{1,16}$/.test(id||'')&&Number.isSafeInteger(Number(id))&&Number(id)>0;
export async function resetChat(env,id,intro=false){
 let changed=false;
 await env.LIMITS.update(`u:${id}`,raw=>{
  const saved=parse(raw), state=parse(saved?.data);
  if(!state||!Array.isArray(state.tasks))return undefined;
  state.chat=[];state.plan=null;state.chatReset=randomUUID();
  if(intro){state.introDone=0;state.about='';state.introReset=state.chatReset;}
  changed=true;
  return JSON.stringify({...saved,rev:Math.max(Date.now(),saved.rev+1),data:JSON.stringify(state)});
 });
 await env.LIMITS.flush?.();return changed;
}
export async function userPanel(env,chat,id,status){
 const state=parse(parse(await env.LIMITS.get(`u:${id}`))?.data);
 if(!state)return tg(env,'sendMessage',{chat_id:chat,text:'Нет синхронизированных данных пользователя.'});
 const s=await status(env,id);
 const actions=[['chat','Сбросить диалог'],['intro','Перезапустить знакомство'],['quota','Вернуть до 5 запросов'],['gift','Подарить PLUS на 30 дней']];
 return tg(env,'sendMessage',{chat_id:chat,text:`Пользователь ${id}\n${s.pro?'PLUS':'FREE'} · Осталось запросов: ${s.left}\nЗнакомство: ${state.introDone?'пройдено':'не пройдено'}\nСообщений: ${state.chat?.length||0}`,reply_markup:{inline_keyboard:actions.map(([a,text])=>[{text,callback_data:`usr:${a}:${id}`}])}});
}
export async function confirmUserAction(env,chat,id,action){
 const token=randomUUID();
 await env.LIMITS.put(`admin-action:${token}`,JSON.stringify({chat:String(chat),id,action}),{expirationTtl:300});
 const labels={chat:'Очистить диалог',intro:'Перезапустить знакомство',quota:'Вернуть до 5 запросов',gift:'Подарить PLUS на 30 дней'};
 return tg(env,'sendMessage',{chat_id:chat,text:`${labels[action]} для ${id}?`,reply_markup:{inline_keyboard:[[{text:'Подтвердить',callback_data:`usr-ok:${token}`},{text:'Отмена',callback_data:`usr-no:${token}`}]]}});
}
export async function consumeAction(env,chat,token){
 let action=null;
 await env.LIMITS.update(`admin-action:${token}`,raw=>{const a=parse(raw);if(a?.chat!==String(chat))return undefined;action=a;return null});
 await env.LIMITS.flush?.();return action;
}
