// Memory: one fact per plain text file in homebase-data\memory. The owner can read and edit the files themselves.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import { syncNow } from './sync.js';
import { type AddTool, DATA, MEMORY_DIR, PROFILE, TRASH_DIR, exists, run } from './util.js';

// Claude uses the hosted memory connector, so only the jan profile gets the local memory tools.
// To give them back to Claude, add 'claude' here and rebuild.
const LOCAL_MEMORY: ('claude' | 'jan')[] = ['jan'];

const TYPES = ['user', 'preference', 'project', 'machine', 'reference', 'note'] as const;

export interface Memory {
    name: string;
    description: string;
    type: string;
    created: string;
    updated: string;
    source: string;
    // 'true' keeps this memory on the laptop only. It is never sent to the hosted copy.
    local: string;
    body: string;
}

// Things that must never be stored. The check is a net, not a guarantee.
const SECRET_PATTERNS: [RegExp, string][] = [
    [/(\d{6}-){7}\d{6}/, 'a BitLocker recovery key'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\b(sk|pk|rk)-[A-Za-z0-9_-]{20,}/, 'an API key'],
    [/\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/, 'a GitHub token'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'a cloud access key'],
    [/\btskey-[A-Za-z0-9-]{10,}/, 'a Tailscale key'],
    [/\b(pass(word|code|phrase)?|pwd|pin|secret|token|api[ _-]?key|recovery[ _-]?(key|code))\b\s*(is|[:=])\s*\S{4,}/i, 'a password, PIN, key or recovery code'],
];

export function secretFound(text: string): string | undefined {
    for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
    return undefined;
}

function slug(name: string): string {
    const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!s) throw new Error('The name needs at least one letter or digit.');
    return s;
}

const fileOf = (name: string) => path.join(MEMORY_DIR, `${slug(name)}.md`);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export function serialize(m: Memory): string {
    return `---\nname: ${m.name}\ndescription: ${oneLine(m.description)}\ntype: ${m.type}\ncreated: ${m.created}\nupdated: ${m.updated}\nsource: ${m.source}\n${m.local === 'true' ? 'local: true\n' : ''}---\n\n${m.body.trim()}\n`;
}

export function parse(text: string, fallbackName: string): Memory {
    const m: Memory = { name: fallbackName, description: '', type: 'note', created: '', updated: '', source: '', local: '', body: text };
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!match) return m;
    for (const line of match[1]!.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const key = line.slice(0, i).trim();
        const value = line.slice(i + 1).trim();
        if (key in m && key !== 'body') (m as unknown as Record<string, string>)[key] = value;
    }
    m.body = match[2]!.trim();
    return m;
}

async function loadAll(): Promise<Memory[]> {
    if (!(await exists(MEMORY_DIR))) return [];
    const out: Memory[] = [];
    for (const f of await fs.readdir(MEMORY_DIR)) {
        if (!f.endsWith('.md')) continue;
        out.push(parse(await fs.readFile(path.join(MEMORY_DIR, f), 'utf8'), f.slice(0, -3)));
    }
    return out;
}

// History of the memory folder, best effort. A failure here never fails the tool.
export async function commitData(message: string): Promise<void> {
    try {
        if (!(await exists(path.join(DATA, '.git')))) return;
        await run('git', ['-C', DATA, 'add', '-A', 'memory', 'trash'], { timeoutMs: 10_000 });
        await run('git', ['-C', DATA, 'commit', '-q', '-m', message], { timeoutMs: 10_000 });
    } catch {
        // ignore
    }
}

const today = () => new Date().toISOString().slice(0, 10);

// Wraps a memory tool: pull the newest state first, and after a change send it on. Sync trouble never fails the tool.
function synced<A>(writes: boolean, run: (args: A) => Promise<string>): (args: A) => Promise<string> {
    return async (args) => {
        await syncNow();
        const text = await run(args);
        if (!writes) return text;
        const after = await syncNow();
        return after.state === 'offline' || after.state === 'error' ? `${text} ${after.text}` : text;
    };
}

