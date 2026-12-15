import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import app from '../app.js';
import { createStore } from '../store.js';
import { handleUpdate } from '../payments.js';

const token = '123:test';
const sign = id => {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id }) };
  const check = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
};
const dir = () => mkdtempSync(join(tmpdir(), 's-'));
const mkEnv = (extra = {}) => ({ BOT_TOKEN: token, API_KEY: 'k', AI_URL: 'https://ai.test', AI_MODEL: 'm',
  FREE_LIMIT: '2', PRO_LIMIT: '4', PRICE_STARS: '150', ADMIN_ID: '1', LIMITS: createStore(dir(), 'secret-key-for-tests'), ...extra });
const post = (env, path, body) => app.fetch(new Request('https://x' + path, { method: 'POST', body: JSON.stringify(body) }), env);

let calls;
const mockFetch = () => {
  calls = [];
  globalThis.fetch = async (url, o) => {
    const u = String(url);
    if (u.startsWith('https://ai.test')) return Response.json({ choices: [{ message: { content: '<think>{x}</think>{"message":"ok"}' } }] });
    calls.push({ method: u.split('/').pop(), body: o?.body instanceof FormData ? 'form' : JSON.parse(o?.body || '{}') });
    if (u.endsWith('createInvoiceLink')) return Response.json({ ok: true, result: 'https://t.me/$inv' });
    return Response.json({ ok: true, result: true });
  };
};
const pay = (uid, charge, payload = `sub1:${uid}`, extra = {}) => ({ message: { chat: { id: uid, type: 'private' }, from: { id: uid },
  successful_payment: { currency: 'XTR', total_amount: 150, invoice_payload: payload, telegram_payment_charge_id: charge, ...extra } } });

test('ИИ: подпись, формат запроса, лимит бесплатного и подписчика', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  const ask = d => post(env, '/api/mentor', { initData: d, turns: [{ role: 'user', content: 'hi' }] });
  const ok = await ask(id);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).text, '{"message":"ok"}');
  assert.equal((await ask(sign(7))).status, 200);
  assert.equal((await ask(id)).status, 402);                 // бесплатный лимит
  assert.equal((await ask(id + 'x')).status, 401);           // подделка
  await handleUpdate(env, pay(7, 'c1'), 'https://x');
  assert.equal((await ask(id)).status, 200);                 // подписка: лимит больше
  const st = await (await post(env, '/api/sub', { initData: id })).json();
  assert.equal(st.pro, true); assert.equal(st.limit, 4); assert.equal(st.left, 1);
});

test('платежи: проверка счёта, повтор, чужой payload', async () => {
  mockFetch();
  const env = mkEnv();
  await handleUpdate(env, { pre_checkout_query: { id: 'q1', from: { id: 7 }, currency: 'XTR', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, true);
  await handleUpdate(env, { pre_checkout_query: { id: 'q2', from: { id: 8 }, currency: 'XTR', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, false);
  await handleUpdate(env, { pre_checkout_query: { id: 'q3', from: { id: 7 }, currency: 'USD', invoice_payload: 'sub1:7' } });
  assert.equal(calls.at(-1).body.ok, false);

  await handleUpdate(env, pay(7, 'dup'), 'https://x');
  const first = JSON.parse(await env.LIMITS.get('sub:7')).until;
  await handleUpdate(env, pay(7, 'dup'), 'https://x');       // та же доставка ещё раз
  assert.equal(JSON.parse(await env.LIMITS.get('sub:7')).until, first);
  await handleUpdate(env, pay(9, 'bad', 'sub1:7'), 'https://x'); // чужой payload
  assert.equal(await env.LIMITS.get('sub:9'), null);
  await handleUpdate(env, pay(7, 'renew'), 'https://x');     // продление добавляет период
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > first + 29 * 86400_000);
});

test('счёт: ссылка, повторная покупка закрыта', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  const r = await post(env, '/api/sub', { initData: id, action: 'invoice' });
  const j = await r.json();
  assert.equal(j.link, 'https://t.me/$inv');
  const inv = calls.find(c => c.method === 'createInvoiceLink').body;
  assert.equal(inv.currency, 'XTR'); assert.equal(inv.subscription_period, 2592000);
  assert.equal(inv.prices[0].amount, 150); assert.equal(inv.payload, 'sub1:7');
  await handleUpdate(env, pay(7, 'c2'), 'https://x');
  assert.equal((await post(env, '/api/sub', { initData: id, action: 'invoice' })).status, 409);
});

test('команды владельца доступны только ему', async () => {
  mockFetch();
  const env = mkEnv();
  const cmd = (from, text) => ({ message: { chat: { id: from, type: 'private' }, from: { id: from }, text } });
  await handleUpdate(env, cmd(5, '/grant 5 30'), 'https://x');
  assert.equal(await env.LIMITS.get('sub:5'), null);
  await handleUpdate(env, cmd(1, '/grant 5 30'), 'https://x');
  assert.ok(JSON.parse(await env.LIMITS.get('sub:5')).until > Date.now());
  await handleUpdate(env, pay(7, 'r1'), 'https://x');
  await handleUpdate(env, cmd(6, '/refund r1'), 'https://x');
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > Date.now());
  await handleUpdate(env, cmd(1, '/refund r1'), 'https://x');
  assert.ok(calls.some(c => c.method === 'refundStarPayment'));
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until <= Date.now());
});

test('данные: сохранение, выгрузка, удаление не трогает подписку', async () => {
  mockFetch();
  const env = mkEnv(), id = sign(7);
  await handleUpdate(env, pay(7, 'c3'), 'https://x');
  const s1 = await (await post(env, '/api/state', { initData: id, rev: 0, data: '{"done":{}}' })).json();
  assert.ok(s1.rev > 0);
  assert.equal((await post(env, '/api/export', { initData: id })).status, 200);
  assert.notEqual((await post(env, '/api/erase', { initData: id })).status, 200); // без confirm нельзя
  assert.equal((await post(env, '/api/erase', { initData: id, confirm: true })).status, 200);
  assert.equal((await post(env, '/api/export', { initData: id })).status, 404);
  assert.ok(JSON.parse(await env.LIMITS.get('sub:7')).until > Date.now());
});

test('хранилище: шифрование, неверный ключ, миграция', async () => {
  const d = dir(), s = createStore(d, 'secret-key-for-tests');
  await s.put('k', 'очень секретное значение'); await s.flush();
  const raw = readFileSync(join(d, 'data.json'));
  assert.ok(!raw.toString('latin1').includes('секрет') && !raw.includes(Buffer.from('очень секретное')));
  assert.equal(await createStore(d, 'secret-key-for-tests').get('k'), 'очень секретное значение');
  assert.throws(() => createStore(d, 'wrong-key-wrong-key'));
  assert.throws(() => createStore(d));
  const d2 = dir();
  writeFileSync(join(d2, 'data.json'), JSON.stringify({ k: { v: 'old' } }));
  const m = createStore(d2, 'secret-key-for-tests');
  assert.equal(await m.get('k'), 'old'); await m.put('z', '1'); await m.flush();
  assert.ok(!readFileSync(join(d2, 'data.json')).toString('latin1').includes('old'));
});
