import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import app from '../app.js';
import {clearAI} from '../ai.js';
import { createStore } from '../store.js';
import { handleUpdate } from '../payments.js';

const token = '123:test';
const sign = id => {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id }) };
  const check = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
};
const dir = () => mkdtempSync(join(tmpdir(), 's-'));
const mkEnv = (extra = {}) => ({ BOT_TOKEN: token, API_KEY: 'k', AI_URL: 'https://ai.test', AI_MODEL: 'm',
  AI_RESERVE_MICRO_BYN:100, AI_MONTH_MICRO_BYN:100000, AI_PRO_MICRO_BYN:10000, AI_FREE_MICRO_BYN:10000, FREE_LIMIT: '2', PRO_LIMIT: '4', PRICE_STARS: '150', ADMIN_ID: '1', ADMIN_PIN:'test-pin-123', LIMITS: createStore(dir(), 'secret-key-for-tests'), ...extra });
const post = (env, path, body) => app.fetch(new Request('https://x' + path, { method: 'POST', body: JSON.stringify(body) }), env);

let calls;
const mockFetch = () => {
  calls = [];
  globalThis.fetch = async (url, o) => {
    const u = String(url);
    if (u.startsWith('https://ai.test')) { const forced=JSON.parse(o.body).messages[0].content.includes('Сейчас обязательно'); return Response.json({choices:[{message:{content:JSON.stringify(forced?{message:'ok',plan:{goal:'Цель',stages:[{title:'Этап'}],tasks:[{title:'Действие',min:15}]}}:{message:'ok'})}}]}); }
    calls.push({ method: u.split('/').pop(), body: o?.body instanceof FormData ? 'form' : JSON.parse(o?.body || '{}') });
    if (u.endsWith('createInvoiceLink')) return Response.json({ ok: true, result: 'https://t.me/$inv' });
    return Response.json({ ok: true, result: true });
  };
};
const pay = (uid, charge, payload = `sub1:${uid}`, extra = {}) => ({ message: { chat: { id: uid, type: 'private' }, from: { id: uid },
  successful_payment: { currency: 'XTR', total_amount: 150, invoice_payload: payload, telegram_payment_charge_id: charge, ...extra } } });

test('ИИ: подпись, формат запроса, лимит бесплатного и подписчика', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  const ask = d => post(env, '/api/mentor', { initData: d, turns: [{ role: 'user', content: 'hi' }] });
  const ok = await ask(id);
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse((await ok.json()).text).message, 'ok');
  assert.equal((await ask(sign(7))).status, 200);
  assert.equal((await ask(id)).status, 402);                 // бесплатный лимит
  assert.equal((await ask(id + 'x')).status, 401);           // подделка
  await handleUpdate(env, pay(7, 'c1'), 'https://x');
  assert.equal((await ask(id)).status, 200);                 // подписка: лимит больше
  const st = await (await post(env, '/api/sub', { initData: id })).json();
  assert.equal(st.pro, true); assert.equal(st.limit, 4); assert.equal(st.left, 1);
});

