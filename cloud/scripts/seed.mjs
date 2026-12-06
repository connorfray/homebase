// Builds a SQL file that uploads the laptop memory files to D1. It writes the file and prints names only, never the text.
// Usage: node scripts/seed.mjs <memory folder> <output.sql>
// Then:  npx wrangler d1 execute homebase-memory --remote -c memory/wrangler.jsonc --file <output.sql>
// A memory with "local: true" in its header is skipped. Existing rows in D1 are kept (INSERT OR IGNORE).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error('Usage: node scripts/seed.mjs <memory folder> <output.sql>');

const SECRET = [
    /(\d{6}-){7}\d{6}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b(sk|pk|rk)-[A-Za-z0-9_-]{20,}/,
    /\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\btskey-[A-Za-z0-9-]{10,}/,
    /\b(pass(word|code|phrase)?|pwd|pin|secret|token|api[ _-]?key|recovery[ _-]?(key|code))\b\s*(is|[:=])\s*\S{4,}/i,
];
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const now = new Date().toISOString();
const lines = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const text = readFileSync(path.join(dir, f), 'utf8');
    const m = { name: f.slice(0, -3), description: '', type: 'note', created: '', updated: '', source: '', local: '', body: text };
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (match) {
        for (const line of match[1].split(/\r?\n/)) {
            const i = line.indexOf(':');
            if (i < 0) continue;
            const k = line.slice(0, i).trim();
            if (k in m && k !== 'body') m[k] = line.slice(i + 1).trim();
        }
        m.body = match[2].trim();
    }
    if (m.local === 'true') { console.log(`skip (laptop only): ${m.name}`); continue; }
    if (SECRET.some((re) => re.test(`${m.name}\n${m.description}\n${m.body}`))) { console.log(`skip (looks like a secret): ${m.name}`); continue; }
    const day = now.slice(0, 10);
    lines.push(`INSERT OR IGNORE INTO memories (name, description, type, body, source, created, updated, changed_at, deleted) VALUES (${q(m.name)}, ${q(m.description)}, ${q(m.type)}, ${q(m.body)}, ${q(m.source || 'laptop')}, ${q(m.created || day)}, ${q(m.updated || day)}, ${q(now)}, 0);`);
    console.log(`upload: ${m.name}`);
}
writeFileSync(out, lines.join('\n') + '\n');
console.log(`${lines.length} statements written.`);
