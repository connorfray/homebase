// The lab's one list of secret patterns (PROTOCOL.md section 5), used by
// `lab check secrets` in sessions and CI. It is a net, not a guarantee: gitleaks runs
// beside it in CI, and homebase-lab scans again before anything leaves for another lab.

export const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{20,}/, 'an API key'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'a cloud access key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token'],
  [/\btskey-[A-Za-z0-9-]{10,}/, 'a Tailscale key'],
  [/(\d{6}-){7}\d{6}/, 'a BitLocker recovery key'],
  // A quoted literal assigned to a name that says it is a secret.
  [
    /\b(pass(word|wd|code|phrase)?|pwd|secret|token|api[_-]?key|client[_-]?secret|auth[_-]?key)\w*["']?\s*[:=]\s*(["'`])(?!\3)([^"'`\s]{8,})\3/i,
    'a password, key or token written into the code',
  ],
];

// Values that stand in for a secret without being one.
const PLACEHOLDER = /^(your[_-]|my[_-]|x{4,}|\*{4,}|\.{3,}|example|changeme|change[_-]me|placeholder|dummy|redacted|todo|test[_-]?(token|secret|key|password)?$|<[^>]*>$|\$\{|process\.env|import\.meta\.env|env\.)/i;

function redact(match) {
  return match.length <= 8 ? '*'.repeat(match.length) : `${match.slice(0, 4)}…${'*'.repeat(4)}`;
}

// The secrets in a piece of text: [{what, line, shown}], where `line` counts from 1 and
// `shown` is a redacted form that is safe to print.
export function scanText(text) {
  const found = [];
  String(text)
    .split('\n')
    .forEach((content, index) => {
      for (const [pattern, what] of SECRET_PATTERNS) {
        const m = pattern.exec(content);
        if (!m) continue;
        // For the assignment pattern the value is the last group: skip stand-ins.
        const literal = what.endsWith('into the code') ? m[m.length - 1] : null;
        if (literal !== null && PLACEHOLDER.test(literal)) continue;
        found.push({ what, line: index + 1, shown: redact(literal ?? m[0]) });
        break;
      }
    });
  return found;
}

// The secrets on the added lines of a parsed diff: [{file, line, what, shown}].
export function scanDiff(files) {
  const found = [];
  for (const file of files) {
    for (const added of file.added) {
      for (const hit of scanText(added.text)) {
        found.push({ file: file.path, line: added.line, what: hit.what, shown: hit.shown });
      }
    }
  }
  return found;
}
