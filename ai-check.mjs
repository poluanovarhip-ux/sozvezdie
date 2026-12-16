// Optional paid smoke test: two synthetic requests, no real user data, no secrets in output.
import {aiPayload,readAI} from './ai.js';
import {buildMessages,decode} from './prompts.js';
if(!process.env.API_KEY){console.error('Set API_KEY in your shell first.');process.exit(1)}
const turns=[{role:'assistant',content:'{"message":"Какая у тебя цель?"}'}];
for(const input of (process.argv.includes('--two')?['Хочу научиться писать сайты.','Есть час в день, опыта мало.']:['Хочу научиться писать сайты.'])){
 turns.push({role:'user',content:input});
 const {messages,force}=buildMessages('mentor',turns,{}, {pro:false,left:5});
 try{
 const res=await fetch(process.env.AI_URL||'https://api.aiai.by/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${process.env.API_KEY}`},body:JSON.stringify(aiPayload({AI_MODEL:process.env.AI_MODEL||'aion-2.0'},messages,force,'mentor')),signal:AbortSignal.timeout(120000)});
 console.log('HTTP',res.status);if(!res.ok)process.exit(1);
 const {text,finish,usage}=readAI(await res.json());
 console.log('finish',finish,'chars',text.length,'usage',usage);const result=decode(text,'mentor',force);turns.push({role:'assistant',content:JSON.stringify(result)});console.log('Decoded OK');
 }catch(e){console.error('Check failed:',e.name);process.exit(1)}
}
