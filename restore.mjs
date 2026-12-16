// Restore only with the server stopped; use a separate empty directory first.
import {copyFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createStore} from './store.js';
const [source,dest]=process.argv.slice(2);const key=process.env.ENCRYPTION_KEY;
if(!source||!dest||!key||existsSync(join(dest,'data.json')))throw Error('Usage: ENCRYPTION_KEY=... node restore.mjs backup.szv NEW_EMPTY_DIR');
mkdirSync(dest,{recursive:true,mode:0o700});copyFileSync(source,join(dest,'data.json'));const store=createStore(dest,key);if(!store.encrypted)throw Error('Not encrypted');console.log('Backup decrypted successfully; inspect before switching DATA_DIR.');
