import {randomBytes, createHash} from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const secret = bytes => randomBytes(bytes).toString('hex');
const denied = (tx,id) => tx.get('blocked:'+id) || tx.get('erased:'+id);

export function issueCode(env,id) {
  const code = id+'.'+secret(12);
  return env.LIMITS.transaction(tx=>{
    if(denied(tx,id)) return null;
    tx.put('android-code:'+id,digest(code),300);
    return code;
  });
}

export async function exchange(env,code) {
  if(typeof code!=='string'||!/^\d{1,16}\.[a-f0-9]{24}$/.test(code))return null;
  const id=code.split('.')[0];
  // Reject invalid codes without triggering a persistent transaction.
  if(await env.LIMITS.get('android-code:'+id)!==digest(code))return null;
  return env.LIMITS.transaction(tx=>{
    if(denied(tx,id)||tx.get('android-code:'+id)!==digest(code))return null;
    const session=id+'.'+secret(32);
    tx.put('android-code:'+id,'',1);
    tx.put('android-session:'+id,digest(session),30*86400);
    return {id,session};
  });
}

export async function deviceUser(env,session) {
  if(typeof session!=='string'||!/^\d{1,16}\.[a-f0-9]{64}$/.test(session))return null;
  const id=session.split('.')[0];
  return await env.LIMITS.get('android-session:'+id)===digest(session)?{id:Number(id)}:null;
}

export function disconnect(env,id,session) {
  env.LIMITS.transaction(tx=>{
    if(!session)tx.put('android-code:'+id,'',1);
    if(!session||tx.get('android-session:'+id)===digest(session))tx.put('android-session:'+id,'',1);
  });
}
