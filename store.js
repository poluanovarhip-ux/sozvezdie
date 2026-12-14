// Маленькое хранилище в JSON-файле: лимиты и напоминания. Рассчитано на один экземпляр сервера.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'data.json');
  let data = {};
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(data)); renameSync(file + '.tmp', file); };
  const alive = k => data[k] && (!data[k].exp || data[k].exp > Date.now());
  return {
    async get(k) { return alive(k) ? data[k].v : null; },
    async put(k, v, { expirationTtl } = {}) {
      data[k] = { v, exp: expirationTtl ? Date.now() + expirationTtl * 1000 : 0 };
      for (const x of Object.keys(data)) if (!alive(x)) delete data[x];
      save();
    },
    async delete(k) { delete data[k]; save(); },
    async list({ prefix }) {
      return { keys: Object.keys(data).filter(k => k.startsWith(prefix) && alive(k)).map(name => ({ name })), list_complete: true };
    },
  };
}