export function registerMemory(addRaw: AddTool): void {
    const WRITES = new Set(['memory_remember', 'memory_update', 'memory_forget']);
    const add: AddTool = (def) => addRaw({ ...def, run: synced(WRITES.has(def.name), def.run) });

    addRaw({
        name: 'memory_sync',
        description:
            'Sync the memory files on this laptop (used by Jan) with the hosted homebase memory now, and report what moved. Jan syncs by itself on every memory call, so this is for checking or after the owner edits a memory file by hand.',
        profiles: ['claude'],
        input: z.object({}),
        run: async () => (await syncNow()).text,
    });
    add({
        name: 'memory_remember',
        description:
            'Save one new fact about the owner, their preferences, their projects or this laptop so that every assistant can recall it later. One fact per memory. Never store passwords, keys, recovery codes or employer data. Fails if the name exists: use memory_update then.',
        profiles: LOCAL_MEMORY,
        input: z.object({
            name: z.string().describe('Short name, for example "coffee-order" or "project-stack"'),
            description: z.string().describe('One line that says what this is, used for search'),
            type: z.enum(TYPES).describe('user, preference, project, machine, reference or note'),
            body: z.string().describe('The fact itself, in plain sentences'),
        }),
        run: async ({ name, description, type, body }) => {
            const bad = secretFound(`${name}\n${description}\n${body}`);
            if (bad) throw new Error(`Not saved: this looks like ${bad}. Secrets do not go in memory.`);
            const file = fileOf(name);
            if (await exists(file)) throw new Error(`A memory named "${slug(name)}" already exists. Use memory_update.`);
            await fs.mkdir(MEMORY_DIR, { recursive: true });
            await fs.writeFile(file, serialize({ name: slug(name), description, type, created: today(), updated: today(), source: PROFILE, local: '', body }), { flag: 'wx' });
            await commitData(`remember ${slug(name)} (${PROFILE})`);
            return `Saved memory "${slug(name)}".`;
        },
    });

    add({
        name: 'memory_recall',
        description:
            'Search saved memories by words. Returns the best matches with their full text. Call this before answering anything that may depend on what the owner has said before, their setup or their projects. An empty query returns the most recently updated memories.',
        profiles: LOCAL_MEMORY,
        readOnly: true,
        input: z.object({
            query: z.string().describe('Words to look for'),
            type: z.enum(TYPES).optional(),
            limit: z.number().int().min(1).max(20).optional().describe('How many to return, default 5'),
        }),
        run: async ({ query, type, limit }) => {
            let all = await loadAll();
            if (type) all = all.filter((m) => m.type === type);
            const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
            const count = (hay: string, w: string) => Math.min(hay.split(w).length - 1, 5);
            const scored = all
                .map((m) => {
                    const n = m.name.toLowerCase();
                    const d = m.description.toLowerCase();
                    const b = m.body.toLowerCase();
                    const score = words.reduce((s, w) => s + 5 * count(n, w) + 3 * count(d, w) + count(b, w), 0);
                    return { m, score };
                })
                .filter((x) => words.length === 0 || x.score > 0)
                .sort((a, b) => b.score - a.score || b.m.updated.localeCompare(a.m.updated))
                .slice(0, limit ?? 5);
            if (scored.length === 0) return `No memory matches "${query}". ${all.length} memories exist. Try memory_list.`;
            return scored
                .map(({ m }) => `## ${m.name} (${m.type}, updated ${m.updated})\n${m.description}\n\n${m.body.length > 3000 ? m.body.slice(0, 3000) + '\n[cut]' : m.body}`)
                .join('\n\n');
        },
    });

    add({
        name: 'memory_list',
        description: 'List every saved memory as one line each: name, type, description.',
        profiles: LOCAL_MEMORY,
        readOnly: true,
        input: z.object({ type: z.enum(TYPES).optional() }),
        run: async ({ type }) => {
            let all = await loadAll();
            if (type) all = all.filter((m) => m.type === type);
            if (all.length === 0) return 'No memories saved yet.';
            all.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
            return all.map((m) => `${m.name} [${m.type}] ${m.description}`).join('\n');
        },
    });

    add({
        name: 'memory_update',
        description: 'Change an existing memory. Give only the parts that change. The body is replaced, not appended, so send the full new text.',
        profiles: LOCAL_MEMORY,
        input: z.object({
            name: z.string(),
            description: z.string().optional(),
            type: z.enum(TYPES).optional(),
            body: z.string().optional(),
        }),
        run: async ({ name, description, type, body }) => {
            const bad = secretFound(`${description ?? ''}\n${body ?? ''}`);
            if (bad) throw new Error(`Not saved: this looks like ${bad}. Secrets do not go in memory.`);
            const file = fileOf(name);
            if (!(await exists(file))) throw new Error(`No memory named "${slug(name)}". Use memory_remember.`);
            const m = parse(await fs.readFile(file, 'utf8'), slug(name));
            if (description !== undefined) m.description = description;
            if (type !== undefined) m.type = type;
            if (body !== undefined) m.body = body;
            m.updated = today();
            await fs.writeFile(file, serialize(m));
            await commitData(`update ${slug(name)} (${PROFILE})`);
            return `Updated memory "${slug(name)}".`;
        },
    });

    add({
        name: 'memory_forget',
        description: 'Remove a memory. The file moves to the trash folder in homebase-data, so the owner can bring it back.',
        profiles: LOCAL_MEMORY,
        input: z.object({ name: z.string() }),
        run: async ({ name }) => {
            const file = fileOf(name);
            if (!(await exists(file))) throw new Error(`No memory named "${slug(name)}".`);
            await fs.mkdir(TRASH_DIR, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            await fs.rename(file, path.join(TRASH_DIR, `${slug(name)}--${stamp}.md`));
            await commitData(`forget ${slug(name)} (${PROFILE})`);
            return `Moved memory "${slug(name)}" to the trash folder.`;
        },
    });
}