test('платежи: проверка счёта, повтор, чужой payload', async () => {
  mockFetch();
  const env = mkEnv();
  await handleUpdate(env, { pre_checkout_query: { id: 'q1', total_amount: 150, from: { id: 7 }, currency: 'XTR', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, true);
  await handleUpdate(env, { pre_checkout_query: { id: 'q2', total_amount: 150, from: { id: 8 }, currency: 'XTR', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, false);
  await handleUpdate(env, { pre_checkout_query: { id: 'q3', total_amount: 150, from: { id: 7 }, currency: 'USD', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, false);

  await handleUpdate(env, pay(7, 'dup'), 'https://x');
  const first = JSON.parse(await env.LIMITS.get('sub:7')).until;
  await handleUpdate(env, pay(7, 'dup'), 'https://x');       // та же доставка ещё раз
  assert.equal(JSON.parse(await env.LIMITS.get('sub:7')).until, first);
  await handleUpdate(env, pay(9, 'bad', 'sub1:7'), 'https://x'); // чужой payload
  assert.equal(await env.LIMITS.get('sub:9'), null);
  await handleUpdate(env, pay(7, 'renew'), 'https://x');     // продление добавляет период
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > first + 29 * 86400_000);
});

test('счёт: ссылка, повторная покупка закрыта', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  const r = await post(env, '/api/sub', { initData: id, action: 'invoice' });
  const j = await r.json();
  assert.equal(j.link, 'https://t.me/$inv');
  const inv = calls.find(c => c.method === 'createInvoiceLink').body;
  assert.equal(inv.currency, 'XTR'); assert.equal(inv.subscription_period, 2592000);
  assert.equal(inv.prices[0].amount, 150); assert.match(inv.payload, /^ord:/);
  await handleUpdate(env, pay(7, 'c2'), 'https://x');
  assert.equal((await post(env, '/api/sub', { initData: id, action: 'invoice' })).status, 409);
});

test('команды владельца доступны только ему', async () => {
  mockFetch();
  const env = mkEnv();
  const cmd = (from, text) => ({ message: { chat: { id: from, type: 'private' }, from: { id: from }, text } });
  await handleUpdate(env, cmd(5, '/grant 5 30'), 'https://x');
  assert.equal(await env.LIMITS.get('sub:5'), null);
  await handleUpdate(env, cmd(1, '/grant 5 30'), 'https://x');
  assert.equal(await env.LIMITS.get('sub:5'),null);
  await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});
  await handleUpdate(env, cmd(1, '/grant 5 30'), 'https://x');
  assert.ok(JSON.parse(await env.LIMITS.get('sub:5')).until > Date.now());
  await handleUpdate(env, pay(7, 'r1'), 'https://x');
  await handleUpdate(env, cmd(6, '/refund r1'), 'https://x');
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > Date.now());
  await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});
  await handleUpdate(env, cmd(1, '/refund r1'), 'https://x');
  assert.ok(calls.some(c => c.method === 'refundStarPayment'));
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until <= Date.now());
});

test('данные: сохранение, выгрузка, удаление не трогает подписку', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  await handleUpdate(env, pay(7, 'c3'), 'https://x');
  const s1 = await (await post(env, '/api/state', { initData: id, rev: 0, data: '{"done":{}}' })).json();
  assert.ok(s1.rev > 0);
  assert.equal((await post(env, '/api/export', { initData: id })).status, 200);
  assert.notEqual((await post(env, '/api/erase', { initData: id })).status, 200); // без confirm нельзя
  assert.equal((await post(env, '/api/erase', { initData: id, confirm: true })).status, 200);
  assert.equal((await post(env, '/api/export', { initData: id })).status, 404);
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > Date.now());
});

test('хранилище: шифрование, неверный ключ, миграция', async () => {
  const d = dir(), s = createStore(d, 'secret-key-for-tests');
  await s.put('k', 'очень секретное значение'); await s.flush();
  const raw = readFileSync(join(d, 'data.json'));
  assert.ok(!raw.toString('latin1').includes('секрет') && !raw.includes(Buffer.from('очень секретное')));
  assert.equal(await createStore(d, 'secret-key-for-tests').get('k'), 'очень секретное значение');
  assert.throws(() => createStore(d, 'wrong-key-wrong-key'));
  assert.throws(() => createStore(d));
  const d2 = dir();
  writeFileSync(join(d2, 'data.json'), JSON.stringify({ k: { v: 'old' } }));
  const m = createStore(d2, 'secret-key-for-tests');
  assert.equal(await m.get('k'), 'old'); await m.put('z', '1'); await m.flush();
  assert.ok(!readFileSync(join(d2, 'data.json')).toString('latin1').includes('old'));
});

