// Мастер установки: node setup.mjs
// Делает всё по шагам: вход в Cloudflare, хранилище, деплой, секреты, кнопка меню в боте.
// Ключи вводятся в этом окне и уходят только в Cloudflare и в Telegram.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import readline from 'node:readline';

const run = (args, input) => spawnSync('npx', ['wrangler', ...args], {
  shell: true, encoding: true, input, stdio: [input ? 'pipe' : 'inherit', 'pipe', 'inherit'],
});
const show = r => { process.stdout.write(r.stdout || ''); return r.stdout || ''; };

const ask = (q, hide) => new Promise(res => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (hide) rl._writeToOutput = s => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, a => { rl.close(); if (hide) console.log(); res(a.trim()); });
});
const need = (v, name) => { if (!v) { console.log(`Нужно значение: ${name}. Запусти скрипт ещё раз.`); process.exit(1); } return v; };

console.log('\n1/5 Вход в Cloudflare (откроется браузер)');
if (spawnSync('npx', ['wrangler', 'login'], { shell: true, stdio: 'inherit' }).status) process.exit(1);

console.log('\n2/5 Хранилище для лимитов и напоминаний');
let toml = readFileSync('wrangler.toml', 'utf8');
if (toml.includes('ВСТАВЬ_ID_ИЗ_ШАГА_3')) {
  const out = show(run(['kv', 'namespace', 'create', 'LIMITS']));
  const id = out.match(/"?id"?\s*[=:]\s*"([0-9a-f]{32})"/)?.[1];
  need(id, 'id хранилища (не нашёл в ответе wrangler)');
  writeFileSync('wrangler.toml', toml.replace('ВСТАВЬ_ID_ИЗ_ШАГА_3', id));
} else console.log('Уже настроено.');

console.log('\n3/5 Публикация');
const out = show(run(['deploy']));
const url = out.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
need(url, 'адрес воркера (не нашёл в ответе wrangler)');

console.log('\n4/5 Секреты');
console.log('Токен бота: @BotFather → /mybots → бот → API Token.');
const token = need(await ask('BOT_TOKEN: ', true), 'BOT_TOKEN');
console.log('Ключ ИИ: console.anthropic.com → API keys (или ключ другого OpenAI-совместимого сервиса).');
const key = need(await ask('AI_KEY: ', true), 'AI_KEY');
const aiUrl = (await ask('AI_URL [https://api.anthropic.com/v1/chat/completions]: ')) || 'https://api.anthropic.com/v1/chat/completions';
const model = (await ask('AI_MODEL [claude-sonnet-5-5]: ')) || 'claude-sonnet-5-5';
for (const [n, v] of [['BOT_TOKEN', token], ['AI_KEY', key], ['AI_URL', aiUrl], ['AI_MODEL', model]]) {
  const r = run(['secret', 'put', n], v + '\n');
  console.log(r.status ? `Не получилось: ${n}` : `Сохранён: ${n}`);
  if (r.status) process.exit(1);
}

console.log('\n5/5 Кнопка меню в боте');
const tg = await fetch(`https://api.telegram.org/bot${token}/setChatMenuButton`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ menu_button: { type: 'web_app', text: 'Созвездие', web_app: { url } } }),
}).then(r => r.json()).catch(() => ({}));
console.log(tg.ok ? 'Кнопка установлена.' : `Не получилось поставить кнопку. Сделай вручную в @BotFather: Menu Button → ${url}`);

console.log(`\nГотово. Адрес: ${url}\nОткрой бота в Telegram, нажми /start и кнопку «Созвездие».`);
