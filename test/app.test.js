import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import app from '../app.js';
import { createStore } from '../store.js';

const token = '123:test';
const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: '{"id":7}' };
const check = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
const secret = createHmac('sha256', 'WebAppData').update(token).digest();
const initData = new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();

test('ИИ: проверка пользователя, формат запроса и лимит', async () => {
  let sent;
  globalThis.fetch = async (url, options) => {
    sent = { url, ...options };
    return Response.json({ choices: [{ message: { content: '<think>{x}</think>{"message":"ok"}' } }] });
  };
  const env = { BOT_TOKEN: token, API_KEY: 'k', AI_URL: 'https://ai.test', AI_MODEL: 'm', DAILY_LIMIT: '1',
    LIMITS: createStore(mkdtempSync(join(tmpdir(), 's-'))) };
  const call = data => app.fetch(new Request('https://x/api/mentor', { method: 'POST',
    body: JSON.stringify({ initData: data, turns: [{ role: 'user', content: 'hi' }] }) }), env);

  const ok = await call(initData);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).text, '{"message":"ok"}');
  assert.equal(sent.headers.authorization, 'Bearer k');
  assert.equal(JSON.parse(sent.body).model, 'm');
  assert.equal((await call(initData)).status, 429);
  assert.equal((await call(initData + 'x')).status, 401);
});
