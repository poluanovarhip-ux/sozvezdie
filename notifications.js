import { tg } from './telegram.js';

const prefix = 'owner-event:';
const ttl = 86400;
const running = new WeakSet();

function recipient(env) {
  const admins = String(env.ADMIN_ID || '').split(',').map(s => s.trim()).filter(Boolean);
  const target = env.LEAD_ADMIN_ID?.trim() || admins[0];
  return admins.includes(target) && /^[1-9]\d*$/.test(target) ? target : null;
}

// Запись события и отметка первого визита входят в одну транзакцию.
export function queueNotice(tx, env, user, type, source = '') {
  const id = user.id;
  const target = recipient(env);
  if (!target || user.is_bot || !Number.isSafeInteger(id) || id < 1 ||
      String(env.ADMIN_ID).split(',').some(s => s.trim() === String(id)) ||
      tx.get('blocked:' + id) || tx.get('erased:' + id)) return;
  if (env.ALLOWED_IDS && !env.ALLOWED_IDS.split(',').map(s=>s.trim()).includes(String(id))) return;
  const username = /^[a-zA-Z0-9_]{1,32}$/.test(user.username || '') ? '@' + user.username : '';
  const label = type === 'lead' ? '👋 Новый лид · запуск бота' : '✨ Новая регистрация · первый вход в «Созвездие»';
  const tag = /^[a-zA-Z0-9_-]{1,64}$/.test(source) ? 'Источник: ' + source : '';
  const text = [label, username, 'Telegram ID: ' + id, tag].filter(Boolean).join('\n');
  tx.put(prefix + id + ':' + type, JSON.stringify({target, text, at:Date.now()}), ttl);
}

export function recordStart(env, user, source) {
  if (!user || user.is_bot || !Number.isSafeInteger(user.id)) return;
  env.LIMITS.transaction(tx => {
    const id = user.id;
    if (tx.get('lead:' + id) || tx.get('first:' + id) || tx.get('u:' + id) ||
        tx.get('blocked:' + id) || tx.get('erased:' + id)) return;
    tx.put('lead:' + id, '1');
    queueNotice(tx, env, user, 'lead', source);
  });
}

// Один отправитель на хранилище. Ошибка Telegram не задерживает вход пользователя.
export async function deliverNotice(env) {
  const db = env.LIMITS;
  if (running.has(db) || !recipient(env)) return;
  running.add(db);
  try {
    const {keys} = await db.list({prefix});
    for (const {name} of keys) {
      const item = JSON.parse(await db.get(name));
      if (!item || item.next > Date.now()) continue;
      const id = name.split(':')[1];
      if (item.target !== recipient(env) || await db.get('erased:' + id) || await db.get('blocked:' + id)) {
        await db.delete(name);
        continue;
      }
      let result;
      try {
        result = await tg(env, 'sendMessage', {chat_id:item.target, text:item.text}, 8000);
      } catch { /* повтор при временной ошибке */ }
      if (result?.ok || [400,403].includes(result?.error_code)) {
        if (!result?.ok) console.warn('Не удалось уведомить владельца. Проверь ADMIN_ID и /start.',result.error_code);
        await db.delete(name);
        db.flush();
      } else {
        const delay = Math.max(30,Number(result?.parameters?.retry_after)||0);
        item.next = Date.now()+delay*1000;
        const remaining = ttl-Math.floor((Date.now()-item.at)/1000);
        if (remaining>0) await db.put(name,JSON.stringify(item),{expirationTtl:remaining});
      }
      break;
    }
  } finally { running.delete(db); }
}