test('неверная сумма не выдаёт подписку', async () => {
  mockFetch(); const env = mkEnv();
  await handleUpdate(env, {pre_checkout_query:{id:'wrong',from:{id:7},currency:'XTR',invoice_payload:'sub1:7',total_amount:1}});
  assert.equal(calls.at(-1).body.ok,false);
  await assert.rejects(handleUpdate(env,pay(7,'wrong','sub1:7',{total_amount:1})));
  assert.equal(await env.LIMITS.get('sub:7'),null);
});
test('параллельные запросы не превышают квоту', async () => {
  mockFetch(); const env = mkEnv();
  const results = await Promise.all(Array.from({length:8},()=>post(env,'/api/mentor',{initData:sign(7),turns:[{role:'user',content:'hi'}]})));
  assert.equal(results.filter(r=>r.status===200).length,2);
});
test('money ceiling fails closed and persists',async()=>{mockFetch();const env=mkEnv({AI_MONTH_MICRO_BYN:700});const ask=()=>post(env,'/api/mentor',{initData:sign(88),turns:[{role:'user',content:'hi'}]});assert.equal((await ask()).status,200);const denied=await ask();assert.equal(denied.status,503);assert.equal((await denied.json()).error,'unavailable');assert.equal(await env.LIMITS.get('money:'+new Date().toISOString().slice(0,7)),'700');});
test('admin endpoint protected',async()=>{mockFetch();const env=mkEnv();assert.equal((await post(env,'/api/admin',{initData:sign(7)})).status,403);assert.equal((await post(env,'/api/admin',{initData:sign(1)})).status,403);});
test('package invoice credits only once',async()=>{mockFetch();const env=mkEnv();await post(env,'/api/sub',{initData:sign(7),action:'invoice',count:50});const inv=calls.find(c=>c.method==='createInvoiceLink').body;assert.equal(inv.subscription_period,undefined);await handleUpdate(env,pay(7,'pack',inv.payload));await handleUpdate(env,pay(7,'pack',inv.payload));assert.equal(await env.LIMITS.get('credits:7'),'50');});
test('encrypted backup restores',async()=>{const s=createStore(dir(),'secret-key-for-tests');await s.put('k','value');const path=s.backup();const target=dir();writeFileSync(join(target,'data.json'),readFileSync(path));assert.equal(await createStore(target,'secret-key-for-tests').get('k'),'value');});

test('support copies exact charge; admin refund buttons require confirmation and authorization',async()=>{
 mockFetch();const env=mkEnv();const charge='x'.repeat(120);await handleUpdate(env,pay(7,charge));
 const cmd=(id,text)=>({message:{chat:{id,type:'private'},from:{id},text}});
 await handleUpdate(env,cmd(7,'/paysupport'));assert.ok(calls.at(-1).body.text.endsWith(charge));assert.equal(calls.at(-1).body.reply_markup.inline_keyboard[0][0].copy_text.text,charge);
 await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});await handleUpdate(env,cmd(1,'/payments'));const data=calls.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data;assert.ok(Buffer.byteLength(data)<=64);
 const cb=(id,data)=>({callback_query:{id:'q',from:{id},message:{chat:{id,type:'private'},message_id:1},data}});
 await handleUpdate(env,cb(7,data));assert.equal(calls.at(-1).body.text,'Нет доступа');
 await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});await handleUpdate(env,cb(1,data));assert.equal(calls.filter(c=>c.method==='refundStarPayment').length,0);
 const confirm=calls.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
 await handleUpdate(env,cb(1,confirm));await handleUpdate(env,cb(1,confirm));assert.equal(calls.filter(c=>c.method==='refundStarPayment').length,1);
});
test('refund accepts trailing punctuation',async()=>{mockFetch();const env=mkEnv();await handleUpdate(env,pay(7,'abc'));await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});await handleUpdate(env,{message:{chat:{id:1,type:'private'},from:{id:1},text:'/refund abc.'}});assert.equal(JSON.parse(await env.LIMITS.get('pay:abc')).refunded,true);});

test('V5 failed provider and malformed JSON restore user quota but retain money',async()=>{
 const env=mkEnv();const ask=()=>post(env,'/api/mentor',{initData:sign(71),turns:[{role:'user',content:'hi'}]});
 globalThis.fetch=async()=>new Response('',{status:503});assert.equal((await ask()).status,502);
 clearAI(env);globalThis.fetch=async()=>Response.json({choices:[{message:{content:'bad'}}]});const r=await ask();assert.equal(r.status,502);assert.equal((await r.json()).quota.left,2);
 assert.equal(await env.LIMITS.get('money:'+new Date().toISOString().slice(0,7)),'1400');clearAI(env);mockFetch();assert.equal((await ask()).status,200);
});
test('V5 failed paid credit restored',async()=>{const env=mkEnv();const key='72:'+new Date().toISOString().slice(0,7);await env.LIMITS.put(key,'2');await env.LIMITS.put('credits:72','1');globalThis.fetch=async()=>{throw new Error('network')};const r=await post(env,'/api/mentor',{initData:sign(72),turns:[{role:'user',content:'hi'}]});assert.equal(r.status,502);assert.equal(await env.LIMITS.get('credits:72'),'1');});

