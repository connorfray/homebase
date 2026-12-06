// Builds the Homebase manual: one self-contained HTML file, no network, no external files.
// Words come from content.mjs. Live facts are read fresh on every run:
//   tool lists (asked from the built program, both profiles), hosted tool names (homebase-cloud source),
//   note counts, last sync, last phone model rebuild, versions, and recent changes from Git.
// Runs after every "npm run build". A failure here prints a warning and never breaks the build.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chapters, places, subtitle, title, toolPlain } from './content.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const home = os.homedir();
const cloud = path.join(path.dirname(root), 'cloud');
const data = process.env.HOMEBASE_DATA ?? path.join(home, 'homebase-data');
const outDefault = path.join(path.dirname(root), 'docs', 'index.html');
const out = process.env.HOMEBASE_MANUAL_OUT ?? outDefault;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const tryOr = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

function listTools(profile) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(root, 'dist', 'index.js'), '--profile', profile], { env: { ...process.env, HOMEBASE_SYNC: 'off' }, stdio: ['pipe', 'pipe', 'ignore'] });
        const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, 20_000);
        let buf = '';
        child.stdout.on('data', (d) => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i).trim();
                buf = buf.slice(i + 1);
                if (!line) continue;
                const msg = JSON.parse(line);
                if (msg.id === 1) {
                    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
                    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
                } else if (msg.id === 2) {
                    clearTimeout(timer);
                    child.kill();
                    resolve(msg.result.tools.map((t) => ({ name: t.name, description: t.description ?? '' })));
                }
            }
        });
        child.on('error', reject);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'manual', version: '0' } } }) + '\n');
    });
}

