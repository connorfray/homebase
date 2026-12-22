// Merging the kit's `merge/` files into a project's own files (PROTOCOL.md section 12).
// These files belong to the project, so the kit's part is merged in by key and the rest
// is kept. Each function is pure and idempotent: merging twice gives the same text, which
// lets the gate recompute what an install or update should have written.

// What the kit's hooks name: a script of the lab, or the variables of code-widget, Connor's
// monitor of running sessions, whose hooks the kit brings along.
const KIT_HOOK = /\.lab\/hooks\/|\bCODE_WIDGET_/;
const BLOCK_OPEN = '<!-- lab-kit -->';
const BLOCK_CLOSE = '<!-- /lab-kit -->';
const LINES_OPEN = '# lab-kit: begin';
const LINES_CLOSE = '# lab-kit: end';

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Reads a JSON file of the project's. Some Windows editors put a byte order mark in front.
export const parseJson = (text) => JSON.parse(String(text).replace(/^\uFEFF/, ''));

const isKitHook = (hook) => [hook?.command, ...(hook?.args ?? [])].some((part) => typeof part === 'string' && KIT_HOOK.test(part));

// The project's own part of the hook groups of one event: the kit's hooks are taken out,
// and a group that held nothing else goes with them.
function ownGroups(groups) {
  return (Array.isArray(groups) ? groups : []).flatMap((group) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some(isKitHook)) return [group];
    const hooks = group.hooks.filter((hook) => !isKitHook(hook));
    return hooks.length > 0 ? [{ ...group, hooks }] : [];
  });
}

// .claude/settings.json: the project's settings with the kit's merged in.
//   hooks             the project's own hooks are kept; the kit's groups replace the kit's
//                     hooks from an older release
//   permissions.deny  the union: the project's rules, then the kit's that are missing
//   env               the kit's values win, key by key
//   everything else   the kit's top-level values win; the project's other keys are kept
export function mergeSettings(existing, lab) {
  if (!isPlainObject(existing) || !isPlainObject(lab)) throw new TypeError('settings must be objects');
  const merged = { ...existing };
  for (const [key, value] of Object.entries(lab)) {
    if (!['hooks', 'permissions', 'env'].includes(key)) merged[key] = value;
  }

  const hooks = { ...(isPlainObject(existing.hooks) ? existing.hooks : {}) };
  for (const event of new Set([...Object.keys(hooks), ...Object.keys(lab.hooks ?? {})])) {
    const groups = [...ownGroups(hooks[event]), ...(lab.hooks?.[event] ?? [])];
    if (groups.length > 0) hooks[event] = groups;
    else delete hooks[event];
  }
  merged.hooks = hooks;

  const permissions = { ...(isPlainObject(existing.permissions) ? existing.permissions : {}) };
  const deny = Array.isArray(permissions.deny) ? permissions.deny : [];
  permissions.deny = [...deny, ...(lab.permissions?.deny ?? []).filter((rule) => !deny.includes(rule))];
  merged.permissions = permissions;

  merged.env = { ...(isPlainObject(existing.env) ? existing.env : {}), ...(lab.env ?? {}) };
  return merged;
}

// Where each file of the kit's merge/ folder goes, and how it is merged into what the
// project already has there. The installer writes these files with it, and the gate
// recomputes them with it for a kit PR.
//   merge(existing, lab)  existing is the project's text, or null when it has no such file
export const MERGE_TARGETS = {
  '.claude/settings.json': { source: 'settings.lab.json', merge: (existing, lab) => `${JSON.stringify(mergeSettings(existing ? parseJson(existing) : {}, JSON.parse(lab)), null, 2)}\n` },
  'CLAUDE.md': { source: 'CLAUDE.lab.md', merge: (existing, lab) => mergeClaudeMd(existing ?? '', lab) },
  '.gitignore': { source: 'gitignore.lab', merge: (existing, lab) => mergeLines(existing ?? '', lab) },
  '.gitattributes': { source: 'gitattributes.lab', merge: (existing, lab) => mergeLines(existing ?? '', lab) },
};