test('V7 five sequential turns with V3-compatible alternating roles',async()=>{
 const env=mkEnv({FREE_LIMIT:'5'}),turns=[{role:'assistant',content:'{"message":"Привет"}'}];
 let count=0;
 globalThis.fetch=async(url,o)=>{const m=JSON.parse(o.body).messages;assert.equal(m[0].role,'user');assert.equal(m.at(-1).role,'user');assert.ok(m.every((x,i)=>i===0||x.role!==m[i-1].role));if(count>0)assert.ok(m.some(x=>x.role==='assistant'&&x.content.includes('Уточни')));count++;const content=count<4?'Уточни, пожалуйста, цель и время.':JSON.stringify({message:'План готов',plan:{goal:'Развить проект',stages:[{title:'Проверить спрос'}],tasks:[{title:'Опросить клиента',min:'15 мин'}]}});return Response.json({choices:[{message:{content}}]});};
 for(let i=0;i<5;i++){turns.push({role:'user',content:'Ответ '+i});const r=await post(env,'/api/mentor',{initData:sign(99),turns});assert.equal(r.status,200);const a=await r.json();assert.equal(a.quota.left,4-i);const result=JSON.parse(a.text);if(i>=3)assert.ok(result.plan);turns.push({role:'assistant',content:a.text});}
});
test('V7 empty provider response restores quota; content parts accepted',async()=>{
 const env=mkEnv({FREE_LIMIT:'5'});const ask=()=>post(env,'/api/mentor',{initData:sign(1234),turns:[{role:'assistant',content:'Привет'},{role:'user',content:'Хочу план'}]});
 globalThis.fetch=async()=>Response.json({choices:[{finish_reason:'length',message:{content:''}}]});let r=await ask();assert.equal(r.status,502);let a=await r.json();assert.equal(a.error,'unavailable');assert.equal(a.quota.left,5);
 // Следующий запрос сразу доступен без ручного снятия блокировки.
 globalThis.fetch=async()=>Response.json({choices:[{finish_reason:'stop',message:{content:[{type:'text',text:'Расскажи, сколько времени есть.'}]}}]});r=await ask();assert.equal(r.status,200);assert.equal((await r.json()).quota.left,4);
});

test('V8.1 admin reset: confirmation, permissions, stale device, preserved data', async()=>{
 mockFetch();const env=mkEnv();const initData=sign(77);
 const original={tasks:[{id:1,title:'Task'}],done:{},goals:[{goal:'Goal'}],fin:{ops:[{id:2}]},chat:[{role:'user',content:'hi'}],plan:{goal:'draft'},introDone:1,about:'profile'};
 const saved=await (await post(env,'/api/state',{initData,data:JSON.stringify(original),rev:0})).json();
 const command=(id,text)=>handleUpdate(env,{message:{from:{id},chat:{id,type:'private'},text}});
 await command(77,'/resetchat 77');assert.equal(JSON.parse(JSON.parse(await env.LIMITS.get('u:77')).data).chat.length,1);
 await env.LIMITS.put('bot-admin:1','1',{expirationTtl:900});await command(1,'/resetchat 77');const button=calls.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
 const click=(id,data)=>handleUpdate(env,{callback_query:{id:'q',from:{id},message:{chat:{id,type:'private'},message_id:1},data}});
 await click(77,button);assert.equal(JSON.parse(JSON.parse(await env.LIMITS.get('u:77')).data).chat.length,1);
 await click(1,button);const after=JSON.parse(await env.LIMITS.get('u:77'));const state=JSON.parse(after.data);
 assert.deepEqual(state.chat,[]);assert.equal(state.plan,null);assert.equal(state.about,'profile');assert.deepEqual(state.tasks,original.tasks);assert.deepEqual(state.fin,original.fin);
 assert.equal((await post(env,'/api/state',{initData,data:JSON.stringify(original),rev:saved.rev})).status,409);
 await click(1,button);assert.equal(JSON.parse(await env.LIMITS.get('u:77')).rev,after.rev);
 await command(1,'/resetintro 77');await click(1,calls.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data);
 const intro=JSON.parse(JSON.parse(await env.LIMITS.get('u:77')).data);assert.equal(intro.introDone,0);assert.equal(intro.about,'');assert.deepEqual(intro.goals,original.goals);
});

