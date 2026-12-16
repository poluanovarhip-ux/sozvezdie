// Optional paid smoke test: two synthetic requests, no real user data, no secrets in output.
import {buildMessages,decode} from './prompts.js';
if(!process.env.API_KEY){console.error('Set API_KEY in your shell first.');process.exit(1)}
const turns=[{role:'assistant',content:'{"message":"Какая у тебя цель?"}'}];
for(const input of ['Хочу научиться писать сайты.','Есть час в день, опыта мало.']){
 turns.push({role:'user',content:input});
 const {messages,force}=buildMessages('mentor',turns,{}, {pro:false,left:5});
 try{
 const res=await fetch(process.env.AI_URL||'https://api.aiai.by/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${process.env.API_KEY}`},body:JSON.stringify({model:process.env.AI_MODEL||'aion-2.0',max_tokens:1200,messages}),signal:AbortSignal.timeout(120000)});
 console.log('HTTP',res.status);if(!res.ok)process.exit(1);
 const d=await res.json(),c=d.choices?.[0],raw=c?.message?.content;
 const text=Array.isArray(raw)?raw.map(p=>typeof p?.text==='string'?p.text:'').join(''):typeof raw==='string'?raw:'';
 console.log('finish',c?.finish_reason,'chars',text.length);const result=decode(text,'mentor',force);turns.push({role:'assistant',content:JSON.stringify(result)});console.log('Decoded OK');
 }catch(e){console.error('Check failed:',e.name);process.exit(1)}
}
