// Подписка за звёзды Telegram (XTR): счёт, проверка платежа, лимиты ИИ, команды владельца.
import { randomUUID } from 'node:crypto';
import { packages, reserveMoney, dashboard } from './business.js';
import { tg } from './telegram.js';

export const PERIOD = 30 * 24 * 60 * 60; // Telegram допускает для подписок только 30 дней
const DAY = 86400_000;
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : d);
const today = () => new Date().toISOString().slice(0, 10);
const fmt = ms => new Date(ms).toLocaleDateString('ru-RU', { timeZone: 'Europe/Minsk' });
const parse = s => { try { return JSON.parse(s); } catch { return null; } };

export const config = env => ({
  price: num(env.PRICE_STARS, 300),
  free: num(env.FREE_LIMIT, 5),
  pro: num(env.PRO_LIMIT, 150),
  support: env.SUPPORT_CONTACT || '',
  admins: String(env.ADMIN_ID || '').split(',').map(x => x.trim()).filter(Boolean),
});

export async function getSub(env, id) {
  const s = parse(await env.LIMITS.get(`sub:${id}`));
  return s && s.until > Date.now() ? s : null;
}

export async function status(env, id) {
  const c = config(env), sub = await getSub(env, id);
  const used = Number(await env.LIMITS.get(`${id}:${today().slice(0,7)}`)) || 0;
  const limit = sub ? c.pro : c.free;
  return { pro: Boolean(sub), until: sub?.until || 0, price: c.price, limit, left: Math.max(0, limit - used) + (Number(await env.LIMITS.get(`credits:${id}`))||0), packages };
}

// Занимает один запрос к ИИ. Возвращает null, если можно, иначе причину отказа.
export async function takeQuota(env, id) {
  const c = config(env), sub = await getSub(env, id), limit = sub ? c.pro : c.free;
  const month = today().slice(0,7), mine = `${id}:${month}`;
  const all = `budget:${sub ? 'pro' : 'free'}:${month}`;
  return env.LIMITS.transaction(tx => {
    const used = Number(tx.get(mine)) || 0, total = Number(tx.get(all)) || 0;
    const credits=Number(tx.get(`credits:${id}`))||0;
    if (used >= limit && credits<=0) return sub ? 'pro_limit' : 'free_limit';
    if (total >= num(sub ? env.PRO_GLOBAL_MONTH : env.FREE_GLOBAL_MONTH, sub ? 1500 : 1000)) return 'global';
    const money=reserveMoney(tx,env,id,Boolean(sub)); if(money)return money;
    if(used>=limit)tx.put(`credits:${id}`,String(credits-1));else tx.put(mine, String(used+1)); tx.put(all, String(total+1));
    return null;
  });
}

export async function createInvoice(env, user, count) {
  const c = config(env);
  const pack=packages.find(p=>p.count===count); if(count!==undefined&&!pack)return null;
  const order={uid:String(user.id),amount:pack?.price||c.price,count:pack?.count||0,at:Date.now()};
  const payload='ord:'+randomUUID(); env.LIMITS.transaction(tx=>tx.put(payload,JSON.stringify(order)));
  const r = await tg(env, 'createInvoiceLink', {
    title: pack ? `Пакет ${pack.count} запросов` : 'Созвездие Плюс',
    description: pack ? `Дополнительные запросы: ${pack.count}` : `ИИ-наставник: до ${c.pro} запросов в календарный месяц. Подписка на 30 дней с автопродлением.`,
    payload,
    currency: 'XTR',
    prices: [{ label: 'Подписка на 30 дней', amount: order.amount }],
    ...(!pack&&{subscription_period: PERIOD}),
  });
  if (!r.ok) { console.log('createInvoiceLink:', r.description); return null; }
  return r.result;
}

const ownerOf = payload => (/^sub(?:1:(\d+)|2:(\d+):\d+)$/.exec(String(payload || '')) || []).slice(1).find(Boolean);

const amountOf = payload => Number(/^sub2:\d+:(\d+)$/.exec(String(payload || ""))?.[1] || 150);

