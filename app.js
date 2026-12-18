import {exchange,deviceUser,disconnect} from './mobile-auth.js';
import {adminGate,audit,acquire,validState} from './security.js';
import { recordAI } from './admin-business.js';
import { adminWeb } from './admin-web.js';
import { aiPayload, readAI, aiBlocked, markAI, clearAI } from './ai.js';
import { buildMessages, validMode, decode } from './prompts.js';
// Логика мини-аппки: проверяет, что запрос пришёл из Telegram, шлёт напоминания и ходит к ИИ.
import { timingSafeEqual } from 'node:crypto';
import { activity, dashboard } from './business.js';
import { status, takeQuota, restoreQuota, createInvoice } from './payments.js';

const enc = new TextEncoder();
const hmac = async (key, data) => {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
};

export async function checkUser(initData, botToken) {
  const p = new URLSearchParams(initData);
  if (!botToken || new Set(p.keys()).size !== [...p.keys()].length) return null;
  const age = Date.now()/1000 - Number(p.get('auth_date'));
  if (!p.get('auth_date') || !Number.isFinite(age) || age < -60 || age > 86400) return null;
  const hash = p.get('hash');
  p.delete('hash');
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const sign = await hmac(await hmac(enc.encode('WebAppData'), botToken), check);
  const hex = [...sign].map(b => b.toString(16).padStart(2, '0')).join('');
  const a = Buffer.from(hex), b = Buffer.from(String(hash || ''));
  if (a.length !== b.length || !timingSafeEqual(a, b) || !(Date.now() / 1000 - Number(p.get('auth_date')) <= 86400)) return null;
  try {
    const user = JSON.parse(p.get('user'));
    return Number.isSafeInteger(user?.id) && user.id > 0 ? user : null; // id попадает в ключи хранилища
  } catch { return null; }
}

const fail = status => new Response(null, { status });
const parse = s => { try { return JSON.parse(s); } catch { return null; } };

// Ограничение частоты запросов на человека: не больше max за окно.
const hits = new Map();
function limited(id, name, max, windowMs = 60_000) {
  const k = `${id}:${name}`, now = Date.now(), list = (hits.get(k) || []).filter(t => now - t < windowMs);
  const over = list.length >= max;
  if (!over) list.push(now);
  hits.set(k, list);
  if (hits.size > 5000) for (const [key, v] of hits) if (!v.length || now - v[v.length - 1] > 3_600_000) hits.delete(key);
  if(hits.size>10000)hits.delete(hits.keys().next().value);return over;
}
const LIMITS_PER_MIN = { '/api/android/login':10, '/api/android/logout':10, '/api/admin': 5, '/api/admin-web': 60, '/api/state': 60, '/api/mentor': 20, '/api/sub': 20, '/api/sync': 30, '/api/test': 5, '/api/export': 3, '/api/erase': 3 };

const localNow = (tz, now) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
};

export function reminderText(user, slot, date) {
  const text = baseText(user, slot, date);
  // Фраза наставника действует только в тот день, когда её составили.
  return text && user.cheer && user.date === date ? `${text}\n\n${user.cheer}` : text;
}

function baseText(user, slot, date) {
  // Если сегодня приложение не открывали, все задачи считаются невыполненными.
  if (user.goal && user.date !== date) return slot === 'am' ? 'Доброе утро! Открой приложение, соберу план на сегодня.' : 'Сегодня план ещё не открыт. Загляни хотя бы на пару минут.';
  const left = user.tasks.filter(t => user.date !== date || !t.done);
  if (!left.length) return null;
  const list = left.map(t => `• ${t.title}`).join('\n');
  return slot === 'am' ? `Доброе утро! Задачи на сегодня:\n${list}` : `Вечерняя проверка. Ещё не сделано:\n${list}\n\nХватит даже одной, чтобы не прервать серию.`;
}

const send = (env, chatId, text, url) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ chat_id: chatId, text, reply_markup: { inline_keyboard: [[{ text: 'Открыть задачи', web_app: { url } }]] } }),
});

