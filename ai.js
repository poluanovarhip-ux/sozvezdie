// Single paid attempt; no speculative retries or unsupported provider parameters.
export function aiPayload(env,messages,force,mode,intro=false){
 const plan=(intro&&mode==='mentor')||force||mode==='daily'||(mode==='mentor'&&/план|этап|распиши|стратеги/i.test(messages.at(-1)?.content||''));
 return {model:env.AI_MODEL,max_tokens:plan?8192:4096,messages};
}
export function readAI(data){
 const c=data?.choices?.[0],raw=c?.message?.content;
 const text=(Array.isArray(raw)?raw.filter(p=>p?.type==='text'||p?.type==='output_text'||!p?.type).map(p=>typeof p?.text==='string'?p.text:'').join(''):typeof raw==='string'?raw:'').replace(/<think>[\s\S]*?<\/think>/gi,'').replace(/<think>[\s\S]*$/i,'').trim();
 const finish=['stop','length','content_filter','tool_calls'].includes(c?.finish_reason)?c.finish_reason:'unknown';
 const u=data?.usage||{},usage={};
 for(const [k,v] of Object.entries({input:u.prompt_tokens,output:u.completion_tokens,reasoning:u.completion_tokens_details?.reasoning_tokens}))if(Number.isFinite(v))usage[k]=v;
 return {text,finish,usage};
}
const cooldown=new WeakMap();
export const aiBlocked=env=>(cooldown.get(env)||0)>Date.now();
export const markAI=env=>cooldown.set(env,Date.now()+10000);
export const clearAI=env=>cooldown.delete(env);
