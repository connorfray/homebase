// Sync between the memory files on this laptop (the mirror) and the hosted copy in Cloudflare D1 (the master).
// The laptop always calls out over HTTPS. Nothing listens here. Newest edit wins. Nothing is hard-deleted.
// Sync is on only when homebase-data\sync.key exists. Rename or delete that file to switch sync off.
// A memory file with "local: true" in its header never leaves this machine.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { type Memory, commitData, parse, serialize } from './memory.js';
import { DATA, MEMORY_DIR, TRASH_DIR, exists, ps } from './util.js';

const SYNC_URL = process.env.HOMEBASE_SYNC_URL ?? 'https://homebase-memory.YOUR-SUBDOMAIN.workers.dev/sync';
const KEY_FILE = process.env.HOMEBASE_SYNC_KEYFILE ?? path.join(DATA, 'sync.key');
const STATE_FILE = path.join(DATA, 'sync-state.json');

export interface SyncResult {
    state: 'off' | 'offline' | 'error' | 'ok';
    text: string;
}

interface ServerRow {
    name: string;
    description: string;
    type: string;
    body: string;
    source: string;
    created: string;
    updated: string;
    changed_at: string;
    deleted: number;
}

let keyCache: string | undefined;

// The key file is encrypted for this Windows account (DPAPI). The key is kept in memory only and never logged.
async function readKey(): Promise<string | undefined> {
    if (keyCache) return keyCache;
    if (process.env.HOMEBASE_SYNC === 'off' || !(await exists(KEY_FILE))) return undefined;
    const r = await ps(
        "$s = Get-Content -LiteralPath $env:HB_KEYFILE | ConvertTo-SecureString; [System.Net.NetworkCredential]::new('', $s).Password",
        { HB_KEYFILE: KEY_FILE },
        15_000
    );
    const k = r.stdout.trim();
    if (r.code !== 0 || k.length < 32) throw new Error('The sync key file could not be read.');
    keyCache = k;
    return k;
}

async function readState(): Promise<Record<string, string>> {
    try {
        const s = JSON.parse(await fs.readFile(STATE_FILE, 'utf8')) as { synced?: Record<string, string> };
        return s.synced ?? {};
    } catch {
        return {};
    }
}

async function doSync(): Promise<SyncResult> {
    let key: string | undefined;
    try {
        key = await readKey();
    } catch (e) {
        return { state: 'error', text: `Sync error: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!key) return { state: 'off', text: 'Sync is off (no sync key on this laptop).' };

    // What is on the laptop now. The file name is the memory name. The file time is its "last changed" time.
    const local = new Map<string, { m: Memory; changedAt: string; file: string }>();
    if (await exists(MEMORY_DIR)) {
        for (const f of await fs.readdir(MEMORY_DIR)) {
            if (!f.endsWith('.md')) continue;
            const file = path.join(MEMORY_DIR, f);
            const name = f.slice(0, -3);
            const m = parse(await fs.readFile(file, 'utf8'), name);
            m.name = name;
            local.set(name, { m, changedAt: (await fs.stat(file)).mtime.toISOString(), file });
        }
    }
    const state = await readState();
    const nowIso = new Date().toISOString();

    const push: Record<string, unknown>[] = [];
    for (const [name, l] of local) {
        if (l.m.local === 'true') {
            // Marked laptop only after it was uploaded: take it off the hosted copy, text included.
            if (state[name]) push.push({ name, deleted: 1, purge: true, changed_at: nowIso });
            continue;
        }
        if (state[name] !== l.changedAt) {
            push.push({ name, description: l.m.description, type: l.m.type, body: l.m.body, source: l.m.source, created: l.m.created, updated: l.m.updated, changed_at: l.changedAt, deleted: 0 });
        }
    }
    // Synced before and gone now: it was forgotten on the laptop.
    for (const name of Object.keys(state)) if (!local.has(name)) push.push({ name, deleted: 1, changed_at: nowIso });

    let data: { rows: ServerRow[]; refused: string[]; accepted: number };
    try {
        const res = await fetch(SYNC_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ push }),
            signal: AbortSignal.timeout(8_000),
            redirect: 'error',
        });
        if (res.status === 401) return { state: 'error', text: 'Sync error: the hosted memory refused this laptop\'s key.' };
        if (!res.ok) return { state: 'error', text: `Sync error: the hosted memory answered ${res.status}.` };
        data = (await res.json()) as typeof data;
        if (!Array.isArray(data.rows)) return { state: 'error', text: 'Sync error: unexpected answer from the hosted memory.' };
    } catch {
        return { state: 'offline', text: 'Not synced: the hosted memory could not be reached. Working from the laptop copy.' };
    }

    const next: Record<string, string> = {};
    const pulled: string[] = [];
    const trashed: string[] = [];
    const refused = new Set(data.refused ?? []);
    await fs.mkdir(MEMORY_DIR, { recursive: true });
    for (const s of data.rows) {
        if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.name) || s.name.length > 60) continue; // never let a row name become a path
        const l = local.get(s.name);
        if (l?.m.local === 'true') continue;
        const file = path.join(MEMORY_DIR, `${s.name}.md`);
        if (s.deleted) {
            if (l && l.changedAt <= s.changed_at) {
                await fs.mkdir(TRASH_DIR, { recursive: true });
                await fs.rename(file, path.join(TRASH_DIR, `${s.name}--${new Date().toISOString().replace(/[:.]/g, '-')}.md`));
                trashed.push(s.name);
            }
            continue;
        }
        if (!l || l.changedAt < s.changed_at) {
            if (!l && state[s.name] && state[s.name]! >= s.changed_at) continue; // forgotten here, tombstone is on its way
            await fs.writeFile(file, serialize({ name: s.name, description: s.description, type: s.type, created: s.created, updated: s.updated, source: s.source, local: '', body: s.body }));
            const t = new Date(s.changed_at);
            await fs.utimes(file, t, t);
            next[s.name] = s.changed_at;
            pulled.push(s.name);
        } else if (l.changedAt === s.changed_at) {
            next[s.name] = s.changed_at;
        } else if (!refused.has(s.name)) {
            // The hosted copy took our text but trimmed the time (clock ahead). Adopt its time so we stop resending.
            const t = new Date(s.changed_at);
            await fs.utimes(file, t, t);
            next[s.name] = s.changed_at;
        }
    }
    await fs.writeFile(STATE_FILE, JSON.stringify({ synced: next, at: nowIso }, null, 2));
    if (pulled.length || trashed.length) await commitData('sync with hosted memory');

    const parts = [`sent ${push.length}`, `received ${pulled.length}`];
    if (trashed.length) parts.push(`moved to trash ${trashed.length}`);
    if (refused.size) parts.push(`refused by the hosted copy: ${[...refused].join(', ')}`);
    return { state: 'ok', text: `Synced with the hosted memory (${parts.join(', ')}). ${Object.keys(next).length} memories match.` };
}

// One sync at a time.
let chain: Promise<unknown> = Promise.resolve();
export function syncNow(): Promise<SyncResult> {
    const p = chain.then(doSync, doSync);
    chain = p.catch(() => undefined);
    return p.catch((e) => ({ state: 'error' as const, text: `Sync error: ${e instanceof Error ? e.message : String(e)}` }));
}
