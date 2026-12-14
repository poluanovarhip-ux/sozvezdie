// Запуск на Railway (и где угодно, где есть Node): node server.js
// Оборачивает worker.js: статика из public/, хранилище в JSON-файле, напоминания по таймеру.
import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker, { remind } from './worker.js';

try { process.loadEnvFile(); } catch {} // локально читает .env, на Railway берёт Variables

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUB = join(ROOT, 'public');
const DIR = process.env.DATA_DIR || join(ROOT, 'data'), FILE = join(DIR, 'store.json');

// Хранилище с тем же интерфейсом, что у Cloudflare KV
let db = {}, t;
try { db = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
const alive = k => db[k] && (!db[k].e || db[k].e > Date.now());
const flush = () => { clearTimeout(t); t = setTimeout(async () => {
  try {
    for (const k in db) if (!alive(k)) delete db[k];
    await mkdir(DIR, { recursive: true });
    await writeFile(FILE + '.tmp', JSON.stringify(db));
    await rename(FILE + '.tmp', FILE);
  } catch (e) { console.log('save failed', String(e)); }
}, 500); };
const LIMITS = {
  async get(k) { return alive(k) ? db[k].v : null; },
  async put(k, v, o) { db[k] = { v: String(v), e: o?.expirationTtl ? Date.now() + o.expirationTtl * 1000 : 0 }; flush(); },
  async delete(k) { delete db[k]; flush(); },
  async list({ prefix = '' } = {}) { return { keys: Object.keys(db).filter(k => k.startsWith(prefix) && alive(k)).map(name => ({ name })), list_complete: true }; },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const ASSETS = { async fetch(req) {
  let p = decodeURIComponent(new URL(req.url).pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = normalize(join(PUB, p));
  if (!f.startsWith(PUB)) return new Response(null, { status: 403 });
  try { return new Response(await readFile(f), { headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream' } }); }
  catch { return new Response(null, { status: 404 }); }
} };

const env = { ...process.env, LIMITS, ASSETS };
const PORT = Number(process.env.PORT) || 3000;

createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const get = ['GET', 'HEAD'].includes(req.method);
    const r = new Request(`https://${req.headers.host}${req.url}`, {
      method: req.method, headers: { 'content-type': req.headers['content-type'] || '' }, body: get ? undefined : Buffer.concat(chunks),
    });
    const out = await worker.fetch(r, env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (e) { console.log(e); res.writeHead(500).end(); }
}).listen(PORT, '0.0.0.0', () => console.log('listening on', PORT));

// Напоминания: проверка раз в 15 минут (на Cloudflare это делал cron)
setInterval(() => remind(env).catch(e => console.log(String(e))), 15 * 60 * 1000);

// Кнопка меню в боте ставится сама, когда известен публичный адрес
const url = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN && `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`);
if (process.env.BOT_TOKEN && url) {
  fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/setChatMenuButton`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ menu_button: { type: 'web_app', text: 'Созвездие', web_app: { url } } }),
  }).then(r => r.json()).then(j => console.log('menu button', j.ok ? 'ok' : JSON.stringify(j))).catch(e => console.log(String(e)));
}
