import {issueCode,disconnect} from './mobile-auth.js';
import { recordStart } from './notifications.js';
import {audit} from './security.js';
import { tariffs, redeem } from './admin-business.js';
import { validId, resetChat, userPanel, confirmUserAction, consumeAction } from './admin-users.js';
// Подписка за звёзды Telegram (XTR): счёт, проверка платежа, лимиты ИИ, команды владельца.
import { randomUUID, createHash } from 'node:crypto';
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
  const c = {...config(env),...await tariffs(env)}, sub = await getSub(env, id);
  const used = Number(await env.LIMITS.get(`${id}:${today().slice(0,7)}`)) || 0;
  const limit = sub ? c.pro : c.free;
  return { pro: Boolean(sub), until: sub?.until || 0, price: c.price, admin: c.admins.includes(String(id)), limit, credits: Number(await env.LIMITS.get(`credits:${id}`))||0, left: Math.max(0, limit - used) + (Number(await env.LIMITS.get(`credits:${id}`))||0), packages };
}

// Занимает один запрос к ИИ. Возвращает null, если можно, иначе причину отказа.
export async function takeQuota(env, id, receipt = {}) {
  const c = {...config(env),...await tariffs(env)}, sub = await getSub(env, id), limit = sub ? c.pro : c.free;
  const month = today().slice(0,7), mine = `${id}:${month}`;
  const all = `budget:${sub ? 'pro' : 'free'}:${month}`;
  return env.LIMITS.transaction(tx => {
    const used = Number(tx.get(mine)) || 0, total = Number(tx.get(all)) || 0;
    const credits=Number(tx.get(`credits:${id}`))||0;
    if (used >= limit && credits<=0) return sub ? 'pro_limit' : 'free_limit';
    if (total >= num(sub ? env.PRO_GLOBAL_MONTH : env.FREE_GLOBAL_MONTH, sub ? 1500 : 1000)) return 'global';
    const money=reserveMoney(tx,env,id,Boolean(sub),receipt.costFactor||1); if(money)return money;
    Object.assign(receipt,{mine,credit:used>=limit,id});
    if(used>=limit)tx.put(`credits:${id}`,String(credits-1));else tx.put(mine, String(used+1)); tx.put(all, String(total+1));
    return null;
  });
}

// Restore only user entitlement; provider cost and global attempt count remain reserved.
export function restoreQuota(env, receipt) {
  if (!receipt.mine || receipt.restored) return;
  env.LIMITS.transaction(tx => {
    const key = receipt.credit ? `credits:${receipt.id}` : receipt.mine;
    tx.put(key,String(Math.max(0,(Number(tx.get(key))||0)+(receipt.credit?1:-1))));
  });
  receipt.restored=true;
}