test('web admin: authorization, user listing, one-time quota restoration',async()=>{
 const env=mkEnv();let session;const call=(id,action,extra={})=>post(env,'/api/admin-web',{initData:sign(id),action,session,...extra});session=(await (await call(1,'login',{pin:'test-pin-123'})).json()).token;
 await env.LIMITS.put('first:7','2026-12-01');const k='7:'+new Date().toISOString().slice(0,7);await env.LIMITS.put(k,'2');
 assert.equal((await call(7,'users')).status,403);
 assert.equal((await (await call(1,'users')).json()).rows[0].id,'7');
 const p=await (await call(1,'prepare',{id:'7',operation:'quota',count:1})).json();assert.ok(p.token);
 assert.equal((await call(1,'execute',{token:p.token})).status,200);assert.equal(await env.LIMITS.get(k),'1');
 assert.equal((await call(1,'execute',{token:p.token})).status,409);
 assert.equal((await (await call(1,'audit')).json()).rows.length,1);
});

test('V10 PIN, session, bound confirmation, replay, kill switch',async()=>{
 const env=mkEnv();const call=(action,extra={})=>post(env,'/api/admin-web',{initData:sign(1),action,...extra});
 assert.equal((await call('security')).status,401);assert.equal((await call('login',{pin:'wrong'})).status,403);
 const session=(await (await call('login',{pin:'test-pin-123'})).json()).token;
 const change={action:'security-save',cap:10000,disabled:true,confirm:true};
 const confirmation=(await (await call('prepare-change',{session,change})).json()).token;
 assert.equal((await call('security-save',{session,confirmation,cap:10001,disabled:true,confirm:true})).status,409);
 assert.equal((await call('security-save',{session,confirmation,cap:10000,disabled:true,confirm:true})).status,200);
 assert.equal((await call('security-save',{session,confirmation,cap:10000,disabled:true,confirm:true})).status,409);
 assert.equal((await post(env,'/api/mentor',{initData:sign(8),turns:[{role:'user',content:'hi'}]})).status,503);
});
test('V10 state validation and deletion tombstone',async()=>{const env=mkEnv();const initData=sign(8);assert.equal((await post(env,'/api/state',{initData,rev:0,data:'{"done":{},"tasks":{}}'})).status,400);assert.equal((await post(env,'/api/erase',{initData,confirm:true})).status,200);assert.equal((await post(env,'/api/state',{initData,rev:0,data:'{"done":{}}'})).status,410);});

test('bot admin unlock requires web PIN and logout revokes access',async()=>{mockFetch();const env=mkEnv();const call=(action,extra)=>post(env,'/api/admin-web',{initData:sign(1),action,...extra});const cmd=()=>handleUpdate(env,{message:{chat:{id:1,type:'private'},from:{id:1},text:'/grant 9 30'}});await cmd();assert.equal(await env.LIMITS.get('sub:9'),null);const login=await call('login',{pin:'test-pin-123'});const {token}=await login.json();await cmd();assert.ok(await env.LIMITS.get('sub:9'));await call('logout',{session:token});assert.equal(await env.LIMITS.get('bot-admin:1'),null);});

test('web admin revoke PLUS preserves payment and credits, requires authorization and one-time confirmation',async()=>{
 const env=mkEnv();const call=(id,action,extra={})=>post(env,'/api/admin-web',{initData:sign(id),action,...extra});
 const session=(await (await call(1,'login',{pin:'test-pin-123'})).json()).token;
 await env.LIMITS.put('sub:7',JSON.stringify({until:Date.now()+86400000,charge:'abc',recurring:true}));await env.LIMITS.put('pay:abc',JSON.stringify({uid:'7',amount:300}));await env.LIMITS.put('credits:7','12');
 assert.equal((await call(7,'prepare',{session,id:'7',operation:'revoke'})).status,403);
 const p=await (await call(1,'prepare',{session,id:'7',operation:'revoke'})).json();assert.ok(p.token);
 assert.equal((await call(1,'execute',{session,token:p.token})).status,200);
 const sub=JSON.parse(await env.LIMITS.get('sub:7'));assert.equal(sub.until,0);assert.equal(sub.charge,'abc');assert.equal(await env.LIMITS.get('credits:7'),'12');assert.equal(JSON.parse(await env.LIMITS.get('pay:abc')).amount,300);
 assert.equal((await call(1,'execute',{session,token:p.token})).status,409);
 assert.equal((await (await call(1,'users',{session})).json()).rows[0].pro,false);
});
test('V10.5 protects progress and snapshots prior state',async()=>{const env=mkEnv();const initData=sign(77);const write=(rev,data)=>post(env,'/api/state',{initData,rev,data:JSON.stringify(data)});const a={done:{},tasks:[{id:1,title:'old'}]};const first=await (await write(0,a)).json();assert.equal((await write(first.rev,{done:{},tasks:[]})).status,409);const second=await write(first.rev,{done:{},tasks:[{id:2,title:'new'}]});assert.equal(second.status,200);assert.equal(JSON.parse(JSON.parse(await env.LIMITS.get('recovery:77:'+first.rev)).data).tasks[0].title,'old');assert.equal((await (await post(env,'/api/state',{initData,rev:0})).json()).owner,false);});

