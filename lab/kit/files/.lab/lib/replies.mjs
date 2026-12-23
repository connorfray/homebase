// Connor's typed replies (PROTOCOL.md section 4, "Reply grammar").
// A reply is recorded only when the whole message is a reply the pending card offers.
// `stop` and `lane <x>` count at any time, since they only tighten.

import { LANES } from './lanes.mjs';

const FINDING_ID = '[A-Z][A-Z0-9]*-\\d+-\\d+';
const TEXT = '\\S(?:.*\\S)?';

// Every reply the lab knows: its id, the template a card shows, and the pattern the whole
// message must match. Named groups become the reply's fields.
const GRAMMAR = [
  { kind: 'go', template: 'go', pattern: 'go' },
  { kind: 'answers', template: 'answers <n><letter> ...', pattern: 'answers (?<answers>\\d+[a-z](?: \\d+[a-z])*)' },
  { kind: 'budget', template: 'budget +<N>', pattern: 'budget \\+(?<usd>\\d+(?:\\.\\d+)?)' },
  { kind: 'defer', template: 'defer <id> <issue>', pattern: `defer (?<id>${FINDING_ID}) (?<issue>${TEXT})` },
  { kind: 'refute', template: 'refute <id> <reason>', pattern: `refute (?<id>${FINDING_ID}) (?<reason>${TEXT})` },
  { kind: 'accept', template: 'accept <id> <reason>', pattern: `accept (?<id>${FINDING_ID}) (?<reason>${TEXT})` },
  { kind: 'not a fix', template: 'not a fix', pattern: 'not a fix' },
  { kind: 'gate change', template: 'gate change', pattern: 'gate change' },
  { kind: 'allow web', template: 'allow web', pattern: 'allow web' },
  {
    kind: 'diff-guard ok',
    template: 'diff-guard ok <rule>[,<rule>] <reason>',
    pattern: `diff-guard ok (?<rules>[a-z-]+(?:,[a-z-]+)*) (?<reason>${TEXT})`,
  },
  { kind: 'main red ok', template: 'main red ok <reason>', pattern: `main red ok (?<reason>${TEXT})` },
  {
    kind: 'review unavailable',
    template: 'review unavailable, accept <reason>',
    pattern: `review unavailable, accept (?<reason>${TEXT})`,
  },
  { kind: 'lesson yes', template: 'lesson yes <n,...>', pattern: 'lesson yes (?<numbers>\\d+(?:,\\d+)*)' },
  { kind: 'merge', template: 'merge', pattern: 'merge' },
  { kind: 'one more review', template: 'one more review', pattern: 'one more review' },
  { kind: 'stop', template: 'stop', pattern: 'stop', always: true },
  { kind: 'lane', template: 'lane <x>', pattern: `lane (?<lane>${LANES.join('|')})`, always: true },
];

export const REPLY_TEMPLATES = GRAMMAR.map((entry) => entry.template);
const byTemplate = new Map(GRAMMAR.map((entry) => [entry.template, entry]));

// Reads a whole message as a reply: {kind, text, always, ...fields}, or null. Space at
// the ends is ignored; anything else in the message, a second line included, makes it not
// a reply.
export function parseReply(message) {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  if (text.includes('\n') || text.includes('\r')) return null;
  for (const entry of GRAMMAR) {
    const m = new RegExp(`^${entry.pattern}$`).exec(text);
    if (m) return { kind: entry.kind, text, always: entry.always === true, ...(m.groups ?? {}) };
  }
  return null;
}

// The kind of reply a card's entry offers. A card may only offer replies from the
// grammar: anything else throws, so a card cannot invent a reply.
export function offeredKind(template) {
  const entry = byTemplate.get(template);
  if (!entry) throw new Error(`a card offers an unknown reply: ${template}`);
  return entry.kind;
}

// Decides what a message does, given the pending card ({id, replies}) or none.
//   isPaused  whether the change's budget is used up: `budget +<N>` then counts even before
//             a call was stopped and the pause's own card written
// Returns {record: true, reply, answersCard} or {record: false}.
export function judgeMessage(message, pendingCard, isPaused = false) {
  const reply = parseReply(message);
  if (reply === null) return { record: false };
  const offered = (pendingCard?.replies ?? []).map(offeredKind);
  // `stop` and `lane <x>` are listed on cards too, but never close one.
  if (reply.always) return { record: true, reply, answersCard: false };
  if (!offered.includes(reply.kind)) return isPaused && reply.kind === 'budget' ? { record: true, reply, answersCard: false } : { record: false };
  return { record: true, reply, answersCard: true };
}

// The task Connor gave with /lab, or null: "/lab add a dark mode switch".
// Other lab commands (/lab-resume, /lab-review ...) are not tasks.
export function taskOf(message) {
  if (typeof message !== 'string') return null;
  const m = /^\/lab[ \t]+(\S[\s\S]*)$/.exec(message.trim());
  return m ? m[1].trim() : null;
}