export async function remind(env, now = new Date()) {
  let cursor;
  do {
    const page = await env.LIMITS.list({ prefix: 'r:', cursor });
    cursor = page.list_complete ? null : page.cursor;
    for (const { name } of page.keys) {
      try {
        const user = JSON.parse(await env.LIMITS.get(name));
        const id = name.slice(2);
        const { date, min } = localNow(user.tz, now);
        for (const slot of ['am', 'pm']) {
          if (!user[slot]) continue;
          const [h, m] = user[slot].split(':').map(Number);
          const late = min - (h * 60 + m);
          const sentKey = `s:${id}:${slot}:${date}`;
          if (late < 0 || late >= 30 || await env.LIMITS.get(sentKey)) continue;
          const text = reminderText(user, slot, date);
          if (!text) continue;
          const res = await send(env, id, text, user.url);
          if (res.status === 403) { await env.LIMITS.delete(name); break; }
          if (res.ok) await env.LIMITS.put(sentKey, '1', { expirationTtl: 172800 });
          else console.log(res.status, await res.text());
        }
      } catch (e) { console.log(name, String(e)); }
    }
  } while (cursor);
}

export default {
  async fetch(request, env) {
    const { pathname, origin } = new URL(request.url);
    if (!Object.keys(LIMITS_PER_MIN).includes(pathname)) return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return fail(405);
    let body;
    try { body = await request.json(); } catch { return fail(400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400);
    if(pathname==='/api/android/login'){
      if(!env.LIMITS)return fail(500);
      const id=String(body.code||'').split('.')[0];
      if(env.ALLOWED_IDS&&!env.ALLOWED_IDS.split(',').map(x=>x.trim()).includes(id))return fail(401);
      const login=await exchange(env,body.code);
      return login?Response.json(login,{headers:{'Cache-Control':'no-store'}}):fail(401);
    }
    const mobile=body.mobileSession!==undefined;
    if(pathname==='/api/android/logout'&&!mobile)return fail(401);
    if(mobile&&(!['/api/android/logout','/api/state','/api/sub','/api/mentor'].includes(pathname)||body.action))return fail(403);
    const user = mobile?await deviceUser(env,body.mobileSession):await checkUser(String(body.initData || ''), env.BOT_TOKEN);
    if (!user) return fail(401);
    // Необязательный белый список: ALLOWED_IDS=123,456
    if (env.ALLOWED_IDS && !env.ALLOWED_IDS.split(',').map(x => x.trim()).includes(String(user.id))) return fail(403);

    if (!env.LIMITS) return fail(500);
    if (limited(user.id, pathname, LIMITS_PER_MIN[pathname], pathname === '/api/export' || pathname === '/api/erase' ? 3_600_000 : 60_000)) return fail(429);

    if(pathname==='/api/android/logout'){disconnect(env,user.id,body.mobileSession);return Response.json({ok:true});}
    if(pathname==='/api/admin-web'){if(!String(env.ADMIN_ID||'').split(',').map(x=>x.trim()).includes(String(user.id))){await audit(env,String(user.id),'admin_denied');return fail(403);}const gate=await adminGate(env,String(user.id),body);if(gate)return gate;return adminWeb(env,String(user.id),body);}
    if(pathname==='/api/admin'){if(!String(env.ADMIN_ID||'').split(',').map(x=>x.trim()).includes(String(user.id)))return fail(403);return fail(403);}
    if(await env.LIMITS.get('blocked:'+user.id))return fail(403);
    if(pathname==='/api/state'||pathname==='/api/sub')activity(env,user);
    // Подписка: состояние и ссылка на оплату звёздами.
    if (pathname === '/api/sub') {
      const st = await status(env, user.id);
      if (body.action !== 'invoice') return Response.json(st);
      if (st.pro && body.count===undefined) return Response.json({ ...st, error: 'already' }, { status: 409 }); // чтобы не оплатили дважды
      const link = await createInvoice(env, user, body.count);
      return link ? Response.json({ ...st, link }) : fail(502);
    }

    // Свои данные: отправить файлом в чат и удалить с сервера.
    if (pathname === '/api/export') {
      const saved = parse(await env.LIMITS.get(`u:${user.id}`));
      if (!saved) return fail(404);
      const form = new FormData();
      form.set('chat_id', String(user.id));
      form.set('caption', 'Твои данные из «Созвездия».');
      form.set('document', new Blob([saved.data], { type: 'application/json' }), 'sozvezdie-data.json');
      const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      return fail(res?.ok ? 200 : 502);
    }
    if (pathname === '/api/erase') {
      if (body.confirm !== true) return fail(400);
      // Платёжные записи остаются: они нужны для возвратов и учёта.
      disconnect(env,user.id);
      await env.LIMITS.put(`erased:${user.id}`,String(Date.now()));
      for(const type of ['lead','registration']) await env.LIMITS.delete('owner-event:'+user.id+':'+type);
      await env.LIMITS.delete('lead:'+user.id);
      await env.LIMITS.delete(`u:${user.id}`);
      for(const k of (await env.LIMITS.list({prefix:'recovery:'+user.id+':'})).keys) await env.LIMITS.delete(k.name);
      await env.LIMITS.delete(`r:${user.id}`);
      await env.LIMITS.flush?.();
      return fail(200);
    }

    // Общие данные пользователя для всех его устройств.
    if (pathname === '/api/state') {
      const key = `u:${user.id}`;
      const saved = parse(await env.LIMITS.get(key));
      const owner = String(env.ADMIN_ID||'').split(',').map(x=>x.trim()).includes(String(user.id));
      if (body.data === undefined) {
        if (!saved) return Response.json({ rev: 0, owner, erased:!!await env.LIMITS.get('erased:'+user.id) });
        return Response.json(saved.rev === body.rev ? { rev: saved.rev, owner } : {...saved, owner});
      }
      if (typeof body.data !== 'string' || body.data.length > 1_500_000) return fail(413);
      if (!validState(parse(body.data)) || !Number.isSafeInteger(body.rev) || body.rev<0) return fail(400);
      // Проверка версии и запись за один шаг: два устройства не затрут друг друга.
      if(await env.LIMITS.get('erased:'+user.id))return fail(410);
      let conflict = null, rev = 0;
      const meaningful = x => !!(x&&(x.introDone||x.about||x.chat?.length||x.tasks?.length||x.goals?.length||x.fin?.ops?.length||x.fin?.goals?.length||Object.values(x.done||{}).some(a=>a.length)));
      if (saved && meaningful(parse(saved.data)) && !meaningful(parse(body.data))) return Response.json({error:"empty_state_blocked"},{status:409});
      if (!saved && body.rev !== 0) return Response.json({error:"missing_state"},{status:409});
      if (saved && saved.rev===body.rev && saved.data!==body.data && meaningful(parse(saved.data))) {
        await env.LIMITS.put('recovery:'+user.id+':'+saved.rev,JSON.stringify(saved),{expirationTtl:30*86400});
        const snapshots=(await env.LIMITS.list({prefix:'recovery:'+user.id+':'})).keys.sort((a,b)=>a.name.localeCompare(b.name));
        for(const k of snapshots.slice(0,-5)) await env.LIMITS.delete(k.name);
        await env.LIMITS.flush?.();
      }
      await env.LIMITS.update(key, cur => {
        const now = parse(cur);
        if (now && now.rev !== body.rev) { conflict = now; return undefined; }
        rev = Math.max(Date.now(), (now?.rev || 0) + 1);
        return JSON.stringify({ rev, data: body.data });
      });
      if (conflict) return Response.json(conflict, { status: 409 });
      return Response.json({ rev });
    }

    if (pathname === '/api/test') {
      const res = await send(env, user.id, 'Проверка связи. Напоминания будут приходить сюда.', origin);
      return fail(res.ok ? 200 : 502);
    }

    if (pathname === '/api/sync') {
      const key = `r:${user.id}`;
      if (!body.on) { await env.LIMITS.delete(key); return fail(200); }
      const time = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '';
      try { localNow(body.tz, new Date()); } catch { return fail(400); }
      if (typeof body.tz!=='string' || body.tz.length>100 || !Array.isArray(body.tasks) || body.tasks.length>100) return fail(400);
      await env.LIMITS.put(key, JSON.stringify({
        tz: body.tz, am: time(body.am), pm: time(body.pm), date: String(body.date), goal: !!body.goal, cheer: String(body.cheer || '').slice(0, 200), url: origin,
        tasks: body.tasks.slice(0, 20).map(t => ({ title: String(t?.title).slice(0, 80), done: !!t?.done })),
      }));
      return fail(200);
    }

    const turns = body.turns;
    const mode = body.mode || 'mentor';
    if (!validMode(mode)) return fail(400);
    if (!Array.isArray(turns) || turns.length > 20 || JSON.stringify(turns).length > 30000 ||
        !turns.every(t => ['user', 'assistant'].includes(t?.role) && typeof t.content === 'string')) return fail(400);

    if (mode !== 'mentor' && (turns.length !== 1 || turns[0].content.length > 6000)) return fail(400);
    const quota = await status(env, user.id);
    const {messages, force} = buildMessages(mode, turns, body.context, quota);
    // Лимиты: у бесплатных и подписчиков разные, плюс общий потолок на день.
    const intro = mode === 'mentor' && body.context?.intro === true;
    const payload = aiPayload(env, messages, force, mode, intro);
    if (aiBlocked(env)) {console.log('AI refused cooldown');return Response.json({error:'unavailable',quota:await status(env,user.id)},{status:503});}
    if(await env.LIMITS.get('ai:disabled')){console.log('AI refused disabled');return Response.json({error:'unavailable'},{status:503});}
    const release=acquire(env,String(user.id));if(!release)return fail(429);
    try {
    if(body.requestId!==undefined){if(typeof body.requestId!=='string'||!/^[-a-f0-9]{36}$/.test(body.requestId))return fail(400);let fresh=false;await env.LIMITS.update('ai-request:'+user.id+':'+body.requestId,v=>{if(v)return undefined;fresh=true;return '1'},{expirationTtl:86400});if(!fresh)return fail(409);env.LIMITS.flush?.();}
    const receipt = {costFactor: Math.ceil(payload.max_tokens/1200)};
    let refusal = await takeQuota(env, user.id, receipt);
    // Если увеличенный резерв не помещается, пробуем прежний лимит до вызова провайдера.
    for(const limit of [4096,2400,1200]){
      if(mode!=='mentor'||refusal!=='budget')break;
      if(limit>=payload.max_tokens)continue;
      payload.max_tokens=limit;
      receipt.costFactor = Math.ceil(payload.max_tokens/1200);
      refusal = await takeQuota(env, user.id, receipt);
    }
    if (refusal === 'budget' || refusal === 'global') {
      await recordAI(env,{mode,intro,success:false,reason:refusal,ms:0});
    }
    if (refusal) {console.log('AI refused',refusal);const entitlement=['free_limit','pro_limit'].includes(refusal);return Response.json({error:entitlement?refusal:'unavailable',reason:refusal,quota:await status(env,user.id)}, {status:refusal==='free_limit'?402:entitlement?429:503});}
    let success=false, reason='upstream_error', telemetry={};
    const started=Date.now();
    console.log('AI start',mode,'roles='+messages.map(m=>m.role).join(','),'force='+force);
    try {
      const res = await fetch(env.AI_URL, {
        method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${env.API_KEY}`},
        body:JSON.stringify(payload),
        signal:AbortSignal.timeout(120000),
      });
      if(!res.ok){telemetry.http=res.status;if(res.status===429)markAI(env);reason='upstream_http';console.log('AI HTTP',res.status,'ms='+ (Date.now()-started));throw Error(reason);}
      reason='invalid_json';
      const data=await res.json();
      const {text,finish,usage}=readAI(data); telemetry={finish,usage};
      console.log('AI response',mode,'finish='+finish,'chars='+text.length,'ms='+(Date.now()-started),JSON.stringify(usage));
      if(!text.trim()){reason=finish==='length'?'token_limit':'empty_response';throw Error(reason);}
      reason='invalid_json';
      const result=decode(text,mode,force);
      const response=Response.json({text:JSON.stringify(result),quota:await status(env,user.id)});
      clearAI(env);success=true;return response;
    } catch(e) {
      if(e?.name==='TimeoutError'||e?.name==='AbortError')reason='timeout';
      if(reason==='invalid_json' && telemetry.finish==='length')reason='token_limit';
      console.log('AI failure',mode,reason,e?.name||'Error',e?.message==='invalid mentor'?'invalid mentor':e?.message==='invalid JSON'?'invalid JSON':'');
    } finally {if(!success)restoreQuota(env,receipt); await recordAI(env,{mode,intro,maxTokens:payload.max_tokens,success,reason:success?null:reason,ms:Date.now()-started,...telemetry});}
    return Response.json({error:'unavailable',reason,quota:await status(env,user.id)},{status:502});
    } finally {release();}
  },
};