import { deliverNotice } from '../notifications.js';
const startBotUser = (env,id,text='/start instagram') => handleUpdate(env, {
  message:{chat:{id,type:'private'},from:{id,username:'person_'+id},text}
},'https://x');

test('Первый /start и вход дают два уведомления даже при параллельных запросах',async()=>{
  mockFetch();
  const env=mkEnv({ADMIN_ID:'1, 2',LEAD_ADMIN_ID:'2'});
  await Promise.all([startBotUser(env,801), startBotUser(env,801)]);
  await Promise.all(['/api/state','/api/sub'].map(path=>post(env,path,{initData:sign(801)})));
  await startBotUser(env,801);
  await Promise.all([deliverNotice(env),deliverNotice(env)]);
  await deliverNotice(env);
  await deliverNotice(env);
  const notices=calls.filter(x=>x.body.chat_id==='2');
  assert.equal(notices.length,2);
  assert.match(notices[0].body.text,/Новый лид.*@person_801.*instagram/s);
  assert.match(notices[1].body.text,/регистрация.*801/s);
  assert.equal(calls.filter(x=>x.body.chat_id===801).length,3);
  assert.ok(await env.LIMITS.get('first:801'));
});

test('Прямой вход, старые пользователи, админ, блокировка и удаление',async()=>{
  mockFetch();
  const env=mkEnv();
  await post(env,'/api/sub',{initData:sign(802)});
  await startBotUser(env,802);
  await startBotUser(env,1);
  await post(env,'/api/sub',{initData:sign(1)});
  await env.LIMITS.put('first:803','2025-01-01');
  await startBotUser(env,803);
  await post(env,'/api/state',{initData:sign(803)});
  await env.LIMITS.put('blocked:804','1');
  await startBotUser(env,804);
  await startBotUser(env,805);
  await post(env,'/api/erase',{initData:sign(805),confirm:true});
  await deliverNotice(env);
  await deliverNotice(env);
  const notices=calls.filter(x=>x.body.chat_id==='1');
  assert.equal(notices.length,1);
  assert.match(notices[0].body.text,/регистрация.*802/s);
  assert.equal((await env.LIMITS.list({prefix:'owner-event:'})).keys.length,0);
});

test('После перезапуска очередь сохраняется, при сбое повтор откладывается',async()=>{
  mockFetch();
  const path=dir(), env=mkEnv({LIMITS:createStore(path)});
  await startBotUser(env,806);
  env.LIMITS=createStore(path);
  const key='owner-event:806:lead';
  const send=globalThis.fetch;
  try {
    globalThis.fetch=async()=>{throw new Error('offline')};
    await deliverNotice(env);
  } finally {globalThis.fetch=send}
  const job=JSON.parse(await env.LIMITS.get(key));
  assert.ok(job.next>Date.now());
  await deliverNotice(env);
  assert.equal(calls.length,1);
  await env.LIMITS.put(key,JSON.stringify({...job,next:0}));
  await deliverNotice(env);
  assert.equal(calls.length,2);
  assert.equal(await env.LIMITS.get(key),null);
  env.LIMITS=createStore(path);
  await startBotUser(env,806);
  assert.equal(await env.LIMITS.get(key),null);
});