const gitLog = (dir, n) => tryOr(() => execFileSync('git', ['-C', dir, 'log', `-${n}`, '--date=short', '--format=%ad\t%s'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean).map((l) => l.split('\t')), []);
const version = (dir) => tryOr(() => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '?');
const day = (d) => d.toISOString().slice(0, 10);
const when = (file) => tryOr(() => day(statSync(file).mtime), 'never');

async function main() {
    const [claudeTools, janTools] = await Promise.all([listTools('claude'), listTools('jan')]);
    const hostedNames = tryOr(() => [...readFileSync(path.join(cloud, 'memory', 'src', 'index.ts'), 'utf8').matchAll(/tool\(\s*'([a-z_]+)'/g)].map((m) => m[1]), []);
    const byName = new Map();
    for (const t of [...claudeTools, ...janTools]) byName.set(t.name, t);
    for (const n of hostedNames) if (!byName.has(n)) byName.set(n, { name: n, description: '' });
    const inClaude = new Set(claudeTools.map((t) => t.name));
    const inJan = new Set(janTools.map((t) => t.name));
    const inHosted = new Set(hostedNames);

    const groupOf = (n) =>
        n === 'memory_sync' ? 'Sync' : n.startsWith('memory_') ? 'Memory' : n.startsWith('file_') ? 'Files' : n.startsWith('local_') ? 'Local model' : n.startsWith('phone_') ? 'Phone model' : n === 'app_open' || n === 'path_open' ? 'Open things' : 'Laptop';
    const groupOrder = ['Memory', 'Sync', 'Laptop', 'Open things', 'Files', 'Local model', 'Phone model'];
    const groups = new Map(groupOrder.map((g) => [g, []]));
    for (const t of [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))) (groups.get(groupOf(t.name)) ?? groups.set(groupOf(t.name), []).get(groupOf(t.name))).push(t);

    const stats = {
        built: day(new Date()),
        toolCount: byName.size,
        notes: tryOr(() => readdirSync(path.join(data, 'memory')).filter((f) => f.endsWith('.md')).length, 0),
        trash: tryOr(() => readdirSync(path.join(data, 'trash')).length, 0),
        lastSync: tryOr(() => String(JSON.parse(readFileSync(path.join(data, 'sync-state.json'), 'utf8')).at).slice(0, 10), 'never'),
        syncOn: existsSync(path.join(data, 'sync.key')),
        phoneBuilt: when(path.join(data, 'phone-model', 'last-system.md')),
        vLocal: version(root),
        vCloud: version(cloud),
    };
    const changes = [...gitLog(root, 6).map((c) => [...c, 'laptop']), ...gitLog(cloud, 4).map((c) => [...c, 'hosted'])].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 8);

    // ---------- page pieces ----------
    const li = (items, cls) => `<ul class="${cls}">${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
    const pair = (c) => `
      ${c.plain ? `<div class="duo"><section class="card plain"><h3>In plain terms</h3><p>${c.plain}</p></section>${c.tech ? `<section class="card tech"><h3>Under the hood</h3><p>${c.tech}</p></section>` : ''}</div>` : ''}
      ${c.value || c.mind ? `<div class="duo">${c.value ? `<section class="note good"><h3>Why it is worth it</h3>${li(c.value, 'ticks')}</section>` : ''}${c.mind ? `<section class="note care"><h3>Keep in mind</h3>${li(c.mind, 'dots')}</section>` : ''}</div>` : ''}`;

    const special = (c) => {
        if (c.matrix) {
            const m = c.matrix;
            return `<div class="scroll"><table class="matrix"><thead><tr><th></th>${m.cols.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${m.rows
                .map(([name, sub, cells]) => `<tr><th><span class="who">${esc(name)}</span><span class="sub">${esc(sub)}</span></th>${cells.map((v) => `<td><span class="pill p-${v === 'is it' ? 'self' : v}">${esc(m.legend[v])}</span></td>`).join('')}</tr>`)
                .join('')}</tbody></table></div>`;
        }
        if (c.locks) return `<div class="locks">${c.locks.map(([h, t], i) => `<div class="lock"><span class="n">${i + 1}</span><div><b>${esc(h)}</b><p>${esc(t)}</p></div></div>`).join('')}</div>`;
        if (c.phrases) return `<div class="scroll"><table class="say"><thead><tr><th>Say this</th><th>What happens</th><th>Tool</th></tr></thead><tbody>${c.phrases.map(([a, b, t]) => `<tr><td class="q">${esc(a)}</td><td>${esc(b)}</td><td><code>${esc(t)}</code></td></tr>`).join('')}</tbody></table></div>`;
        if (c.fixes) return `<div class="fixes">${c.fixes.map(([s, why, fix]) => `<div class="fix"><b>${esc(s)}</b><p class="why">${esc(why)}</p><p>${fix}</p></div>`).join('')}</div>`;
        return '';
    };

    const yes = '<span class="y" title="yes">&#9679;</span>';
    const nope = '<span class="n0" title="no">&#9675;</span>';
    const reference = `
      <p class="lead">Read live from the running program when this manual was built. A tool marked <span class="new">new</span> exists in the code but has no plain line in the manual yet.</p>
      ${[...groups.entries()].filter(([, ts]) => ts.length).map(([g, ts]) => `<h3 class="grp">${esc(g)}</h3><div class="scroll"><table class="ref"><thead><tr><th>Tool</th><th>What it does</th><th title="Claude in a Local session on this laptop">Claude here</th><th>Jan</th><th title="Claude on the phone, Chat tab and cloud sessions">Claude anywhere</th></tr></thead><tbody>${ts
          .map((t) => {
              const plain = toolPlain[t.name];
              const tech = t.description ? esc(t.description.split(/(?<=\.)\s/)[0]) : '';
              return `<tr><td><code>${esc(t.name)}</code>${plain ? '' : ' <span class="new">new</span>'}</td><td>${esc(plain ?? '')}${tech ? `<span class="sub">${tech}</span>` : ''}</td><td>${inClaude.has(t.name) || inHosted.has(t.name) ? yes : nope}</td><td>${inJan.has(t.name) ? yes : nope}</td><td>${inHosted.has(t.name) ? yes : nope}</td></tr>`;
          })
          .join('')}</tbody></table></div>`).join('')}`;

    const colophon = `
      <div class="duo"><section class="card"><h3>Where things live</h3><dl class="places">${places.map(([a, b, c]) => `<dt>${esc(a)}</dt><dd><code>${esc(b)}</code><span class="sub">${esc(c)}</span></dd>`).join('')}</dl></section>
      <section class="card"><h3>Recent changes</h3><ol class="log">${changes.map(([d, s, w]) => `<li><time>${esc(d)}</time><span class="tag">${esc(w)}</span>${esc(s)}</li>`).join('') || '<li>No history found.</li>'}</ol></section></div>
      <div class="duo"><section class="note good"><h3>How to check it still works</h3>${li(['Laptop program: <code>npm test</code> in the homebase folder.', 'Sync: <code>node test/sync-live.mjs</code> in the homebase folder.', 'Hosted refusals: <code>npm test</code> in the homebase-cloud folder.', 'Whole laptop: say "run the drift check".'], 'ticks')}</section>
      <section class="note care"><h3>About this manual</h3>${li(['It rebuilds itself every time the laptop program is built, so tool lists, counts and changes are never typed by hand.', 'The words live in <code>manual\\content.mjs</code>. A change in behavior means a change there too.', `Built ${esc(stats.built)} from laptop program ${esc(stats.vLocal)} and hosted program ${esc(stats.vCloud)}.`], 'dots')}</section></div>`;

    const pages = [
        { id: 'cover', title: 'Cover', cover: true },
        ...chapters.map((c) => ({ id: c.id, title: c.title, kicker: c.kicker, body: special(c) + pair(c) })),
        { id: 'tools', title: 'Every tool', kicker: `${stats.toolCount} tools, and who can use each one`, body: reference },
        { id: 'places', title: 'Places and changes', kicker: 'Where it lives, what changed, how to check it', body: colophon },
    ];
    const tile = (n, l) => `<div class="tile"><b>${esc(n)}</b><span>${esc(l)}</span></div>`;
    const cover = `<div class="cover"><p class="eyebrow">A personal MCP server</p><h1>${esc(title)}</h1><p class="subtitle">${esc(subtitle)}</p>
      <div class="tiles">${tile(stats.toolCount, 'tools')}${tile(stats.notes, 'notes in memory')}${tile(stats.syncOn ? stats.lastSync : 'off', 'last sync')}${tile(stats.phoneBuilt, 'phone model rebuilt')}</div>
      <p class="hint">Flip with the arrow keys, the buttons below, or a swipe.</p><p class="built">Rebuilt ${esc(stats.built)}. This page updates itself whenever the program changes.</p></div>`;

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}: ${esc(subtitle)}</title>
<style>
:root{--paper:#efe9dc;--page:#fffdf8;--ink:#211d18;--muted:#6d655b;--rule:#e2d9c8;--accent:#0f5c5c;--accent-soft:#e2efec;--care:#8a4b12;--care-soft:#f7ebda;--shadow:0 1px 2px rgba(60,45,20,.08),0 12px 32px rgba(60,45,20,.10);
--serif:"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;--sans:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif;--mono:"Cascadia Code","Cascadia Mono",Consolas,ui-monospace,monospace}
@media (prefers-color-scheme:dark){:root{--paper:#121416;--page:#1b1e22;--ink:#ece7de;--muted:#a29b90;--rule:#2e3339;--accent:#6fc8bf;--accent-soft:#1d2f2e;--care:#e3b47c;--care-soft:#2d261c;--shadow:0 1px 2px rgba(0,0,0,.4),0 12px 32px rgba(0,0,0,.35)}}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
.shell{display:grid;grid-template-columns:230px minmax(0,1fr);min-height:100%}
nav.toc{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:28px 14px 28px 22px;border-right:1px solid var(--rule)}
nav.toc .brand{font:600 1.15rem var(--serif);margin:0 0 2px}nav.toc .tag{color:var(--muted);font-size:.8rem;margin:0 0 18px}
nav.toc ol{list-style:none;margin:0;padding:0;counter-reset:c -1}nav.toc li{counter-increment:c}
nav.toc a{display:flex;gap:10px;align-items:baseline;padding:6px 10px;border-radius:8px;color:var(--ink);text-decoration:none;font-size:.92rem}
nav.toc a::before{content:counter(c,decimal-leading-zero);font:.72rem var(--mono);color:var(--muted)}
nav.toc li:first-child a::before{content:"\\2302"}
nav.toc a:hover{background:var(--accent-soft)}nav.toc a[aria-current=page]{background:var(--accent);color:var(--page)}nav.toc a[aria-current=page]::before{color:inherit;opacity:.8}
main{display:flex;flex-direction:column;min-width:0;padding:28px clamp(14px,4vw,48px) 0}
.bar{height:3px;background:var(--rule);border-radius:3px;overflow:hidden;max-width:860px;width:100%;margin:0 auto 18px}.bar i{display:block;height:100%;background:var(--accent);transition:width .25s}
.book{flex:1;max-width:860px;width:100%;margin:0 auto}
.page{display:none;background:var(--page);border:1px solid var(--rule);border-radius:14px;box-shadow:var(--shadow);padding:clamp(22px,4.5vw,52px);min-height:min(74vh,760px)}
.page.on{display:block;animation:turn .22s ease-out}.page.on.back{animation-name:turnback}
@keyframes turn{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:none}}@keyframes turnback{from{opacity:0;transform:translateX(-18px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.page.on{animation:none}.bar i{transition:none}}
header.h{margin-bottom:26px;padding-bottom:18px;border-bottom:1px solid var(--rule)}
header.h .no{font:.78rem var(--mono);color:var(--accent);letter-spacing:.08em}header.h h2{font:600 clamp(1.7rem,4vw,2.4rem)/1.15 var(--serif);margin:4px 0 6px;text-wrap:balance}header.h p{margin:0;color:var(--muted);font:italic 1.05rem var(--serif)}
h3{font:600 .74rem var(--sans);letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin:0 0 8px}
.duo{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:16px}
.card,.note{border:1px solid var(--rule);border-radius:12px;padding:18px 20px}.card p,.note p{margin:0}
.card.plain p{font:1.08rem/1.6 var(--serif)}.card.tech{background:color-mix(in srgb,var(--paper) 45%,var(--page))}.card.tech p{font-size:.92rem;line-height:1.65}
.note.good{background:var(--accent-soft);border-color:transparent}.note.good h3{color:var(--accent)}.note.care{background:var(--care-soft);border-color:transparent}.note.care h3{color:var(--care)}
ul{margin:0;padding:0;list-style:none}ul li{position:relative;padding-left:22px;margin:6px 0;font-size:.94rem;line-height:1.5}
ul.ticks li::before{content:"\\2713";position:absolute;left:0;color:var(--accent);font-weight:700}ul.dots li::before{content:"";position:absolute;left:5px;top:.62em;width:7px;height:7px;border-radius:50%;background:var(--care)}
code{font:.86em var(--mono);background:color-mix(in srgb,var(--ink) 7%,transparent);padding:.1em .35em;border-radius:5px;overflow-wrap:anywhere}code.k{white-space:nowrap}
.scroll{overflow-x:auto;margin-top:4px}table{border-collapse:collapse;width:100%;font-size:.92rem}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--rule);vertical-align:top}
thead th{font:600 .72rem var(--sans);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
.sub{display:block;color:var(--muted);font-size:.8rem;font-weight:400;line-height:1.4;margin-top:2px}.who{font:600 1rem var(--serif)}
.pill{display:inline-block;padding:3px 10px;border-radius:99px;font-size:.78rem;line-height:1.35;background:var(--rule)}.p-yes{background:var(--accent);color:var(--page)}.p-part,.p-snap{background:var(--care-soft);color:var(--care)}.p-no{background:transparent;border:1px dashed var(--rule);color:var(--muted)}.p-self{background:var(--accent-soft);color:var(--accent)}
.locks{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}.lock{display:flex;gap:12px;border:1px solid var(--rule);border-radius:12px;padding:14px 16px}.lock .n{flex:none;width:26px;height:26px;border-radius:50%;background:var(--accent);color:var(--page);font:600 .8rem/26px var(--mono);text-align:center}.lock b{font:600 1rem var(--serif)}.lock p{margin:2px 0 0;font-size:.9rem;color:var(--muted);line-height:1.5}
.say .q{font:italic 1rem var(--serif);min-width:13em}.fixes{display:grid;gap:10px}.fix{border-left:3px solid var(--accent);padding:4px 0 4px 16px}.fix b{font:600 1.02rem var(--serif)}.fix p{margin:2px 0;font-size:.93rem}.fix .why{color:var(--muted)}
.lead{color:var(--muted);margin:0 0 6px;font-size:.93rem}.grp{margin:22px 0 2px;color:var(--accent)}.ref td:nth-child(n+3),.ref th:nth-child(n+3){text-align:center;width:1%}.y{color:var(--accent)}.n0{color:var(--rule)}
.new{font:600 .66rem var(--sans);text-transform:uppercase;letter-spacing:.06em;background:var(--care);color:var(--page);padding:2px 6px;border-radius:5px}
.places{margin:0}.places dt{font:600 .95rem var(--serif);margin-top:10px}.places dt:first-child{margin-top:0}.places dd{margin:2px 0 0;font-size:.85rem}
.log{list-style:none;margin:0;padding:0}.log li{font-size:.88rem;padding:6px 0;border-bottom:1px solid var(--rule);line-height:1.45}.log li:last-child{border:0}.log time{font:.76rem var(--mono);color:var(--muted);margin-right:8px}.log .tag{font-size:.7rem;border:1px solid var(--rule);border-radius:5px;padding:1px 5px;margin-right:8px;color:var(--muted)}
.cover{display:flex;flex-direction:column;justify-content:center;min-height:min(62vh,640px);text-align:center}.eyebrow{font:.78rem var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--accent);margin:0}
.cover h1{font:600 clamp(3rem,10vw,5.4rem)/1 var(--serif);margin:10px 0 8px;letter-spacing:-.02em}.subtitle{font:italic 1.3rem var(--serif);color:var(--muted);margin:0 0 34px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;max-width:620px;width:100%;margin:0 auto 30px}.tile{border:1px solid var(--rule);border-radius:12px;padding:14px 10px}.tile b{display:block;font:600 1.5rem var(--serif);font-variant-numeric:tabular-nums}.tile span{font-size:.78rem;color:var(--muted)}
.hint{margin:0;color:var(--muted);font-size:.9rem}.built{margin:6px 0 0;color:var(--muted);font-size:.78rem}
footer.turn{position:sticky;bottom:0;display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:860px;width:100%;margin:0 auto;padding:14px 0 18px;background:linear-gradient(transparent,var(--paper) 35%)}
button{font:inherit;color:var(--ink);background:var(--page);border:1px solid var(--rule);border-radius:10px;padding:9px 16px;cursor:pointer;min-width:112px}button:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}button:disabled{opacity:.35;cursor:default}button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.count{font:.8rem var(--mono);color:var(--muted);text-align:center}.menu{display:none}
@media (max-width:860px){.shell{grid-template-columns:1fr}nav.toc{position:fixed;inset:0 auto 0 0;width:min(82vw,300px);background:var(--page);z-index:5;transform:translateX(-102%);transition:transform .2s;box-shadow:var(--shadow)}nav.toc.open{transform:none}.menu{display:inline-block;min-width:0}main{padding-top:14px}button{min-width:0}}
@media print{nav.toc,footer.turn,.bar{display:none}.shell{display:block}.page{display:block!important;box-shadow:none;break-after:page;min-height:0;margin-bottom:20px}body{background:#fff}}
</style></head><body>
<div class="shell">
<nav class="toc" id="toc" aria-label="Contents"><p class="brand">${esc(title)}</p><p class="tag">${esc(subtitle)}</p><ol>${pages.map((p, i) => `<li><a href="#${p.id}" data-i="${i}">${esc(p.title)}</a></li>`).join('')}</ol></nav>
<main><div class="bar" aria-hidden="true"><i id="bar"></i></div>
<div class="book" id="book">${pages.map((p, i) => `<article class="page" id="p-${p.id}" data-id="${p.id}" aria-label="${esc(p.title)}">${p.cover ? cover : `<header class="h"><span class="no">${String(i).padStart(2, '0')}</span><h2>${esc(p.title)}</h2><p>${esc(p.kicker ?? '')}</p></header>${p.body}`}</article>`).join('')}</div>
<footer class="turn"><button id="prev" type="button">&larr; Back</button><div class="count"><button class="menu" id="menu" type="button">Contents</button> <span id="count"></span></div><button id="next" type="button">Next &rarr;</button></footer></main></div>
<script>
(function(){var pages=[].slice.call(document.querySelectorAll('.page')),links=[].slice.call(document.querySelectorAll('nav.toc a')),toc=document.getElementById('toc'),cur=-1;
function show(i,push){i=Math.max(0,Math.min(pages.length-1,i));if(i===cur)return;var back=i<cur;pages.forEach(function(p,n){p.classList.toggle('on',n===i);p.classList.toggle('back',n===i&&back)});
links.forEach(function(a,n){if(n===i)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
document.getElementById('prev').disabled=i===0;document.getElementById('next').disabled=i===pages.length-1;
document.getElementById('count').textContent=i===0?'Cover':'Page '+i+' of '+(pages.length-1);document.getElementById('bar').style.width=(i/(pages.length-1)*100)+'%';
cur=i;toc.classList.remove('open');window.scrollTo(0,0);if(push!==false)history.replaceState(null,'','#'+pages[i].dataset.id)}
function fromHash(){var id=location.hash.slice(1),i=pages.findIndex(function(p){return p.dataset.id===id});show(i<0?0:i,false)}
document.getElementById('prev').onclick=function(){show(cur-1)};document.getElementById('next').onclick=function(){show(cur+1)};document.getElementById('menu').onclick=function(){toc.classList.toggle('open')};
links.forEach(function(a){a.onclick=function(e){e.preventDefault();show(+a.dataset.i)}});
document.addEventListener('keydown',function(e){if(e.altKey||e.ctrlKey||e.metaKey)return;if(e.key==='ArrowRight'||e.key==='PageDown')show(cur+1);else if(e.key==='ArrowLeft'||e.key==='PageUp')show(cur-1);else if(e.key==='Home')show(0);else if(e.key==='End')show(pages.length-1);else if(e.key==='Escape')toc.classList.remove('open')});
var x0=null,y0=null,book=document.getElementById('book');book.addEventListener('touchstart',function(e){x0=e.touches[0].clientX;y0=e.touches[0].clientY},{passive:true});
book.addEventListener('touchend',function(e){if(x0===null)return;var dx=e.changedTouches[0].clientX-x0,dy=e.changedTouches[0].clientY-y0;x0=null;if(Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)*1.5&&!e.target.closest('.scroll'))show(cur+(dx<0?1:-1))},{passive:true});
window.addEventListener('hashchange',fromHash);fromHash()})();
</script></body></html>
`;
    const finalHtml = html.replace(/<code>([^<]{1,30})<\/code>/g, '<code class="k">$1</code>');
    if (/[\u2013\u2014]/.test(html)) throw new Error('The manual text contains an em or en dash. Remove it from content.mjs.');
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, finalHtml);
    console.log(`Manual written: ${out} (${pages.length} pages, ${stats.toolCount} tools, ${stats.notes} notes)`);
}

main().catch((e) => {
    console.warn(`Manual NOT rebuilt: ${e instanceof Error ? e.message : String(e)}`);
});
