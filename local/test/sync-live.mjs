// Live sync test. Uses two scratch data folders as two pretend laptops (A and B) and the real hosted memory.
// It only creates entries whose names start with "zz-sync-" and forgets them again. Real memory files are not touched.
// Needs the real sync key file. Run: node test/sync-live.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const keyFile = path.join(os.homedir(), 'homebase-data', 'sync.key');
if (!existsSync(keyFile)) { console.log('No sync key on this laptop. Nothing to test.'); process.exit(1); }
const scratch = mkdtempSync(path.join(os.tmpdir(), 'homebase-sync-'));
const A = path.join(scratch, 'a');
const B = path.join(scratch, 'b');
const tag = Date.now().toString(36);
const N = (s) => `zz-sync-${s}-${tag}`;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${ok || !detail ? '' : ' | ' + String(detail).slice(0, 300)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(profile, data, extra = {}) {
    const child = spawn(process.execPath, [path.join(root, 'dist', 'index.js'), '--profile', profile], { env: { ...process.env, HOMEBASE_DATA: data, HOMEBASE_SYNC_KEYFILE: keyFile, ...extra }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '', id = 0;
    const waiting = new Map();
    child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            const msg = JSON.parse(line);
            if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
        }
    });
    const send = (method, params) => new Promise((resolve, reject) => {
        const myId = ++id;
        const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 60_000);
        waiting.set(myId, (m) => { clearTimeout(timer); resolve(m); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
    });
    const call = async (name, args = {}) => {
        const r = await send('tools/call', { name, arguments: args });
        if (r.error) return { text: JSON.stringify(r.error), isError: true };
        return { text: r.result.content?.map((c) => c.text).join('\n') ?? '', isError: r.result.isError === true };
    };
    const init = async () => { await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sync-test', version: '0' } }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); };
    return { call, init, stop: () => child.kill() };
}
const files = (d) => (existsSync(path.join(d, 'memory')) ? readdirSync(path.join(d, 'memory')).filter((f) => f.endsWith('.md')) : []);

const a = start('jan', A), b = start('jan', B);
try {
    await a.init(); await b.init();

    // first sync pulls the hosted memories into an empty laptop
    let r = await a.call('memory_list');
    const hostedCount = files(A).length;
    check('first sync fills an empty laptop from the hosted copy', hostedCount >= 9 && r.text.includes('working-style'), `${hostedCount} files`);
    check('sync state file written, key not copied into the data folder', existsSync(path.join(A, 'sync-state.json')) && !existsSync(path.join(A, 'sync.key')));

    // laptop A -> hosted -> laptop B
    r = await a.call('memory_remember', { name: N('a'), description: 'sync test entry', type: 'note', body: 'First text from laptop A.' });
    check('A: remember', !r.isError, r.text);
    r = await b.call('memory_recall', { query: N('a') });
    check('B sees what A saved', r.text.includes('First text from laptop A.'), r.text);
    check('B: the entry keeps its source label', readFileSync(path.join(B, 'memory', `${N('a')}.md`), 'utf8').includes('source: jan'));

    // B changes it -> A sees the change
    await sleep(1100);
    r = await b.call('memory_update', { name: N('a'), body: 'Second text from laptop B.' });
    check('B: update', !r.isError, r.text);
    r = await a.call('memory_recall', { query: N('a') });
    check('A sees the change made on B (newest edit wins)', r.text.includes('Second text from laptop B.') && !r.text.includes('First text'), r.text);

    // B forgets -> A moves its file to trash
    await sleep(1100);
    r = await b.call('memory_forget', { name: N('a') });
    check('B: forget', !r.isError, r.text);
    r = await a.call('memory_list');
    check('A: forgotten entry is gone from the list', !r.text.includes(N('a')), r.text);
    check('A: forgotten entry is in the trash folder, not deleted', existsSync(path.join(A, 'trash')) && readdirSync(path.join(A, 'trash')).some((f) => f.startsWith(N('a'))));

    // laptop-only memory never leaves
    writeFileSync(path.join(A, 'memory', `${N('local')}.md`), `---\nname: ${N('local')}\ndescription: stays on the laptop\ntype: note\ncreated: 2026-12-06\nupdated: 2026-12-06\nsource: test\nlocal: true\n---\n\nThis text must never be uploaded.\n`);
    await a.call('memory_list');
    r = await b.call('memory_list');
    check('laptop-only memory does not reach the hosted copy', !r.text.includes(N('local')), r.text);
    r = await a.call('memory_recall', { query: N('local') });
    check('laptop-only memory still works on its own laptop', r.text.includes('must never be uploaded'), r.text);

    // a secret that got into a file by hand is refused by the hosted copy
    writeFileSync(path.join(A, 'memory', `${N('secret')}.md`), `---\nname: ${N('secret')}\ndescription: bad\ntype: note\ncreated: 2026-12-06\nupdated: 2026-12-06\nsource: test\n---\n\nThe wifi password is hunter2hunter2\n`);
    await a.call('memory_list');
    r = await b.call('memory_list');
    check('hosted copy refuses a pushed secret', !r.text.includes(N('secret')), r.text);
    rmSync(path.join(A, 'memory', `${N('secret')}.md`));

    // offline: the tool still works, and catches up later
    const off = start('jan', A, { HOMEBASE_SYNC_URL: 'https://127.0.0.1:9/sync' });
    await off.init();
    r = await off.call('memory_remember', { name: N('off'), description: 'saved while offline', type: 'note', body: 'Saved with no network.' });
    check('offline: remember still works and says it is not synced', !r.isError && r.text.includes('Not synced'), r.text);
    off.stop();
    r = await b.call('memory_list');
    check('offline: entry has not reached B yet', !r.text.includes(N('off')), r.text);
    await a.call('memory_list');
    r = await b.call('memory_recall', { query: N('off') });
    check('offline: entry reaches B after A is back online', r.text.includes('Saved with no network.'), r.text);
    r = await a.call('memory_forget', { name: N('off') });
    check('cleanup: forget the offline entry', !r.isError, r.text);
    r = await b.call('memory_list');
    check('cleanup: B no longer lists any test entry', !r.text.includes('zz-sync-'), r.text);

    // wrong key is refused
    const badKey = path.join(scratch, 'bad.key');
    writeFileSync(badKey, 'not-a-dpapi-blob');
    const bad = start('claude', path.join(scratch, 'c'), { HOMEBASE_SYNC_KEYFILE: badKey });
    await bad.init();
    r = await bad.call('memory_sync');
    check('unreadable key: sync reports an error and uploads nothing', r.text.startsWith('Sync error'), r.text);
    bad.stop();

    // manual sync tool for Claude
    const c = start('claude', A);
    await c.init();
    r = await c.call('memory_sync');
    check('claude: memory_sync reports', r.text.startsWith('Synced with the hosted memory'), r.text);
    c.stop();
} finally {
    a.stop(); b.stop();
    await sleep(300);
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log(`\nSYNC: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
