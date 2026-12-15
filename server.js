import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import app, { remind } from './app.js';
import { createStore } from './store.js';

const e = process.env;
const env = {
  BOT_TOKEN: e.BOT_TOKEN,
  API_KEY: e.API_KEY,
  AI_URL: e.AI_URL || 'https://api.aiai.by/v1/chat/completions',
  AI_MODEL: e.AI_MODEL || 'aion-2.0',
  DAILY_LIMIT: e.DAILY_LIMIT,
  GLOBAL_LIMIT: e.GLOBAL_LIMIT,
  ALLOWED_IDS: e.ALLOWED_IDS,
  LIMITS: createStore(e.DATA_DIR || e.RAILWAY_VOLUME_MOUNT_PATH || './data'),
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/health') return new Response('ok');
      if (pathname === '/status') return Response.json({ ...status, domain: Boolean(publicUrl) });
      if (pathname !== '/' && pathname !== '/index.html') return new Response('Not found', { status: 404 });
      return new Response(await readFile(new URL('./public/index.html', import.meta.url)), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    },
  },
};
for (const name of ['BOT_TOKEN', 'API_KEY']) if (!env[name]) console.warn(`Не задана переменная ${name}`);

// Что настроено (без самих ключей): открывается по адресу /status
const status = { bot: null, aiKey: Boolean(env.API_KEY) };
const publicUrl = e.PUBLIC_URL || (e.RAILWAY_PUBLIC_DOMAIN ? `https://${e.RAILWAY_PUBLIC_DOMAIN}` : '');

createServer(async (req, res) => {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > (req.url === '/api/state' ? 3_000_000 : 100_000)) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const url = new URL(req.url, publicUrl || `https://${req.headers.host}`);
    const response = await app.fetch(new Request(url, {
      method: req.method,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
    }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(Number(e.PORT) || 3000, '0.0.0.0', () => console.log('Сервер запущен'));

// Напоминания: проверяем раз в минуту, без наложения запусков.
let busy = false;
setInterval(async () => {
  if (busy || !env.BOT_TOKEN) return;
  busy = true;
  try { await remind(env); } catch (err) { console.error(err); }
  busy = false;
}, 60_000);

// Связь с Telegram: ставим кнопку меню и отвечаем на сообщения боту.
const tg = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(65_000),
  });
  return res.json();
};
const pause = ms => new Promise(r => setTimeout(r, ms));

async function startBot() {
  for (;;) {
    try {
      const me = await tg('getMe');
      if (me.ok) { status.bot = '@' + me.result.username; console.log('Бот подключён:', status.bot); break; }
      console.log('Telegram не принял BOT_TOKEN:', me.description);
      if (me.error_code === 401 || me.error_code === 404) return;
    } catch (err) { console.log('Нет связи с Telegram:', String(err.cause || err.message)); }
    await pause(10_000);
  }
  // Если у бота раньше был webhook, он мешает получать сообщения.
  await tg('deleteWebhook').catch(() => {});
  if (publicUrl) await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: publicUrl } } }).catch(() => {});
  else console.log('Нет домена: Railway → Settings → Networking → Generate Domain, затем Redeploy');

  let offset = 0;
  for (;;) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
      if (!updates.ok) { console.log('getUpdates:', updates.description); await pause(5000); continue; }
      for (const u of updates.result) {
        offset = u.update_id + 1;
        if (u.message?.chat?.type !== 'private') continue;
        await tg('sendMessage', {
          chat_id: u.message.chat.id,
          text: publicUrl ? 'Привет! Это «Созвездие». Нажми кнопку ниже, познакомимся и соберём твой план.' : 'Бот работает, но у сервера пока нет домена. Сгенерируй его в Railway и сделай Redeploy.',
          ...(publicUrl && { reply_markup: { inline_keyboard: [[{ text: 'Открыть приложение', web_app: { url: publicUrl } }]] } }),
        });
      }
    } catch (err) { console.log('Telegram:', String(err.message)); await pause(5000); }
  }
}
if (env.BOT_TOKEN) startBot();