export async function createInvoice(env, user, count) {
  const c = {...config(env),...await tariffs(env)};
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

const refundToken = charge => createHash('sha256').update(charge).digest('hex').slice(0,40);
const refundButton = charge => ({text:'Вернуть звёзды',callback_data:'refund:'+refundToken(charge)});
const HELP_ADMIN = '/user ID — управление пользователем\n/resetchat ID — сброс диалога\n/resetintro ID — повторное знакомство\n/stats — сводка\n/grant ID ДНИ — подарить подписку\n/refund ID_ПЛАТЕЖА — вернуть звёзды\n/payments — последние платежи и возвраты\n/restorequota ID ЧИСЛО — восстановить запросы';

async function adminCommand(env, msg, cmd, args) {
  const reply = text => tg(env, 'sendMessage', { chat_id: msg.chat.id, text });
  if(['/user','/resetchat','/resetintro'].includes(cmd)){
    const id=args[0];if(!validId(id))return reply(`Формат: ${cmd} ID`);
    if(cmd==='/user')return userPanel(env,msg.chat.id,id,status);
    return confirmUserAction(env,msg.chat.id,id,cmd==='/resetintro'?'intro':'chat');
  }
  if(cmd==='/payments'){
    const keys=(await env.LIMITS.list({prefix:'pay:'})).keys;
    const rows=(await Promise.all(keys.map(async k=>({charge:k.name.slice(4),rec:parse(await env.LIMITS.get(k.name))})))).filter(x=>x.rec).sort((a,b)=>b.rec.at-a.rec.at).slice(0,10);
    if(!rows.length)return reply('Платежей пока нет.');
    for(const {charge,rec} of rows)await tg(env,'sendMessage',{chat_id:msg.chat.id,text:`Пользователь: ${rec.uid}\nСумма: ${rec.amount} ⭐\nДата: ${fmt(rec.at)}\n${rec.refunded?'Возвращён':'Оплачен'}\nID:\n${charge}`,reply_markup:{inline_keyboard:[...(charge.length<=256?[[{text:'Копировать ID',copy_text:{text:charge}}]]:[]),...(!rec.refunded?[[refundButton(charge)]]:[])]}});
    return;
  }
  if(cmd==='/restorequota'){
    const [id,n]=args; const count=Number(n);
    if(!/^\d+$/.test(id||'')||!Number.isInteger(count)||count<1||count>150)return reply('Формат: /restorequota ID 3');
    const key=`${id}:${today().slice(0,7)}`;
    const restored=env.LIMITS.transaction(tx=>{const used=Number(tx.get(key))||0;const r=Math.min(used,count);tx.put(key,String(used-r));return r;});
    return reply(`Восстановлено запросов: ${restored}. Денежный резерв не изменён.`);
  }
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
    const charge = (args[0] || '').replace(/\.+$/, '');
    const rec = parse(await env.LIMITS.get(`pay:${charge}`));
    if (!rec) return reply('Платёж с таким ID не найден.');
    if (rec.refunded) return reply('Этот платёж уже возвращён.');
    let acquired=false;await env.LIMITS.update('refund-pending:'+charge,v=>{if(v)return undefined;acquired=true;return '1'});if(!acquired)return reply('Возврат уже начат; требуется сверка.');env.LIMITS.flush?.();
    const r = await tg(env, 'refundStarPayment', { user_id: Number(rec.uid), telegram_payment_charge_id: charge });
    if (!r.ok) return reply('Возврат не подтверждён. Требуется сверка.');
    env.LIMITS.transaction(tx=>{tx.put(`pay:${charge}`,JSON.stringify({...rec,refunded:true}));const sub=parse(tx.get(`sub:${rec.uid}`));if(rec.count)tx.put(`credits:${rec.uid}`,String(Math.max(0,(Number(tx.get(`credits:${rec.uid}`))||0)-rec.count)));else if(sub?.charge===charge)tx.put(`sub:${rec.uid}`,JSON.stringify({until:sub.revokedAt>=rec.at?0:(rec.previousUntil||Date.now()),revokedAt:sub.revokedAt}));});
    await env.LIMITS.flush?.();
    return reply('Звёзды возвращены, доступ закрыт.');
  }
  return reply(HELP_ADMIN);
}

