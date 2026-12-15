// Логика мини-аппки: проверяет, что запрос пришёл из Telegram, шлёт напоминания и ходит к ИИ.
const enc = new TextEncoder();
const hmac = async (key, data) => {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
};

export async function checkUser(initData, botToken) {
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  p.delete('hash');
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const sign = await hmac(await hmac(enc.encode('WebAppData'), botToken), check);
  const hex = [...sign].map(b => b.toString(16).padStart(2, '0')).join('');
  if (hex !== hash || Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}

const fail = status => new Response(null, { status });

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
    if (!['/api/mentor', '/api/sync', '/api/test', '/api/state'].includes(pathname)) return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return fail(405);
    let body;
    try { body = await request.json(); } catch { return fail(400); }
    const user = await checkUser(String(body.initData || ''), env.BOT_TOKEN);
    if (!user) return fail(401);
    // Необязательный белый список: ALLOWED_IDS=123,456
    if (env.ALLOWED_IDS && !env.ALLOWED_IDS.split(',').map(x => x.trim()).includes(String(user.id))) return fail(403);

    if (!env.LIMITS) return fail(500);

    // Общие данные пользователя для всех его устройств.
    if (pathname === '/api/state') {
      const key = `u:${user.id}`;
      const saved = JSON.parse((await env.LIMITS.get(key)) || 'null');
      if (body.data === undefined) {
        if (!saved) return Response.json({ rev: 0 });
        return Response.json(saved.rev === body.rev ? { rev: saved.rev } : saved);
      }
      if (typeof body.data !== 'string' || body.data.length > 1_500_000) return fail(413);
      try { if (typeof JSON.parse(body.data)?.done !== 'object') return fail(400); } catch { return fail(400); }
      // Другое устройство успело раньше: отдаём его версию, клиент объединит.
      if (saved && saved.rev !== body.rev) return Response.json(saved, { status: 409 });
      const rev = Math.max(Date.now(), (saved?.rev || 0) + 1);
      await env.LIMITS.put(key, JSON.stringify({ rev, data: body.data }));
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
      if (!body.tz || !Array.isArray(body.tasks)) return fail(400);
      await env.LIMITS.put(key, JSON.stringify({
        tz: body.tz, am: time(body.am), pm: time(body.pm), date: String(body.date), goal: !!body.goal, cheer: String(body.cheer || '').slice(0, 200), url: origin,
        tasks: body.tasks.slice(0, 20).map(t => ({ title: String(t?.title).slice(0, 80), done: !!t?.done })),
      }));
      return fail(200);
    }

    const turns = body.turns;
    if (!Array.isArray(turns) || turns.length > 20 || JSON.stringify(turns).length > 30000 ||
        !turns.every(t => ['user', 'assistant'].includes(t?.role) && typeof t.content === 'string')) return fail(400);

    // Дневной лимит на человека, чтобы чужие не потратили твой баланс.
    const key = `${user.id}:${new Date().toISOString().slice(0, 10)}`;
    const used = Number(await env.LIMITS.get(key)) || 0;
    if (used >= Number(env.DAILY_LIMIT || 30)) return fail(429);
    // Общий лимит на всех, чтобы баланс не кончился за один день.
    const allKey = `all:${new Date().toISOString().slice(0, 10)}`;
    const total = Number(await env.LIMITS.get(allKey)) || 0;
    if (total >= Number(env.GLOBAL_LIMIT || 300)) return fail(429);
    await env.LIMITS.put(key, String(used + 1), { expirationTtl: 172800 });
    await env.LIMITS.put(allKey, String(total + 1), { expirationTtl: 172800 });

    let res;
    try {
      res = await fetch(env.AI_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.API_KEY}` },
        body: JSON.stringify({ model: env.AI_MODEL, messages: turns.map(({ role, content }) => ({ role, content })) }),
        signal: AbortSignal.timeout(120000),
      });
    } catch (e) { console.log('AI недоступен:', String(e)); return fail(502); }
    if (!res.ok) { console.log('AI ответил', res.status, (await res.text()).slice(0, 300)); return fail(502); }
    const data = await res.json();
    // Некоторые модели присылают рассуждения в <think>…</think>, они мешают разбору ответа.
    const text = String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    return Response.json({ text });
  },
};