test('Знакомство: смена темы, увеличенный ответ и план после сбоя другого пользователя', async t=>{
 const env=mkEnv({FREE_LIMIT:'5'});
 const turns=[{role:'user',content:'Своё дело'},{role:'assistant',content:'{"message":"Какая главная цель?"}'},{role:'user',content:'Выполнять вовремя задачи по дому'}];
 const ask=id=>post(env,'/api/mentor',{initData:sign(id),turns,context:{intro:true}});
 const plan={goal:'Домашние дела',tasks:[{title:'Выбрать дело',min:'5 мин'}],stages:['Первые шаги']};
 const requests=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  requests.push(JSON.parse(options.body));
  if(requests.length===1)return Response.json({choices:[{finish_reason:'length',message:{content:'{"message":'}}]});
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan)}}]});
 });
 assert.equal((await ask(12301)).status,502);
 const response=await ask(12302);
 assert.equal(response.status,200);
 assert.equal(JSON.parse((await response.json()).text).plan.tasks[0].min,5);
 assert.equal(requests[1].max_tokens,8192);
 assert.match(requests[1].messages[0].content,/последняя конкретная цель/);
 assert.equal(requests[1].messages.at(-1).content,turns.at(-1).content);
 assert.equal((await ask(12301)).status,200);
});
test('Знакомство: при малом бюджете выбирается прежний лимит до отправки',async t=>{
 const env=mkEnv({FREE_LIMIT:'5',AI_FREE_MICRO_BYN:400});
 const f=t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:'{"message":"Какая цель?"}'}}]}));
 const r=await post(env,'/api/mentor',{initData:sign(12303),context:{intro:true},turns:[{role:'user',content:'Привет'}]});
 assert.equal(r.status,200);
 assert.equal(f.mock.callCount(),1);
 assert.equal(JSON.parse(f.mock.calls[0].arguments[1].body).max_tokens,4096);
});

test('Android — одноразовый вход, общий профиль, запрет платежей и отзыв', async()=>{
 mockFetch();
 const env=mkEnv(),id=12305, initData=sign(id);
 const command=text=>handleUpdate(env,{message:{chat:{type:'private',id},from:{id},text}},'https://x');
 const issue=async()=>{await command('/android');return calls.at(-1).body.reply_markup.inline_keyboard[0][0].copy_text.text};
 const login=code=>post(env,'/api/android/login',{code});
 const old=await issue(), code=await issue();
 assert.equal((await login(old)).status,401);
 const results=await Promise.all([login(code),login(code)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,401]);
 const {session:mobileSession}=await results.find(r=>r.ok).json();
 const call=(path,data={})=>post(env,'/api/'+path,{mobileSession,...data});
 assert.equal((await call('admin-web')).status,403);
 assert.equal((await call('sub',{action:'invoice'})).status,403);
 assert.equal((await call('erase')).status,403);
 const data=JSON.stringify({tasks:[],done:{},name:'Тест'});
 assert.equal((await call('state',{rev:0,data})).status,200);
 assert.equal((await (await post(env,'/api/state',{initData,rev:0})).json()).data,data);
 assert.equal((await call('mentor',{turns:[{role:'user',content:'Дом'}]})).status,200);
 await env.LIMITS.put('blocked:'+id,'1');
 assert.equal((await call('state')).status,403);
 await env.LIMITS.put('blocked:'+id,'');
 const pending=await issue();
 await command('/android_off');
 assert.equal((await login(pending)).status,401);
 assert.equal((await call('state')).status,401);
 const next={mobileSession:(await (await login(await issue())).json()).session};
 assert.equal((await call('android/logout',next)).status,200);
 assert.equal((await call('state',next)).status,401);
});

test('Наставник — план без этапов при небольшом остатке бюджета',async t=>{
 const env=mkEnv({AI_FREE_MICRO_BYN:200});
 const fn=t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:JSON.stringify({goal:'Дом',tasks:[{title:'Помыть пол',min:10}]})}}]}));
 const r=await post(env,'/api/mentor',{initData:sign(12306),turns:[{role:'user',content:'Уборка'}]});
 assert.equal(r.status,200);
 assert.equal(fn.mock.callCount(),1);
 assert.equal(JSON.parse(fn.mock.calls[0].arguments[1].body).max_tokens,2400);
 assert.deepEqual(JSON.parse((await r.json()).text).plan.stages[0].steps,['Помыть пол']);
});
