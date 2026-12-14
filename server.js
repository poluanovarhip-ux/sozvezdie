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
      if (pathname !== '/' && pathname !== '/index.html') return new Response('Not found', { status: 404 });
      return new Response(await readFile(new URL('./public/index.html', import.meta.url)), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    },
  },
};
for (const name of ['BOT_TOKEN', 'API_KEY']) if (!env[name]) console.warn(`Не задана переменная ${name}`);

const publicUrl = e.PUBLIC_URL || (e.RAILWAY_PUBLIC_DOMAIN ? `https://${e.RAILWAY_PUBLIC_DOMAIN}` : '');

createServer(async (req, res) => {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 100_000) { res.writeHead(413).end(); return; }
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

// Кнопка меню бота ставится сама.
if (env.BOT_TOKEN && publicUrl) {
  fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setChatMenuButton`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: publicUrl } } }),
  }).then(r => console.log('Кнопка меню:', r.status)).catch(() => console.log('Кнопку меню поставить не удалось'));
}
