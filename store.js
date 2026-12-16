// Хранилище в одном файле. Данные шифруются AES-256-GCM, ключ берётся из ENCRYPTION_KEY.
// Рассчитано на один экземпляр сервера.
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const MAGIC = Buffer.from('SZV1');

export function createStore(dir, secret = '') {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'data.json');
  const key = secret ? scryptSync(secret, 'sozvezdie-store-v1', 32) : null;

  let data = {};
  let raw = null;
  try { raw = readFileSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (raw) {
    if (raw.subarray(0, 4).equals(MAGIC)) {
      if (!key) throw new Error('Файл данных зашифрован, а ENCRYPTION_KEY не задан.');
      try {
        const d = createDecipheriv('aes-256-gcm', key, raw.subarray(4, 16));
        d.setAuthTag(raw.subarray(16, 32));
        data = JSON.parse(Buffer.concat([d.update(raw.subarray(32)), d.final()]).toString('utf8'));
      } catch {
        // Не затираем данные: лучше не запуститься, чем начать с пустого файла.
        throw new Error('ENCRYPTION_KEY не подходит к файлу данных. Верни прежний ключ.');
      }
    } else {
      data = JSON.parse(raw.toString('utf8')); // старый открытый файл, при сохранении зашифруется
    }
  }

  const serialize = () => {
    const json = Buffer.from(JSON.stringify(data));
    if (!key) return json;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(json), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
  };

  let dirty = false, timer = null;
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!dirty) return;
    writeFileSync(file + '.tmp', serialize(), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    dirty = false;
  };
  const save = () => { dirty = true; timer ||= setTimeout(flush, 300); };
  const alive = k => data[k] && (!data[k].exp || data[k].exp > Date.now());
  const sweep = () => { for (const x of Object.keys(data)) if (!alive(x)) delete data[x]; };
  setInterval(() => { sweep(); save(); }, 3_600_000).unref();

  return {
    transaction(fn) {
      const previous = data;
      data = { ...data };
      const tx = { get: k => alive(k) ? data[k].v : null, put: (k,v,ttl) => { data[k] = {v, exp:ttl?Date.now()+ttl*1000:0}; } };
      try { const result = fn(tx); dirty = true; flush(); return result; }
      catch (err) { data = previous; dirty = true; throw err; }
    },
    backup() {
      if(!key)throw new Error('Encryption required');
      const folder=join(dir,'backups');mkdirSync(folder,{recursive:true,mode:0o700});
      const name=new Date().toISOString().replace(/[:.]/g,'-')+'.szv';
      const target=join(folder,name);writeFileSync(target+'.tmp',serialize(),{mode:0o600});const check=readFileSync(target+'.tmp');const d=createDecipheriv('aes-256-gcm',key,check.subarray(4,16));d.setAuthTag(check.subarray(16,32));JSON.parse(Buffer.concat([d.update(check.subarray(32)),d.final()]));renameSync(target+'.tmp',target);
      for(const old of readdirSync(folder).filter(x=>x.endsWith('.szv')).sort().slice(0,-7))unlinkSync(join(folder,old));
      return target;
    },
    encrypted: Boolean(key),
    flush,
    async get(k) { return alive(k) ? data[k].v : null; },
    async put(k, v, { expirationTtl } = {}) {
      data[k] = { v, exp: expirationTtl ? Date.now() + expirationTtl * 1000 : 0 };
      save();
    },
    // Чтение и запись за один шаг, чтобы параллельные запросы не затирали друг друга.
    // fn получает строку или null, возвращает новую строку, null (удалить) или undefined (не менять).
    async update(k, fn, { expirationTtl } = {}) {
      const cur = alive(k) ? data[k].v : null;
      const next = fn(cur);
      if (next === undefined) return cur;
      if (next === null) delete data[k];
      else data[k] = { v: next, exp: expirationTtl ? Date.now() + expirationTtl * 1000 : 0 };
      save();
      return next;
    },
    async delete(k) { delete data[k]; save(); },
    async list({ prefix }) {
      return { keys: Object.keys(data).filter(k => k.startsWith(prefix) && alive(k)).map(name => ({ name })), list_complete: true };
    },
  };
}
