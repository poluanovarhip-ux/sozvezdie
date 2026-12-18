import { deliverNotice } from './notifications.js';
import { tariffs } from './admin-business.js';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import app, { remind } from './app.js';
import { createStore } from './store.js';
import { tg } from './telegram.js';
import { handleUpdate, config } from './payments.js';

const e = process.env;

// Данные шифруются. Без ключа сервер не запускается, чтобы не хранить чужие данные открытым текстом.
const encKey = e.ENCRYPTION_KEY || '';
if (encKey.length < 16 && e.ALLOW_PLAINTEXT !== '1') {
  console.error('Задай переменную ENCRYPTION_KEY (длинная случайная строка, от 16 символов). Создать: openssl rand -hex 32');
  process.exit(1);
}
let store;
try { store = createStore(e.DATA_DIR || e.RAILWAY_VOLUME_MOUNT_PATH || './data', encKey.length >= 16 ? encKey : ''); }
catch (err) { console.error(err.message); process.exit(1); }
if (!store.encrypted) console.warn('ВНИМАНИЕ: данные хранятся без шифрования (ALLOW_PLAINTEXT=1).');

const env = {
  ...Object.fromEntries(["AI_RESERVE_MICRO_BYN","AI_MONTH_MICRO_BYN","AI_PRO_MICRO_BYN","AI_FREE_MICRO_BYN","STAR_NET_BYN","HOST_MONTH_BYN"].map(k=>[k,e[k]])),
  BOT_TOKEN: e.BOT_TOKEN,
  API_KEY: e.API_KEY,
  AI_URL: e.AI_URL || 'https://api.aiai.by/v1/chat/completions',
  AI_MODEL: e.AI_MODEL || 'aion-2.0',
  FREE_LIMIT: e.FREE_LIMIT,
  PRO_LIMIT: e.PRO_LIMIT,
  PRICE_STARS: e.PRICE_STARS,
  GLOBAL_LIMIT: e.GLOBAL_LIMIT,
  FREE_GLOBAL_MONTH: e.FREE_GLOBAL_MONTH,
  PRO_GLOBAL_MONTH: e.PRO_GLOBAL_MONTH,
  ALLOWED_IDS: e.ALLOWED_IDS,
  ADMIN_ID: e.ADMIN_ID, LEAD_ADMIN_ID: e.LEAD_ADMIN_ID, ADMIN_PIN:e.ADMIN_PIN,
  SUPPORT_CONTACT: e.SUPPORT_CONTACT,
  LIMITS: store,
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
      if (pathname === '/health') return new Response('ok');
      if (pathname === '/status') return Response.json({ ...status, domain: Boolean(publicUrl), encrypted: store.encrypted });
      if (pathname === '/fflate.js') return new Response(await readFile(new URL('./public/fflate.js', import.meta.url)), {
        headers: { 'content-type': 'text/javascript; charset=utf-8' }
      });
      const page = { '/': 'index', '/index.html': 'index', '/terms': 'terms', '/privacy': 'privacy', '/admin': 'admin' }[pathname];
      if (!page) return new Response('Not found', { status: 404 });
      const c = {...config(env),...await tariffs(env)};
      const html = (await readFile(new URL(`./public/${page}.html`, import.meta.url), 'utf8'))
        .replaceAll('{{SUPPORT}}', (c.support || 'контакт не указан').replace(/[<>&"]/g, ''))
        .replaceAll('{{PRICE}}', String(c.price)).replaceAll('{{FREE}}', String(c.free)).replaceAll('{{PRO}}', String(c.pro));
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
    },
  },
};
for (const name of ['BOT_TOKEN', 'API_KEY']) if (!env[name]) console.warn(`Не задана переменная ${name}`);
if (!env.ADMIN_ID) console.warn('Не задан ADMIN_ID: команды /stats, /grant, /refund недоступны.');

// Что настроено (без самих ключей): открывается по адресу /status
const status = { version: 'pilot-v10.5', android: 1, bot: null, aiKey: Boolean(env.API_KEY) };
console.log('Sozvezdie pilot-v10.5 Admin Tools');
const publicUrl = e.PUBLIC_URL || (e.RAILWAY_PUBLIC_DOMAIN ? `https://${e.RAILWAY_PUBLIC_DOMAIN}` : '');

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors https://web.telegram.org https://webk.telegram.org https://webz.telegram.org https://*.telegram.org",
  "base-uri 'none'", "object-src 'none'", "form-action 'none'",
].join('; ');

