// Laptop: status reads for every profile, a few safe actions, and app launching for the claude profile.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as z from 'zod/v4';
import { type AddTool, HOME, OLLAMA, SYS32, exists, guard, ps, run } from './util.js';

const NVIDIA_SMI = path.join(SYS32, 'nvidia-smi.exe');
const TAILSCALE = 'C:\\Program Files\\Tailscale\\tailscale.exe';
const OLLAMA_DIR = path.join(HOME, 'AppData', 'Local', 'Programs', 'Ollama');
// A read-only PowerShell script of your own that prints one PASS or FAIL line per check.
const VERIFY = process.env.HOMEBASE_VERIFY_SCRIPT ?? path.join(HOME, 'laptop-setup', 'verify.ps1');
const OLLAMA_PORT = 11434;

// Apps that app_open may start. Fixed targets only: a model picks a name, never a command.
// Add a line here when the owner asks for another app.
const APPS: Record<string, string> = {
    steam: 'steam://open/main',
    spotify: 'spotify:',
    discord: 'discord:',
    chrome: 'chrome.exe',
    word: 'winword.exe',
    excel: 'excel.exe',
    outlook: 'outlook.exe',
    notepad: 'notepad.exe',
    terminal: 'wt.exe',
    settings: 'ms-settings:',
    store: 'ms-windows-store:',
    explorer: 'explorer.exe',
    'task-manager': 'taskmgr.exe',
};

// File types path_open may open. Opening a program or script would run it, so those are left out.
const OPENABLE = new Set(['.txt', '.md', '.pdf', '.docx', '.xlsx', '.pptx', '.csv', '.json', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp3', '.mp4', '.log']);

export interface Gpu {
    name: string;
    utilPct: number;
    memUsedMiB: number;
    memTotalMiB: number;
    tempC: number;
    powerW: number;
}

// Returns undefined when the NVIDIA GPU is not visible. On this laptop that happens on battery.
export async function gpu(): Promise<Gpu | undefined> {
    const r = await run(NVIDIA_SMI, ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], { timeoutMs: 10_000 });
    if (r.code !== 0) return undefined;
    const p = r.stdout.trim().split('\n')[0]?.split(',').map((s) => s.trim());
    if (!p || p.length < 6) return undefined;
    return { name: p[0]!, utilPct: Number(p[1]), memUsedMiB: Number(p[2]), memTotalMiB: Number(p[3]), tempC: Number(p[4]), powerW: Number(p[5]) };
}

interface LoadedModel {
    name: string;
    size_vram?: number;
    size?: number;
}

export async function ollamaLoaded(): Promise<LoadedModel[] | undefined> {
    try {
        const res = await fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return undefined;
        return ((await res.json()) as { models?: LoadedModel[] }).models ?? [];
    } catch {
        return undefined;
    }
}

async function ollamaUp(): Promise<boolean> {
    try {
        return (await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
        return false;
    }
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STATUS_PS = `
$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
$o = Get-CimInstance Win32_OperatingSystem
$rb = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')
$top = Get-Process | Group-Object ProcessName | ForEach-Object { [pscustomobject]@{ n = $_.Name; mb = [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum) / 1MB) } } | Sort-Object mb -Descending | Select-Object -First 6
[pscustomobject]@{ charge = $b.EstimatedChargeRemaining; battStatus = $b.BatteryStatus; reboot = $rb; upHours = [math]::Round(((Get-Date) - $o.LastBootUpTime).TotalHours, 1); build = $o.BuildNumber; top = @($top) } | ConvertTo-Json -Compress -Depth 4
`;

const PORTS_PS = `
Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ a = $_.LocalAddress; p = $_.LocalPort; n = (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName } } | Sort-Object p, a | ConvertTo-Json -Compress
`;

const STARTUP_PS = `
$rows = @(Get-CimInstance Win32_StartupCommand | ForEach-Object { '{0} | {1}' -f $_.Name, $_.Location })
$dir = [Environment]::GetFolderPath('Startup')
$rows += @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { '{0} | Startup folder' -f $_.Name })
$rows | Sort-Object -Unique
`;

// Ollama reads its settings from the owner's user variables. A program started from here would only get
// the variables this program was started with, so the OLLAMA_ ones are read fresh.
const OLLAMA_ENV_PS = `
$k = Get-Item 'HKCU:\\Environment'
$o = @{}
foreach ($n in $k.Property) { if ($n -like 'OLLAMA_*') { $o[$n] = [string]$k.GetValue($n) } }
$o | ConvertTo-Json -Compress
`;

function reach(addr: string): string {
    if (addr.startsWith('127.') || addr === '::1') return 'this laptop only';
    if (addr.startsWith('100.') || addr.toLowerCase().startsWith('fd7a:')) return 'Tailscale only';
    return 'all networks (firewall decides)';
}

export async function stopModels(): Promise<string> {
    const loaded = await ollamaLoaded();
    if (loaded === undefined) return 'Ollama is not answering, so no model is loaded through it.';
    if (loaded.length === 0) return 'No models were loaded.';
    for (const m of loaded) {
        await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }), signal: AbortSignal.timeout(20_000) });
    }
    await sleep(1500);
    const left = (await ollamaLoaded()) ?? [];
    const g = await gpu();
    const mem = g ? ` GPU memory in use now: ${g.memUsedMiB} of ${g.memTotalMiB} MiB.` : '';
    return left.length === 0 ? `Unloaded: ${loaded.map((m) => m.name).join(', ')}.${mem}` : `Asked to unload, but still loaded: ${left.map((m) => m.name).join(', ')}.${mem}`;
}

