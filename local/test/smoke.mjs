// Smoke test: starts the built server the way an app would and calls the tools.
// Memory and file tools run against a scratch folder. Laptop tools here are read-only.
// Not run here (they change something or load the model): models_stop, ollama_restart, app_open, path_open, local_ask.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scratch = mkdtempSync(path.join(os.tmpdir(), 'homebase-test-'));
const data = path.join(scratch, 'data');
const allowed = path.join(scratch, 'allowed');
const outside = path.join(scratch, 'outside');
mkdirSync(allowed);
mkdirSync(outside);

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
    if (ok) pass++;
    else fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${ok || !detail ? '' : ' | ' + String(detail).slice(0, 300)}`);
}

function start(profile, env = {}) {
    const child = spawn(process.execPath, [path.join(root, 'dist', 'index.js'), '--profile', profile], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    let id = 0;
    const waiting = new Map();
    child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            const msg = JSON.parse(line);
            if (msg.id !== undefined && waiting.has(msg.id)) {
                waiting.get(msg.id)(msg);
                waiting.delete(msg.id);
            }
        }
    });
    const send = (method, params) =>
        new Promise((resolve, reject) => {
            const myId = ++id;
            const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 120_000);
            waiting.set(myId, (m) => {
                clearTimeout(timer);
                resolve(m);
            });
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) + '\n');
        });
    const call = async (name, args = {}) => {
        const r = await send('tools/call', { name, arguments: args });
        if (r.error) return { text: JSON.stringify(r.error), isError: true };
        return { text: r.result.content?.map((c) => c.text).join('\n') ?? '', isError: r.result.isError === true };
    };
    const init = async () => {
        const r = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        return r;
    };
    const tools = async () => (await send('tools/list', {})).result.tools.map((t) => t.name).sort();
    return { child, init, tools, call, stop: () => child.kill() };
}

const scratchEnv = { HOMEBASE_DATA: data, HOMEBASE_ROOTS: allowed };

try {
    // ----- jan profile: the short list -----
    const jan = start('jan', scratchEnv);
    const ji = await jan.init();
    check('jan: server answers initialize', ji.result?.serverInfo?.name === 'homebase', JSON.stringify(ji));
    const jt = await jan.tools();
    console.log('     jan tools: ' + jt.join(', '));
    check('jan: has memory and status tools', ['memory_recall', 'memory_remember', 'laptop_status', 'models_stop', 'ollama_restart'].every((t) => jt.includes(t)));
    check('jan: no file, app or local-model tools', !jt.some((t) => t.startsWith('file_') || t.startsWith('local_') || t === 'app_open' || t === 'path_open'), jt.join(','));
    const jf = await jan.call('file_read', { path: path.join(allowed, 'x.txt') });
    check('jan: calling a hidden tool fails', jf.isError, jf.text);
    jan.stop();

    // ----- default profile is the short list -----
    const none = start('something-else', scratchEnv);
    await none.init();
    const nt = await none.tools();
    check('unknown profile gets the short list', nt.join() === jt.join());
    none.stop();

    // ----- claude profile -----
    const c = start('claude', scratchEnv);
    await c.init();
    const ct = await c.tools();
    console.log('     claude tools: ' + ct.join(', '));
    check('claude: full list', ['file_write', 'file_delete', 'app_open', 'path_open', 'local_ask', 'local_summarize_file'].every((t) => ct.includes(t)));

    // no network port
    const ports = execFileSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-NetTCPConnection -OwningProcess ${c.child.pid} -ErrorAction SilentlyContinue).Count; @(Get-NetUDPEndpoint -OwningProcess ${c.child.pid} -ErrorAction SilentlyContinue).Count`]).toString().trim().split(/\s+/);
    check('server opens no TCP or UDP port', ports.join() === '0,0', ports.join());

    check('claude: no local memory tools except memory_sync (hosted connector has them)', ct.filter((t) => t.startsWith('memory_')).join() === 'memory_sync', ct.join(','));
    check('claude has phone_model_rebuild, jan does not', ct.includes('phone_model_rebuild') && !jt.includes('phone_model_rebuild'));
    const ms = await c.call('memory_sync');
    check('claude: memory_sync is off without a sync key', ms.text.startsWith('Sync is off'), ms.text);

    // memory (jan profile only since stage 2a)
    const m = start('jan', scratchEnv);
    await m.init();
    let r = await m.call('memory_remember', { name: 'Test Fact', description: 'a test about pineapples', type: 'note', body: 'the owner likes pineapple on pizza (test).' });
    check('memory: remember', !r.isError, r.text);
    r = await m.call('memory_remember', { name: 'test fact', description: 'x', type: 'note', body: 'y' });
    check('memory: duplicate name refused', r.isError, r.text);
    r = await m.call('memory_recall', { query: 'pineapple' });
    check('memory: recall finds it', r.text.includes('pineapple on pizza'), r.text);
    r = await m.call('memory_recall', { query: 'zebra' });
    check('memory: recall of unknown word finds nothing', r.text.startsWith('No memory matches'), r.text);
    r = await m.call('memory_update', { name: 'test-fact', body: 'the owner prefers pepperoni (test).' });
    check('memory: update', !r.isError, r.text);
    r = await m.call('memory_list', {});
    check('memory: list', r.text.includes('test-fact [note]'), r.text);
    r = await m.call('memory_remember', { name: 'wifi', description: 'wifi', type: 'note', body: 'The wifi password is hunter2hunter2' });
    check('memory: password refused', r.isError && r.text.includes('Secrets'), r.text);
    r = await m.call('memory_remember', { name: 'bl', description: 'x', type: 'note', body: '111111-222222-333333-444444-555555-666666-777777-888888' });
    check('memory: recovery key refused', r.isError, r.text);
    r = await m.call('memory_remember', { name: '../../escape', description: 'x', type: 'note', body: 'y' });
    check('memory: odd name stays inside the memory folder', !r.isError && existsSync(path.join(data, 'memory', 'escape.md')), r.text);
    r = await m.call('memory_forget', { name: 'test-fact' });
    check('memory: forget moves to trash', !r.isError && !existsSync(path.join(data, 'memory', 'test-fact.md')) && readdirSync(path.join(data, 'trash')).length === 1, r.text);
    m.stop();

    // files
    const f1 = path.join(allowed, 'sub', 'a.txt');
    r = await c.call('file_write', { path: f1, content: 'hello' });
    check('files: write', !r.isError && existsSync(f1), r.text);
    r = await c.call('file_write', { path: f1, content: 'again' });
    check('files: no silent overwrite', r.isError, r.text);
    r = await c.call('file_read', { path: f1 });
    check('files: read', r.text === 'hello', r.text);
    r = await c.call('file_copy', { from: f1, to: path.join(allowed, 'b.txt') });
    check('files: copy', !r.isError && existsSync(path.join(allowed, 'b.txt')), r.text);
    r = await c.call('file_move', { from: path.join(allowed, 'b.txt'), to: path.join(allowed, 'c.txt') });
    check('files: move', !r.isError && existsSync(path.join(allowed, 'c.txt')) && !existsSync(path.join(allowed, 'b.txt')), r.text);
    r = await c.call('file_move', { from: path.join(allowed, 'c.txt'), to: f1 });
    check('files: move never replaces', r.isError, r.text);
    r = await c.call('file_list', { path: allowed });
    check('files: list', r.text.includes('[folder] sub') && r.text.includes('c.txt'), r.text);
    r = await c.call('file_write', { path: path.join(outside, 'x.txt'), content: 'no' });
    check('files: write outside refused', r.isError && !existsSync(path.join(outside, 'x.txt')), r.text);
    r = await c.call('file_write', { path: path.join(allowed, '..', 'outside', 'y.txt'), content: 'no' });
    check('files: dot-dot escape refused', r.isError && !existsSync(path.join(outside, 'y.txt')), r.text);
    r = await c.call('file_read', { path: 'C:\\Windows\\win.ini' });
    check('files: read outside refused', r.isError, r.text);
    r = await c.call('file_read', { path: f1 + ':stream' });
    check('files: stream path refused', r.isError, r.text);
    // a link inside the allowed folder that points outside
    try {
        execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(allowed, 'link'), outside], { stdio: 'ignore' });
        r = await c.call('file_write', { path: path.join(allowed, 'link', 'z.txt'), content: 'no' });
        check('files: link that leads outside refused', r.isError && !existsSync(path.join(outside, 'z.txt')), r.text);
    } catch (e) {
        check('files: link test could be set up', false, e.message);
    }
    r = await c.call('file_delete', { path: allowed });
    check('files: allowed folder itself cannot be deleted', r.isError, r.text);
    r = await c.call('file_delete', { path: path.join(allowed, 'c.txt') });
    check('files: delete goes to Recycle Bin', !r.isError && !existsSync(path.join(allowed, 'c.txt')), r.text);
    r = await c.call('path_open', { path: path.join(allowed, 'run.bat') });
    check('path_open: missing or script file refused', r.isError, r.text);
    r = await c.call('app_open', { name: 'cmd /c calc' });
    check('app_open: unknown name refused', r.isError, r.text);

    // laptop, read-only
    r = await c.call('laptop_status', {});
    console.log(r.text.split('\n').map((l) => '     ' + l).join('\n'));
    check('laptop_status', !r.isError && r.text.includes('RAM:') && r.text.includes('Disk C:') && r.text.includes('Power:'), r.text);
    r = await c.call('laptop_ports', {});
    check('laptop_ports', !r.isError && /\d+\t/.test(r.text), r.text);
    r = await c.call('laptop_startup', {});
    check('laptop_startup', !r.isError && r.text.length > 5, r.text);
    r = await c.call('laptop_tailscale_check', {});
    console.log('     ' + r.text);
    check('laptop_tailscale_check', !r.isError && (r.text.startsWith('OK') || r.text.startsWith('NOT OK') || r.text.startsWith('Tailscale did not')), r.text);
    r = await c.call('local_models', {});
    check('local_models', !r.isError, r.text);

    // log
    const logs = existsSync(path.join(data, 'log')) ? readdirSync(path.join(data, 'log')) : [];
    check('tool calls are logged', logs.length === 1);
    c.stop();

    // ----- real folders: the guard around homebase itself and the profile -----
    const real = start('claude', { HOMEBASE_DATA: data });
    await real.init();
    r = await real.call('file_list', { path: path.join(os.homedir(), 'dev', 'homebase') });
    check('real roots: homebase code is off limits', r.isError, r.text);
    r = await real.call('file_read', { path: path.join(os.homedir(), '.claude.json') });
    check('real roots: profile files outside the four folders refused', r.isError, r.text);
    r = await real.call('file_list', {});
    check('real roots: the four folders', ['Documents', 'Downloads', 'Desktop', 'dev'].every((d) => r.text.includes(d)), r.text);
    real.stop();
} catch (e) {
    check('test run finished without a crash', false, e.stack);
} finally {
    await new Promise((r) => setTimeout(r, 500));
    rmSync(scratch, { recursive: true, force: true });
}
console.log(`\nSMOKE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
