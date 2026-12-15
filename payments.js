// Подписка за звёзды Telegram (XTR): счёт, проверка платежа, лимиты ИИ, команды владельца.
import { tg } from './telegram.js';

export const PERIOD = 30 * 24 * 60 * 60; // Telegram допускает для подписок только 30 дней
const DAY = 86400_000;
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : d);
const today = () => new Date().toISOString().slice(0, 10);
const fmt = ms => new Date(ms).toLocaleDateString('ru-RU', { timeZone: 'Europe/Minsk' });
const parse = s => { try { return JSON.parse(s); } catch { return null; } };

export const config = env => ({
  price: num(env.PRICE_STARS, 150),
  free: num(env.FREE_LIMIT, 8),
  pro: num(env.PRO_LIMIT, 100),
  support: env.SUPPORT_CONTACT || '',
  admins: String(env.ADMIN_ID || '').split(',').map(x => x.trim()).filter(Boolean),
});

export async function getSub(env, id) {
  const s = parse(await env.LIMITS.get(`sub:${id}`));
  return s && s.until > Date.now() ? s : null;
}

export async function status(env, id) {
  const c = config(env), sub = await getSub(env, id);
  const used = Number(await env.LIMITS.get(`${id}:${today()}`)) || 0;
  const limit = sub ? c.pro : c.free;
  return { pro: Boolean(sub), until: sub?.until || 0, price: c.price, limit, left: Math.max(0, limit - used) };
}

// Занимает один запрос к ИИ. Возвращает null, если можно, иначе причину отказа.
export async function takeQuota(env, id) {
  const c = config(env), sub = await getSub(env, id), limit = sub ? c.pro : c.free;
  const day = today(), all = `all:${day}`, mine = `${id}:${day}`;
  let verdict = null;
  await env.LIMITS.update(all, cur => {
    const n = Number(cur) || 0;
    if (n >= num(env.GLOBAL_LIMIT, 1000)) { verdict = 'global'; return undefined; }
    return String(n + 1);
  }, { expirationTtl: 172800 });
  if (verdict) return verdict;
  await env.LIMITS.update(mine, cur => {
    const n = Number(cur) || 0;
    if (n >= limit) { verdict = sub ? 'pro_limit' : 'free_limit'; return undefined; }
    return String(n + 1);
  }, { expirationTtl: 172800 });
  if (verdict) await env.LIMITS.update(all, cur => String(Math.max(0, (Number(cur) || 1) - 1)), { expirationTtl: 172800 });
  return verdict;
}

export async function createInvoice(env, user) {
  const c = config(env);
  const r = await tg(env, 'createInvoiceLink', {
    title: 'Созвездие Плюс',
    description: `ИИ-наставник: до ${c.pro} запросов в день. Подписка на 30 дней с автопродлением.`,
    payload: `sub1:${user.id}`,
    currency: 'XTR',
    prices: [{ label: 'Подписка на 30 дней', amount: c.price }],
    subscription_period: PERIOD,
  });
  if (!r.ok) { console.log('createInvoiceLink:', r.description); return null; }
  return r.result;
}

const ownerOf = payload => (/^sub1:(\d+)$/.exec(String(payload || '')) || [])[1];

async function grant(env, id, until, extra = {}) {
  await env.LIMITS.update(`sub:${id}`, cur => {
    const old = parse(cur);
    return JSON.stringify({ ...old, ...extra, until: Math.max(until, 0) });
  });
}

async function onPayment(env, msg) {
  const sp = msg.successful_payment, uid = String(msg.from?.id || '');
  if (sp.currency !== 'XTR' || ownerOf(sp.invoice_payload) !== uid) { console.log('Платёж с чужим payload, пропущен'); return; }
  let fresh = false;
  await env.LIMITS.update(`pay:${sp.telegram_payment_charge_id}`, cur => {
    if (cur) return undefined;
    fresh = true;
    return JSON.stringify({ uid, amount: sp.total_amount, at: Date.now() });
  });
  if (!fresh) return; // повторная доставка того же обновления
  const old = parse(await env.LIMITS.get(`sub:${uid}`));
  const base = Math.max(Date.now(), old?.until || 0);
  const exp = Number(sp.subscription_expiration_date) * 1000;
  // Берём дату от Telegram, если она похожа на правду, иначе +30 дней.
  const until = exp > Date.now() && exp < Date.now() + 40 * DAY ? Math.max(exp, old?.until || 0) : base + PERIOD * 1000;
  await grant(env, uid, until, { charge: sp.telegram_payment_charge_id, recurring: Boolean(sp.is_recurring) });
  await env.LIMITS.flush?.();
  await tg(env, 'sendMessage', { chat_id: msg.chat.id, text: `Спасибо! Подписка «Созвездие Плюс» активна до ${fmt(until)}. Продление идёт автоматически, отменить можно в Telegram: Настройки → Звёзды → Подписки.` }).catch(() => {});
}

const HELP_ADMIN = '/stats — сводка\n/grant ID ДНИ — подарить подписку\n/refund ID_ПЛАТЕЖА — вернуть звёзды';

async function adminCommand(env, msg, cmd, args) {
  const reply = text => tg(env, 'sendMessage', { chat_id: msg.chat.id, text });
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
    if (sub?.charge === charge) await grant(env, rec.uid, Date.now());
    await env.LIMITS.flush?.();
    return reply('Звёзды возвращены, доступ закрыт.');
  }
  return reply(HELP_ADMIN);
}

export async function handleUpdate(env, u, publicUrl) {
  const c = config(env);
  if (u.pre_checkout_query) {
    const q = u.pre_checkout_query;
    const ok = q.currency === 'XTR' && ownerOf(q.invoice_payload) === String(q.from.id);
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

  if (c.admins.includes(String(msg.from.id)) && ['/stats', '/grant', '/refund', '/admin'].includes(cmd)) return adminCommand(env, msg, cmd, args);
  if (cmd === '/terms') return reply(`Условия использования: ${link('/terms')}\nПодписка стоит ${c.price} ⭐ за 30 дней и продлевается автоматически.`);
  if (cmd === '/privacy') return reply(`Политика конфиденциальности: ${link('/privacy')}`);
  if (cmd === '/paysupport' || cmd === '/support') {
    const sub = parse(await env.LIMITS.get(`sub:${msg.from.id}`));
    return reply(`Вопросы по оплате и возвраты: ${c.support || 'владелец сервиса ещё не указал контакт'}.\nНапиши, что случилось, и приложи ID платежа${sub?.charge ? `: ${sub.charge}` : ''}.`);
  }
  return reply(publicUrl ? 'Привет! Это «Созвездие». Нажми кнопку ниже, познакомимся и соберём твой план.' : 'Бот работает, но у сервера пока нет домена. Сгенерируй его в Railway и сделай Redeploy.', open || undefined);
}
