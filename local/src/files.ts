// Files: read, write, copy, move and recycle inside the allowed folders. Claude profile only.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import { type AddTool, allowedRoots, exists, guard, ps } from './util.js';

const MAX_READ = 400_000; // characters returned by one read

export async function readText(p: string, maxChars = MAX_READ): Promise<string> {
    const st = await fs.stat(p);
    if (st.isDirectory()) throw new Error('That is a folder. Use file_list.');
    if (st.size > 20 * 1024 * 1024) throw new Error(`The file is ${Math.round(st.size / 1024 / 1024)} MB, too large to read as text.`);
    const buf = await fs.readFile(p);
    if (buf.subarray(0, 8000).includes(0)) throw new Error('This is not a text file (it holds binary data).');
    const text = buf.toString('utf8');
    return text.length > maxChars ? text.slice(0, maxChars) + `\n[cut: ${text.length - maxChars} more characters]` : text;
}

// Sends a file or folder to the Recycle Bin. The path travels in a variable, not in the script text.
const RECYCLE_PS = `
Add-Type -AssemblyName Microsoft.VisualBasic
$p = $env:HB_PATH
if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }
else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }
`;

export function registerFiles(add: AddTool): void {
    add({
        name: 'file_list',
        description: 'List a folder inside the allowed folders (Documents, Downloads, Desktop, dev). Leave the path empty to see the allowed folders.',
        profiles: ['claude'],
        readOnly: true,
        input: z.object({ path: z.string().optional().describe('Full path of a folder') }),
        run: async ({ path: input }) => {
            if (!input) return `Allowed folders:\n${(await allowedRoots()).join('\n')}`;
            const p = await guard(input);
            const entries = await fs.readdir(p, { withFileTypes: true });
            const rows: string[] = [];
            for (const e of entries.slice(0, 500)) {
                if (e.isDirectory()) rows.push(`[folder] ${e.name}`);
                else {
                    const st = await fs.stat(path.join(p, e.name)).catch(() => undefined);
                    rows.push(`${e.name}\t${st ? Math.ceil(st.size / 1024) + ' KB' : ''}\t${st ? st.mtime.toISOString().slice(0, 10) : ''}`);
                }
            }
            if (entries.length > 500) rows.push(`[cut: ${entries.length - 500} more entries]`);
            return rows.length ? `${p}\n${rows.join('\n')}` : `${p}\n(empty)`;
        },
    });

    add({
        name: 'file_read',
        description: 'Read a text file inside the allowed folders.',
        profiles: ['claude'],
        readOnly: true,
        input: z.object({ path: z.string().describe('Full path of a file') }),
        run: async ({ path: input }) => readText(await guard(input)),
    });

    add({
        name: 'file_write',
        description: 'Write a text file inside the allowed folders. Refuses to replace an existing file unless overwrite is true.',
        profiles: ['claude'],
        input: z.object({ path: z.string(), content: z.string(), overwrite: z.boolean().optional() }),
        run: async ({ path: input, content, overwrite }) => {
            const p = await guard(input);
            if (!overwrite && (await exists(p))) throw new Error('The file exists. Pass overwrite true to replace it.');
            await fs.mkdir(path.dirname(p), { recursive: true });
            await fs.writeFile(p, content, 'utf8');
            return `Wrote ${content.length} characters to ${p}.`;
        },
    });

    add({
        name: 'file_copy',
        description: 'Copy a file or folder to a new place. Both ends must be inside the allowed folders. Never replaces something that exists.',
        profiles: ['claude'],
        input: z.object({ from: z.string(), to: z.string() }),
        run: async ({ from, to }) => {
            const a = await guard(from);
            const b = await guard(to);
            if (await exists(b)) throw new Error(`Something already exists at ${b}.`);
            await fs.mkdir(path.dirname(b), { recursive: true });
            await fs.cp(a, b, { recursive: true, errorOnExist: true, force: false });
            return `Copied ${a} to ${b}.`;
        },
    });

    add({
        name: 'file_move',
        description: 'Move or rename a file or folder. Both ends must be inside the allowed folders. Never replaces something that exists.',
        profiles: ['claude'],
        input: z.object({ from: z.string(), to: z.string() }),
        run: async ({ from, to }) => {
            const a = await guard(from);
            const b = await guard(to);
            if ((await allowedRoots()).some((r) => r.toLowerCase() === a.toLowerCase())) throw new Error('An allowed folder itself cannot be moved.');
            if (await exists(b)) throw new Error(`Something already exists at ${b}.`);
            await fs.mkdir(path.dirname(b), { recursive: true });
            await fs.rename(a, b);
            return `Moved ${a} to ${b}.`;
        },
    });

    add({
        name: 'file_delete',
        description: 'Send a file or folder inside the allowed folders to the Recycle Bin. The owner can restore it from there.',
        profiles: ['claude'],
        input: z.object({ path: z.string() }),
        run: async ({ path: input }) => {
            const p = await guard(input);
            if ((await allowedRoots()).some((r) => r.toLowerCase() === p.toLowerCase())) throw new Error('An allowed folder itself cannot be deleted.');
            if (!(await exists(p))) throw new Error(`Nothing exists at ${p}.`);
            const r = await ps(RECYCLE_PS, { HB_PATH: p }, 60_000);
            if (r.code !== 0 || (await exists(p))) throw new Error(`Could not move it to the Recycle Bin: ${r.stderr.trim().split('\n')[0] ?? ''}`);
            return `Sent ${p} to the Recycle Bin.`;
        },
    });
}