export function registerLaptop(add: AddTool): void {
    add({
        name: 'laptop_status',
        description: 'One snapshot of this laptop: GPU load, memory, temperature and power, RAM, free disk, battery and power source, pending restart, uptime, the heaviest programs, and which local models Ollama has loaded.',
        profiles: ['claude', 'jan'],
        readOnly: true,
        input: z.object({}),
        run: async () => {
            const [g, loaded, sys, disk] = await Promise.all([gpu(), ollamaLoaded(), ps(STATUS_PS), fs.statfs('C:\\')]);
            const lines: string[] = [];
            lines.push(g ? `GPU: ${g.name}, load ${g.utilPct}%, memory ${g.memUsedMiB} of ${g.memTotalMiB} MiB, ${g.tempC} C, ${g.powerW} W` : 'GPU: the NVIDIA GPU is not visible. On this laptop it switches off on battery.');
            lines.push(`RAM: ${gb(os.totalmem() - os.freemem())} of ${gb(os.totalmem())} GB in use`);
            lines.push(`Disk C: ${gb(disk.bavail * disk.bsize)} GB free of ${gb(disk.blocks * disk.bsize)} GB`);
            try {
                const s = JSON.parse(sys.stdout) as { charge?: number; battStatus?: number; reboot: boolean; upHours: number; build: string; top: { n: string; mb: number }[] };
                lines.push(`Power: ${s.battStatus === 2 ? 'on mains' : 'on battery'}, battery ${s.charge ?? '?'}%`);
                lines.push(`Windows build ${s.build}, up ${s.upHours} hours, restart pending: ${s.reboot ? 'yes' : 'no'}`);
                lines.push(`Heaviest programs (RAM): ${s.top.map((t) => `${t.n} ${t.mb} MB`).join(', ')}`);
            } catch {
                lines.push('Power and Windows details: could not be read.');
            }
            if (loaded === undefined) lines.push('Ollama: not answering on 127.0.0.1:11434');
            else if (loaded.length === 0) lines.push('Ollama: running, no model loaded');
            else lines.push(`Ollama: loaded ${loaded.map((m) => `${m.name} (${gb(m.size_vram ?? 0)} GB on GPU of ${gb(m.size ?? 0)} GB)`).join(', ')}`);
            return lines.join('\n');
        },
    });

    add({
        name: 'laptop_startup',
        description: 'List what starts when the owner signs in to Windows (registry run entries and the Startup folder).',
        profiles: ['claude', 'jan'],
        readOnly: true,
        input: z.object({}),
        run: async () => (await ps(STARTUP_PS)).stdout.trim() || 'Nothing found.',
    });

    add({
        name: 'laptop_ports',
        description: 'List the TCP ports programs on this laptop are listening on, with the program name and who can reach each one.',
        profiles: ['claude', 'jan'],
        readOnly: true,
        input: z.object({}),
        run: async () => {
            const r = await ps(PORTS_PS);
            const rows = JSON.parse(r.stdout || '[]') as { a: string; p: number; n: string | null }[];
            return (Array.isArray(rows) ? rows : [rows]).map((x) => `${x.p}\t${x.n ?? '?'}\t${x.a}\t${reach(x.a)}`).join('\n');
        },
    });

    add({
        name: 'laptop_tailscale_check',
        description: 'Check that Tailscale still lets other devices reach only the Ollama port (11434) on this laptop. Reports OK or what is wrong.',
        profiles: ['claude', 'jan'],
        readOnly: true,
        input: z.object({}),
        run: async () => {
            const r = await run(TAILSCALE, ['debug', 'netmap'], { timeoutMs: 15_000 });
            if (r.code !== 0) return 'Tailscale did not answer. It may be stopped or signed out.';
            // Only the filter is read. The rest of this output is never returned.
            const pf = (JSON.parse(r.stdout) as { PacketFilter?: unknown }).PacketFilter;
            const rules = (Array.isArray(pf) ? pf : pf ? [pf] : []) as { Dsts?: { Net: string; Ports: { First: number; Last: number } }[]; Srcs?: string[]; IPProto?: number[] }[];
            if (rules.length === 0) return 'OK: the filter has no rules, so nothing can reach this laptop over Tailscale.';
            const bad: string[] = [];
            for (const rule of rules) {
                for (const d of rule.Dsts ?? []) {
                    if (d.Ports.First !== OLLAMA_PORT || d.Ports.Last !== OLLAMA_PORT) bad.push(`${d.Net} ports ${d.Ports.First} to ${d.Ports.Last}`);
                }
                if ((rule.IPProto ?? []).some((p) => p !== 6)) bad.push(`protocols ${rule.IPProto?.join(',')} (expected TCP only)`);
            }
            const srcs = [...new Set(rules.flatMap((x) => x.Srcs ?? []))].join(', ');
            return bad.length === 0 ? `OK: ${rules.length} rule(s), TCP port ${OLLAMA_PORT} only. Allowed from: ${srcs}` : `NOT OK: the filter allows more than port ${OLLAMA_PORT}: ${bad.join('; ')}. Allowed from: ${srcs}`;
        },
    });

    add({
        name: 'laptop_drift_check',
        description: 'Run the read-only drift check script (HOMEBASE_VERIFY_SCRIPT) and report passes and fails. Takes up to a minute.',
        profiles: ['claude', 'jan'],
        readOnly: true,
        input: z.object({}),
        run: async () => {
            if (!(await exists(VERIFY))) return `The check script is missing: ${VERIFY}`;
            const r = await run('pwsh.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', VERIFY], { timeoutMs: 180_000 });
            const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim());
            const passes = lines.filter((l) => l.startsWith('PASS')).length;
            const fails = lines.filter((l) => l.startsWith('FAIL'));
            return [`${passes} passed, ${fails.length} failed.`, ...fails, lines[lines.length - 1] ?? ''].join('\n');
        },
    });

    add({
        name: 'models_stop',
        description: 'Gaming mode: unload every model Ollama has loaded so games get the GPU memory back. Ollama itself keeps running.',
        profiles: ['claude', 'jan'],
        input: z.object({}),
        run: stopModels,
    });

    add({
        name: 'ollama_restart',
        description: 'Restart Ollama. This is the known fix on this laptop when model loads fail with a CUDA error after switching between battery and mains. Any running answer is cut off.',
        profiles: ['claude', 'jan'],
        input: z.object({}),
        run: async () => {
            const app = path.join(OLLAMA_DIR, 'ollama app.exe');
            if (!(await exists(app))) throw new Error(`Ollama was not found at ${OLLAMA_DIR}`);
            const taskkill = path.join(SYS32, 'taskkill.exe');
            await run(taskkill, ['/IM', 'ollama app.exe', '/F']);
            await run(taskkill, ['/IM', 'ollama.exe', '/F']);
            await sleep(1500);
            let extra: Record<string, string> = {};
            try {
                extra = JSON.parse((await ps(OLLAMA_ENV_PS)).stdout || '{}') as Record<string, string>;
            } catch {
                // keep the inherited variables
            }
            spawn(app, [], { detached: true, stdio: 'ignore', cwd: OLLAMA_DIR, env: { ...process.env, ...extra } }).unref();
            for (let i = 0; i < 30; i++) {
                await sleep(1000);
                if (await ollamaUp()) return `Ollama restarted and is answering after about ${i + 1} seconds. No model is loaded until the next request.`;
            }
            return 'Ollama was started again but is not answering yet after 30 seconds. Check the Ollama icon in the tray.';
        },
    });

    add({
        name: 'app_open',
        description: `Open one of the owner's apps by name. Known names: ${Object.keys(APPS).join(', ')}.`,
        profiles: ['claude'],
        input: z.object({ name: z.string().describe('One of the known names') }),
        run: async ({ name }) => {
            const target = APPS[name.toLowerCase().trim()];
            if (!target) throw new Error(`Unknown app "${name}". Known: ${Object.keys(APPS).join(', ')}`);
            const r = await run(path.join(SYS32, 'cmd.exe'), ['/d', '/c', 'start', '', target], { timeoutMs: 15_000 });
            if (r.code !== 0) throw new Error(`Windows could not start ${name}: ${r.stderr.trim() || 'exit code ' + r.code}`);
            return `Opened ${name}.`;
        },
    });

    add({
        name: 'path_open',
        description: 'Open a folder in File Explorer, or a document, picture or media file in its default app. Only inside the allowed folders. Programs and scripts are never opened.',
        profiles: ['claude'],
        input: z.object({ path: z.string().describe('Full path') }),
        run: async ({ path: input }) => {
            const p = await guard(input);
            const st = await fs.stat(p);
            if (!st.isDirectory() && !OPENABLE.has(path.extname(p).toLowerCase())) {
                throw new Error(`Files of type "${path.extname(p) || 'none'}" are not opened. Allowed: ${[...OPENABLE].join(' ')}`);
            }
            const r = await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [p], { timeoutMs: 15_000 });
            // explorer.exe returns 1 even when it worked, so the exit code says nothing.
            void r;
            return `Opened ${p}.`;
        },
    });
}