async function grant(env, id, until, extra = {}) {
  await env.LIMITS.update(`sub:${id}`, cur => {
    const old = parse(cur);
    return JSON.stringify({ ...old, ...extra, until: Math.max(until, 0) });
  });
}

async function onPayment(env, msg) {
  const sp = msg.successful_payment, uid = String(msg.from?.id || '');
  const order=parse(await env.LIMITS.get(sp.invoice_payload));
  if (sp.currency !== 'XTR' || (order?.uid||ownerOf(sp.invoice_payload)) !== uid) { console.log('Платёж с чужим payload, пропущен'); return; }
  if (sp.total_amount !== (order?.amount||amountOf(sp.invoice_payload)) || !sp.telegram_payment_charge_id) throw new Error('Invalid payment amount or charge');
  const until = env.LIMITS.transaction(tx => {
    const key = `pay:${sp.telegram_payment_charge_id}`;
    if (tx.get(key)) return null;
    if(order?.count){if(tx.get(`used:${sp.invoice_payload}`))return null;tx.put(`used:${sp.invoice_payload}`,key);tx.put(`credits:${uid}`,String((Number(tx.get(`credits:${uid}`))||0)+order.count));tx.put(key,JSON.stringify({uid,amount:sp.total_amount,at:Date.now(),count:order.count}));return -1;}
    if(order && tx.get(`used:${sp.invoice_payload}`) && !sp.is_recurring)return null;
    if(order)tx.put(`used:${sp.invoice_payload}`,key);
    const old = parse(tx.get(`sub:${uid}`));
    const exp = Number(sp.subscription_expiration_date) * 1000;
    const until = exp > 0 ? Math.max(exp, old?.until || 0) : Math.max(Date.now(), old?.until || 0) + PERIOD * 1000;
    tx.put(key, JSON.stringify({uid, amount:sp.total_amount, at:Date.now(),until,previousUntil:old?.until||0}));
    tx.put(`sub:${uid}`, JSON.stringify({...old, until, charge:sp.telegram_payment_charge_id, recurring:Boolean(sp.is_recurring)}));
    return until;
  });
  if (!until) return;
  if(until===-1)return;
  await tg(env, 'sendMessage', { chat_id: msg.chat.id, text: `Спасибо! Подписка «Созвездие Плюс» активна до ${fmt(until)}. Продление идёт автоматически, отменить можно в Telegram: Настройки → Звёзды → Подписки.` }).catch(() => {});
}

const HELP_ADMIN = '/stats — сводка\n/grant ID ДНИ — подарить подписку\n/refund ID_ПЛАТЕЖА — вернуть звёзды';

async function adminCommand(env, msg, cmd, args) {
  const reply = text => tg(env, 'sendMessage', { chat_id: msg.chat.id, text });
  if(cmd==='/finance')return reply(JSON.stringify(await dashboard(env),null,2));
  if (cmd === '/stats') {
    const keys = async p => (await env.LIMITS.list({ prefix: p })).keys.map(k => k.name);
    const pays = await Promise.all((await keys('pay:')).map(async k => parse(await env.LIMITS.get(k))));
    let active = 0;
    for (const k of await keys('sub:')) if ((parse(await env.LIMITS.get(k))?.until || 0) > Date.now()) active++;
    const total = pays.reduce((a, p) => a + (p && !p.refunded ? p.amount : 0), 0);
    return reply(`Пользователей с данными: ${(await keys('u:')).length}\nАктивных подписок: ${active}\nПлатежей: ${pays.length}, звёзд: ${total}`);
  }
  if (cmd === '/grant') {
    const [id, days] = args;
    if (!/^\d+$/.test(id || '') || !(Number(days) > 0 && Number(days) <= 365)) return reply('Формат: /grant 123456789 30');
    const old = parse(await env.LIMITS.get(`sub:${id}`));
    const until = Math.max(Date.now(), old?.until || 0) + Number(days) * DAY;
    await grant(env, id, until, { gift: true });
    await env.LIMITS.flush?.();
    return reply(`Готово, подписка у ${id} до ${fmt(until)}.`);
  }
  if (cmd === '/refund') {
    const charge = args[0] || '';
    const rec = parse(await env.LIMITS.get(`pay:${charge}`));
    if (!rec) return reply('Платёж с таким ID не найден.');
    if (rec.refunded) return reply('Этот платёж уже возвращён.');
    const r = await tg(env, 'refundStarPayment', { user_id: Number(rec.uid), telegram_payment_charge_id: charge });
    if (!r.ok) return reply('Telegram отказал: ' + r.description);
    await env.LIMITS.put(`pay:${charge}`, JSON.stringify({ ...rec, refunded: true }));
    const sub = parse(await env.LIMITS.get(`sub:${rec.uid}`));
    if(rec.count)await env.LIMITS.update(`credits:${rec.uid}`,v=>String(Math.max(0,(Number(v)||0)-rec.count)));
    else if (sub?.charge === charge) await grant(env, rec.uid, rec.previousUntil||Date.now());
    await env.LIMITS.flush?.();
    return reply('Звёзды возвращены, доступ закрыт.');
  }
  return reply(HELP_ADMIN);
}