let inflight=0;
const server=createServer({requestTimeout:30000,headersTimeout:10000},async (req, res) => {
  if(inflight>=64){res.writeHead(503).end();return;} inflight++;
  try {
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
    const headers = Object.fromEntries(response.headers);
    Object.assign(headers, {
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'strict-transport-security': 'max-age=31536000',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    });
    let output=Buffer.from(await response.arrayBuffer());
    if (String(headers['content-type']).startsWith('text/html')) {const nonce=randomBytes(18).toString('base64');headers['content-security-policy']=CSP.replace("script-src 'self'","script-src 'self' 'nonce-"+nonce+"'");output=Buffer.from(output.toString().replaceAll('<script>', '<script nonce="'+nonce+'">'));}
    if (url.pathname.startsWith('/api/')) headers['cache-control'] = 'no-store';
    res.writeHead(response.status, headers);
    res.end(output);
  } catch (err) {
    console.error(err.message);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
} finally {inflight--;}
});
server.maxConnections=128;server.listen(Number(e.PORT) || 3000, '0.0.0.0', () => console.log('Сервер запущен'));

// При остановке (например, при деплое) дописываем данные на диск.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { store.flush(); process.exit(0); });

// Напоминания: проверяем раз в минуту, без наложения запусков.
let busy = false;
setInterval(async () => {
  if (busy || !env.BOT_TOKEN) return;
  busy = true;
  try { await remind(env); } catch (err) { console.error(err.message); }
  busy = false;
}, 60_000);

if(store.encrypted){try{store.backup()}catch(e){console.error('Backup failed',e.message)}setInterval(()=>{try{store.backup()}catch(e){console.error('Backup failed',e.message)}},86400000).unref()}
const pause = ms => new Promise(r => setTimeout(r, ms));

// Платёж нельзя терять: если не записался, пробуем ещё, а потом пишем в лог, кому выдать вручную.
async function handle(u) {
  const paid = u.message?.successful_payment;
  for (let attempt = 1; attempt <= (paid ? 5 : 1); attempt++) {
    try { await handleUpdate(env, u, publicUrl); return; }
    catch (err) {
      console.error('Обработка обновления не удалась:', err.message);
      if (paid) console.error(`ПЛАТЁЖ: пользователь ${u.message.from?.id}, ID ${paid.telegram_payment_charge_id}. Если подписка не появилась, выдай /grant ID 30`);
      await pause(2000);
    }
  }
  if (paid) throw new Error('Payment not persisted; retry update');
}

async function startBot() {
  for (;;) {
    try {
      const me = await tg(env, 'getMe');
      if (me.ok) { status.bot = '@' + me.result.username; console.log('Бот подключён:', status.bot); break; }
      console.log('Telegram не принял BOT_TOKEN:', me.description);
      if (me.error_code === 401 || me.error_code === 404) return;
    } catch (err) { console.log('Нет связи с Telegram:', String(err.cause || err.message)); }
    await pause(10_000);
  }
  if (env.ADMIN_ID) {
    setInterval(() => deliverNotice(env).catch(() => console.warn('Ошибка очереди уведомлений владельца')), 1500).unref();
  }
  // Если у бота раньше был webhook, он мешает получать сообщения.
  await tg(env, 'deleteWebhook').catch(() => {});
  await tg(env, 'setMyCommands', { commands: [
    { command: 'start', description: 'Открыть приложение' },
    { command: 'android', description: 'Код входа на Android' },
    { command: 'android_off', description: 'Отключить Android' },
    { command: 'terms', description: 'Условия подписки' },
    { command: 'paysupport', description: 'Помощь с оплатой' },
    { command: 'privacy', description: 'Как мы храним данные' },
  ] }).catch(() => {});
  if (publicUrl) await tg(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: publicUrl } } }).catch(() => {});
  else console.log('Нет домена: Railway → Settings → Networking → Generate Domain, затем Redeploy');

  let offset = 0;
  for (;;) {
    try {
      const updates = await tg(env, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'pre_checkout_query', 'callback_query'] }, 65_000);
      if (!updates.ok) { console.log('getUpdates:', updates.description); await pause(5000); continue; }
      // Параллельно: ответ на pre_checkout_query должен уйти в течение 10 секунд.
      await Promise.all(updates.result.map(handle));
      for (const u of updates.result) offset = Math.max(offset, u.update_id + 1);
    } catch (err) { console.log('Telegram:', String(err.message)); await pause(5000); }
  }
}
if (env.BOT_TOKEN) startBot();
