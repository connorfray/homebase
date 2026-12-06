// Shared pieces: settings, the tool log, running fixed commands, and the folder guard.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as z from 'zod/v4';

export type Profile = 'claude' | 'jan';

function argValue(flag: string): string | undefined {
    const i = process.argv.indexOf(flag);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

// Least power by default: anything that is not started with "--profile claude" gets the short list.
export const PROFILE: Profile = argValue('--profile') === 'claude' ? 'claude' : 'jan';

export const HOME = os.homedir();
export const DATA = process.env.HOMEBASE_DATA ?? path.join(HOME, 'homebase-data');
export const MEMORY_DIR = path.join(DATA, 'memory');
export const TRASH_DIR = path.join(DATA, 'trash');
export const LOG_DIR = path.join(DATA, 'log');

export const OLLAMA = 'http://127.0.0.1:11434';
export const DEFAULT_MODEL = process.env.HOMEBASE_MODEL ?? 'gpt-oss:20b';

// Folders the file tools may touch. Change them with HOMEBASE_ROOTS (semicolon separated).
const ROOTS_RAW = process.env.HOMEBASE_ROOTS
    ? process.env.HOMEBASE_ROOTS.split(';').filter(Boolean)
    : ['Documents', 'Downloads', 'Desktop', 'dev'].map((d) => path.join(HOME, d));
// Never touched, even though they sit inside an allowed folder: this program's own code.
const DENY_RAW = [path.join(HOME, 'dev', 'homebase'), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')];

export const SYS32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
export const POWERSHELL = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// ---------- tool definition ----------

export interface ToolDef<S extends z.ZodObject> {
    name: string;
    description: string;
    input: S;
    profiles: Profile[];
    readOnly?: boolean;
    run: (args: z.infer<S>) => Promise<string>;
}
export type AddTool = <S extends z.ZodObject>(def: ToolDef<S>) => void;

// ---------- log ----------

const LONG_FIELDS = new Set(['content', 'body', 'prompt', 'system', 'instruction']);

export async function logCall(tool: string, args: Record<string, unknown>, ok: boolean, note?: string): Promise<void> {
    try {
        const safe: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args ?? {})) {
            safe[k] = LONG_FIELDS.has(k) && typeof v === 'string' ? `<${v.length} chars>` : v;
        }
        const now = new Date();
        const file = path.join(LOG_DIR, `${now.toISOString().slice(0, 7)}.jsonl`);
        await fs.mkdir(LOG_DIR, { recursive: true });
        await fs.appendFile(file, JSON.stringify({ ts: now.toISOString(), profile: PROFILE, tool, args: safe, ok, note }) + '\n');
    } catch {
        // The log must never break a tool.
    }
}

// ---------- running fixed commands ----------

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
}

export function run(file: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<RunResult> {
    return new Promise((resolve) => {
        execFile(
            file,
            args,
            { timeout: opts.timeoutMs ?? 30_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: opts.env ?? process.env, cwd: opts.cwd },
            (err, stdout, stderr) => {
                const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
                resolve({ code, stdout: String(stdout), stderr: String(stderr) + (err && code === 1 && !stderr ? String(err.message) : '') });
            }
        );
    });
}

// Runs a script written in this program. Values from a model go in through environment variables, never into the script text.
export function ps(script: string, env: Record<string, string> = {}, timeoutMs = 30_000): Promise<RunResult> {
    // When the parent is PowerShell 7 its module path leaks in and Windows PowerShell 5.1 then loads the wrong modules. Drop it so 5.1 uses its own.
    const full: NodeJS.ProcessEnv = { ...process.env, ...env };
    for (const k of Object.keys(full)) if (k.toLowerCase() === 'psmodulepath') delete full[k];
    return run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs, env: full });
}

// ---------- folder guard ----------

function expandHome(p: string): string {
    if (p === '~') return HOME;
    if (p.startsWith('~\\') || p.startsWith('~/')) return path.join(HOME, p.slice(2));
    return p;
}

// Follows links for the deepest part of the path that exists, so a link cannot lead outside.
async function realish(p: string): Promise<string> {
    let cur = path.resolve(p);
    const tail: string[] = [];
    for (;;) {
        try {
            const real = await fs.realpath(cur);
            return path.join(real, ...tail.reverse());
        } catch {
            const parent = path.dirname(cur);
            if (parent === cur) throw new Error(`Path does not resolve: ${p}`);
            tail.push(path.basename(cur));
            cur = parent;
        }
    }
}

function inside(root: string, p: string): boolean {
    const rel = path.relative(root.toLowerCase(), p.toLowerCase());
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

let rootsCache: { roots: string[]; deny: string[] } | undefined;
async function roots(): Promise<{ roots: string[]; deny: string[] }> {
    if (!rootsCache) {
        const r: string[] = [];
        for (const d of ROOTS_RAW) {
            try {
                r.push(await fs.realpath(d));
            } catch {
                // A folder that does not exist yet (for example dev) is added as written.
                r.push(path.resolve(d));
            }
        }
        const deny: string[] = [];
        for (const d of DENY_RAW) deny.push(await realish(d));
        rootsCache = { roots: r, deny };
    }
    return rootsCache;
}

export async function allowedRoots(): Promise<string[]> {
    return (await roots()).roots;
}

// Returns the checked full path, or throws with a plain reason.
export async function guard(input: string): Promise<string> {
    const p = expandHome(input.trim());
    if (!path.isAbsolute(p)) throw new Error('Give a full path, for example C:\\Users\\you\\Documents\\notes.txt');
    if (p.startsWith('\\\\')) throw new Error('Network and device paths are not allowed.');
    if (p.slice(2).includes(':')) throw new Error('Paths with a colon after the drive letter are not allowed.');
    const real = await realish(p);
    const { roots: r, deny } = await roots();
    if (!r.some((root) => inside(root, real))) {
        throw new Error(`Outside the allowed folders. Allowed: ${r.join(', ')}`);
    }
    if (deny.some((d) => inside(d, real))) throw new Error('That folder holds homebase itself and is off limits to its own tools.');
    return real;
}

export async function exists(p: string): Promise<boolean> {
    try {
        await fs.access(p);
        return true;
    } catch {
        return false;
    }
}