export async function handleUpdate(env, u, publicUrl) {
  const c = config(env);
  if (u.pre_checkout_query) {
    const q = u.pre_checkout_query;
    const order=parse(await env.LIMITS.get(q.invoice_payload));
    const active=await getSub(env,q.from.id);
    const ok=env.LIMITS.transaction(tx=>{
      if(q.currency!=='XTR')return false;
      if(!order)return ownerOf(q.invoice_payload)===String(q.from.id)&&q.total_amount===amountOf(q.invoice_payload)&&q.total_amount===c.price&&!active;
      if(order.uid!==String(q.from.id)||order.amount!==q.total_amount||Date.now()-order.at>86400000||(!order.count&&active)||tx.get(`used:${q.invoice_payload}`))return false;
      const lock=`checkout:${order.count?q.invoice_payload:order.uid}`;const old=parse(tx.get(lock));
      if(old&&old.id!==q.id&&Date.now()-old.at<86400000)return false;
      tx.put(lock,JSON.stringify({id:q.id,at:Date.now()}));return true;
    });
    await tg(env, 'answerPreCheckoutQuery', { pre_checkout_query_id: q.id, ok, ...(!ok && { error_message: 'Счёт не подходит. Открой оплату в приложении заново.' }) });
    return;
  }
  const msg = u.message;
  if (!msg || msg.chat?.type !== 'private') return;
  if (msg.successful_payment) return onPayment(env, msg);
  const [cmdRaw, ...args] = String(msg.text || '').trim().split(/\s+/);
  const cmd = cmdRaw.toLowerCase().split('@')[0];
  const reply = (text, extra) => tg(env, 'sendMessage', { chat_id: msg.chat.id, text, ...extra });
  const open = publicUrl && { reply_markup: { inline_keyboard: [[{ text: 'Открыть приложение', web_app: { url: publicUrl } }]] } };
  const link = path => (publicUrl ? `${publicUrl}${path}` : '(нет адреса сервера)');

  if (c.admins.includes(String(msg.from.id)) && ['/stats', '/grant', '/refund', '/admin','/finance'].includes(cmd)) return adminCommand(env, msg, cmd, args);
  if (cmd === '/terms') return reply(`Условия использования: ${link('/terms')}\nПодписка стоит ${c.price} ⭐ за 30 дней и продлевается автоматически.`);
  if (cmd === '/privacy') return reply(`Политика конфиденциальности: ${link('/privacy')}`);
  if (cmd === '/paysupport' || cmd === '/support') {
    const sub = parse(await env.LIMITS.get(`sub:${msg.from.id}`));
    return reply(`Вопросы по оплате и возвраты: ${c.support || 'владелец сервиса ещё не указал контакт'}.\nНапиши, что случилось, и приложи ID платежа${sub?.charge ? `: ${sub.charge}` : ''}.`);
  }
  return reply(publicUrl ? 'Привет! Это «Созвездие». Нажми кнопку ниже, познакомимся и соберём твой план.' : 'Бот работает, но у сервера пока нет домена. Сгенерируй его в Railway и сделай Redeploy.', open || undefined);
}