export async function handleUpdate(env, u, publicUrl) {
  const c = {...config(env),...await tariffs(env)};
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
  if(u.callback_query){
    const q=u.callback_query;
    if(!c.admins.includes(String(q.from?.id))||q.message?.chat?.type!=='private'||String(q.message.chat.id)!==String(q.from.id))return tg(env,'answerCallbackQuery',{callback_query_id:q.id,text:'Нет доступа',show_alert:true});
    if(!await env.LIMITS.get('bot-admin:'+q.from.id))return tg(env,'answerCallbackQuery',{callback_query_id:q.id,text:'Войди через веб-админку заново',show_alert:true});
    const menu=/^usr:(chat|intro|quota|gift):(\d{1,16})$/.exec(q.data||'');
    const decision=/^usr-(ok|no):([a-f0-9-]{36})$/.exec(q.data||'');
    if(menu||decision){
      await tg(env,'answerCallbackQuery',{callback_query_id:q.id});
      if(menu&&validId(menu[2]))return confirmUserAction(env,q.from.id,menu[2],menu[1]);
      if(!decision)return;
      const a=await consumeAction(env,q.from.id,decision[2]);
      const edit=text=>tg(env,'editMessageText',{chat_id:q.from.id,message_id:q.message.message_id,text,reply_markup:{inline_keyboard:[]}});
      if(!a)return edit('Подтверждение истекло или уже использовано.');
      if(decision[1]==='no')return edit('Отменено.');
      if(a.action==='chat'||a.action==='intro')return edit(await resetChat(env,a.id,a.action==='intro')?'Готово. Изменения появятся при синхронизации.':'Нет синхронизированных данных пользователя.');
      if(a.action==='quota'||a.action==='gift'){
        await adminCommand(env,{chat:q.message.chat},a.action==='quota'?'/restorequota':'/grant',[a.id,a.action==='quota'?'5':'30']);
        return edit('Команда обработана. См. ответ бота.');
      }
      return edit('Неизвестное действие.');
    }
    const match=/^(refund|confirm|cancel):([a-f0-9]{40})$/.exec(q.data||'');
    if(!match)return tg(env,'answerCallbackQuery',{callback_query_id:q.id,text:'Неизвестная команда'});
    await tg(env,'answerCallbackQuery',{callback_query_id:q.id});
    const key=(await env.LIMITS.list({prefix:'pay:'})).keys.find(k=>refundToken(k.name.slice(4))===match[2]);
    if(!key)return;
    const charge=key.name.slice(4), rec=parse(await env.LIMITS.get(key.name));
    const edit=(text,buttons=[])=>tg(env,'editMessageText',{chat_id:q.message.chat.id,message_id:q.message.message_id,text,reply_markup:{inline_keyboard:buttons}});
    if(!rec||rec.refunded)return edit('Платёж уже возвращён или не найден.');
    if(match[1]==='cancel')return edit('Возврат отменён.',[[refundButton(charge)]]);
    if(match[1]==='refund')return edit(`Вернуть ${rec.amount} ⭐ пользователю ${rec.uid}?`,[[{text:'Подтвердить возврат',callback_data:'confirm:'+match[2]},{text:'Отмена',callback_data:'cancel:'+match[2]}]]);
    await adminCommand(env,{chat:q.message.chat},'/refund',[charge]);
    const updated=parse(await env.LIMITS.get(key.name));
    return edit(updated?.refunded?'Возврат выполнен.':'Возврат не подтверждён. Проверь ответ бота.',updated?.refunded?[]:[[refundButton(charge)]]);
  }
  const msg = u.message;
  if (!msg || msg.chat?.type !== 'private') return;
  if (msg.successful_payment) return onPayment(env, msg);
  const [cmdRaw, ...args] = String(msg.text || '').trim().split(/\s+/);
  const cmd = cmdRaw.toLowerCase().split('@')[0];
  if(cmd==='/start') recordStart(env,msg.from,args[0]);
  if(cmd==='/promo' && msg.chat.type==='private')return tg(env,'sendMessage',{chat_id:msg.chat.id,text:await redeem(env,String(msg.from.id),args[0])?'Промокод активирован. Запросы добавлены.':'Промокод недоступен.'});
  const reply = (text, extra) => tg(env, 'sendMessage', { chat_id: msg.chat.id, text, ...extra });
  if(cmd==='/android'||cmd==='/android_off'){
    const id=String(msg.from?.id);
    if(!/^\d+$/.test(id)||String(msg.chat.id)!==id)return;
    if(cmd==='/android_off'){
      disconnect(env,id);
      return reply('Доступ Android отозван. Код входа отменён.');
    }
    if(env.ALLOWED_IDS&&!env.ALLOWED_IDS.split(',').map(x=>x.trim()).includes(id))return reply('Вход недоступен.');
    const code=issueCode(env,id);
    if(!code)return reply('Вход недоступен.');
    return reply(`Код входа в Созвездие на Android действует 5 минут. Никому его не отправляй.\n\n${code}\n\nВставь код в приложение. Новый вход отключит предыдущий телефон. Для отзыва доступа отправь /android_off.`,
      {protect_content:true,reply_markup:{inline_keyboard:[[{text:'Скопировать код',copy_text:{text:code}}]]}});
  }
  const open = publicUrl && { reply_markup: { inline_keyboard: [[{ text: 'Открыть приложение', web_app: { url: publicUrl } }]] } };
  const link = path => (publicUrl ? `${publicUrl}${path}` : '(нет адреса сервера)');

  if (cmd==='/admin' && c.admins.includes(String(msg.from.id)) && publicUrl) return reply(HELP_ADMIN,{reply_markup:{inline_keyboard:[[{text:'Открыть админ-панель',web_app:{url:publicUrl+'/admin'}}]]}});
  if (c.admins.includes(String(msg.from.id)) && ['/stats', '/grant', '/refund', '/admin','/finance','/payments','/restorequota','/user','/resetchat','/resetintro'].includes(cmd)) {if(!await env.LIMITS.get('bot-admin:'+msg.from.id)){await audit(env,String(msg.from.id),'bot_admin_locked');return reply('Сначала войди в веб-админку через /admin.');}return adminCommand(env, msg, cmd, args);}
  if (cmd === '/terms') return reply(`Условия использования: ${link('/terms')}\nПодписка стоит ${c.price} ⭐ за 30 дней и продлевается автоматически.`);
  if (cmd === '/privacy') return reply(`Политика конфиденциальности: ${link('/privacy')}`);
  if (cmd === '/paysupport' || cmd === '/support') {
    const sub = parse(await env.LIMITS.get(`sub:${msg.from.id}`));
    const charge=sub?.charge;
    return reply(`Вопросы по оплате и возвраты: ${c.support || 'владелец сервиса ещё не указал контакт'}.\nНапиши, что случилось.${charge ? `\nID платежа:\n${charge}` : ''}`,charge&&charge.length<=256?{reply_markup:{inline_keyboard:[[{text:'Копировать ID платежа',copy_text:{text:charge}}]]}}:undefined);
  }
  return reply(publicUrl ? 'Привет! Это «Созвездие». Нажми кнопку ниже, познакомимся и соберём твой план.' : 'Бот работает, но у сервера пока нет домена. Сгенерируй его в Railway и сделай Redeploy.', open || undefined);
}