// The reverse of mergeSettings, for `uninstall`: the kit's hooks, deny rules, env
// values and switches are taken out, and the project's own settings stay.
export function unmergeSettings(existing, lab) {
  const result = { ...existing };
  for (const key of Object.keys(lab)) {
    if (!['hooks', 'permissions', 'env'].includes(key) && result[key] === lab[key]) delete result[key];
  }
  const hooks = {};
  for (const [event, groups] of Object.entries(existing.hooks ?? {})) {
    const own = ownGroups(groups);
    if (own.length > 0) hooks[event] = own;
  }
  if (Object.keys(hooks).length > 0) result.hooks = hooks;
  else delete result.hooks;
  if (isPlainObject(existing.permissions)) {
    const deny = (existing.permissions.deny ?? []).filter((rule) => !(lab.permissions?.deny ?? []).includes(rule));
    result.permissions = { ...existing.permissions, deny };
    if (deny.length === 0) delete result.permissions.deny;
    if (Object.keys(result.permissions).length === 0) delete result.permissions;
  }
  if (isPlainObject(existing.env)) {
    const env = Object.fromEntries(Object.entries(existing.env).filter(([key, value]) => lab.env?.[key] !== value));
    if (Object.keys(env).length > 0) result.env = env;
    else delete result.env;
  }
  return result;
}

// Takes a marked block or section out again. The text around it stays.
export function unmergeMarked(existing, open, close) {
  const text = String(existing ?? '').replace(/\r\n/g, '\n');
  const start = text.indexOf(open);
  const end = text.indexOf(close, start);
  if (start < 0 || end < start) return text;
  const before = text.slice(0, start).replace(/\n+$/, '\n');
  const after = text.slice(end + close.length).replace(/^\n+/, '');
  const joined = `${before}${before !== '' && after !== '' ? '\n' : ''}${after}`;
  return joined.trim() === '' ? '' : joined;
}
export const unmergeClaudeMd = (existing) => unmergeMarked(existing, BLOCK_OPEN, BLOCK_CLOSE);
export const unmergeLines = (existing) => unmergeMarked(existing, LINES_OPEN, LINES_CLOSE);

// CLAUDE.md: the kit's marked block replaces the block that is there, or is added at the
// end. The project's own text is kept as it is.
export function mergeClaudeMd(existing, block) {
  const text = String(existing ?? '').replace(/\r\n/g, '\n');
  const kit = String(block).replace(/\r\n/g, '\n').trim();
  if (!kit.startsWith(BLOCK_OPEN) || !kit.endsWith(BLOCK_CLOSE)) {
    throw new Error('the kit block must start and end with its markers');
  }
  const open = text.indexOf(BLOCK_OPEN);
  const close = text.indexOf(BLOCK_CLOSE, open);
  if (open >= 0 && close > open) {
    return text.slice(0, open) + kit + text.slice(close + BLOCK_CLOSE.length);
  }
  if (open >= 0 || text.includes(BLOCK_CLOSE)) {
    throw new Error('CLAUDE.md holds half a lab-kit block: fix it by hand first');
  }
  return text.trim() === '' ? `${kit}\n` : `${text.replace(/\s+$/, '')}\n\n${kit}\n`;
}

// .gitignore and .gitattributes: the kit's lines sit in a marked section, which replaces
// the section that is there or is added at the end.
export function mergeLines(existing, labLines) {
  const text = String(existing ?? '').replace(/\r\n/g, '\n');
  const lines = String(labLines)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim() !== '');
  const section = [LINES_OPEN, ...lines, LINES_CLOSE].join('\n');
  const open = text.indexOf(LINES_OPEN);
  const close = text.indexOf(LINES_CLOSE, open);
  if (open >= 0 && close > open) {
    return text.slice(0, open) + section + text.slice(close + LINES_CLOSE.length);
  }
  if (open >= 0 || text.includes(LINES_CLOSE)) {
    throw new Error('the file holds half a lab-kit section: fix it by hand first');
  }
  return text.trim() === '' ? `${section}\n` : `${text.replace(/\s+$/, '')}\n\n${section}\n`;
}
