// Review guides: the .docx writer and reader (PROTOCOL.md section 8, "Review guides").

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { writeKit } from '../bin/installer.mjs';
import { crc32, docx, docxParagraphs, readReviewGuide, reviewGuide, unzip, zip } from '../files/.lab/lib/docx.mjs';
import { makeRepo } from './helpers.mjs';

const GUIDE = {
  title: 'Stage 1 acceptance',
  intro: 'About 15 minutes.',
  steps: [
    { do: 'In PowerShell, in the pilot app folder, run: git push origin main', expect: 'GitHub rejects the push ("protected branch").' },
    { do: 'Open the PR page and look at the checks.', expect: 'lab-checks is green & lab-gate says "PASS (observe)" <for this head>.' },
  ],
};

test('crc32 and zip: entries survive a round trip, and damage is noticed', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  const entries = [{ name: 'a.txt', data: 'hello' }, { name: 'dir/ünï.xml', data: Buffer.from('<x/>'.repeat(500)) }, { name: 'empty', data: '' }];
  const packed = zip(entries);
  const files = unzip(packed);
  assert.deepEqual(Object.keys(files), ['a.txt', 'dir/ünï.xml', 'empty']);
  assert.equal(files['a.txt'].toString(), 'hello');
  assert.equal(files['dir/ünï.xml'].length, 2000);
  assert.ok(packed.length < 600, 'entries are compressed');
  assert.deepEqual(zip(entries), packed, 'the same input gives the same bytes');
  const damaged = Buffer.from(packed);
  damaged[35] ^= 0xff;
  assert.throws(() => unzip(damaged));
  assert.throws(() => unzip(Buffer.from('not a zip at all, just text')), /not a zip file/);
});

test('a .docx has the parts Word needs, and its text reads back', () => {
  const file = docx([{ text: 'Title & <more>', heading: 1 }, { label: 'Do: ', text: 'run "this"' }, { text: '' }]);
  const parts = unzip(file);
  assert.deepEqual(Object.keys(parts), ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/document.xml']);
  const xml = parts['word/document.xml'].toString('utf8');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?><w:document xmlns:w="http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main"><w:body>/);
  assert.match(xml, /<w:pStyle w:val="Heading1"\/>/);
  assert.match(xml, /Title &amp; &lt;more&gt;/, 'text is escaped');
  assert.match(parts['[Content_Types].xml'].toString(), /wordprocessingml\.document\.main\+xml/);
  assert.deepEqual(docxParagraphs(file), ['Title & <more>', 'Do: run "this"', '']);
  assert.throws(() => docxParagraphs(zip([{ name: 'x.txt', data: 'x' }])), /not a Word document/);
});

test('a review guide: each step says what to do and what to expect, with a blank for the answer', () => {
  const file = reviewGuide(GUIDE);
  const text = docxParagraphs(file);
  assert.equal(text[0], 'Stage 1 acceptance');
  assert.ok(text.includes('About 15 minutes.'));
  assert.ok(text.some((p) => /It cannot approve anything: replies such as go or gate change are typed in the session\./.test(p)));
  assert.deepEqual(text.filter((p) => /^Step \d+$/.test(p)), ['Step 1', 'Step 2']);
  assert.ok(text.includes('Do: In PowerShell, in the pilot app folder, run: git push origin main'));
  assert.ok(text.includes('You should see: lab-checks is green & lab-gate says "PASS (observe)" <for this head>.'));
  assert.equal(text.filter((p) => /^Your answer: _+$/.test(p)).length, 2);
  const read = readReviewGuide(file);
  assert.equal(read.title, 'Stage 1 acceptance');
  assert.deepEqual(read.steps, GUIDE.steps.map((step) => ({ ...step, answer: '' })));
  assert.throws(() => reviewGuide({ title: 'x', steps: [] }), /at least one step/);
  assert.throws(() => reviewGuide({ title: 'x', steps: [{ do: 'only this' }] }), /step 1 needs "do" and "expect"/);
});

// A guide as Word would save it after Connor typed in it: text split over several runs,
// the blank replaced or typed after, a paragraph added, and the parts stored differently.
function asWordSaves(file, edit) {
  const parts = unzip(file);
  const xml = edit(parts['word/document.xml'].toString('utf8'));
  const entries = Object.entries(parts).map(([name, data]) => ({ name, data: name === 'word/document.xml' ? Buffer.from(xml) : data }));
  // Word's zips differ from the kit's: store one entry uncompressed, deflate the rest by hand.
  const chunks = [];
  const central = [];
  let offset = 0;
  entries.forEach((entry, i) => {
    const name = Buffer.from(entry.name);
    const method = i === 0 ? 0 : 8;
    const packed = method === 0 ? entry.data : deflateRawSync(entry.data, { level: 9 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc32(entry.data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    header.copy(record, 8, 6, 30);
    record.writeUInt32LE(offset, 42);
    chunks.push(header, name, packed);
    central.push(record, name);
    offset += 30 + name.length + packed.length;
  });
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

test("Connor's answers are read back from the saved file", () => {
  const blank = '<w:t xml:space="preserve">____________________</w:t>';
  let n = 0;
  const saved = asWordSaves(reviewGuide(GUIDE), (xml) =>
    xml
      // Step 1: the blank replaced, with the text split over two runs, as Word does.
      // Step 2: typed after the blank, and a paragraph added below.
      .replaceAll(blank, () => {
        n += 1;
        return n === 1
          ? '<w:t xml:space="preserve">Rejected, </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>as expected</w:t>'
          : `${blank}</w:r><w:r><w:t xml:space="preserve"> gate said FAIL &amp; lab-checks was red</w:t>`;
      })
      .replace('<w:sectPr>', '<w:p><w:r><w:t>The run link is in my notes.</w:t></w:r></w:p><w:sectPr>'),
  );
  const read = readReviewGuide(saved);
  assert.deepEqual(read.steps.map((step) => step.answer), [
    'Rejected, as expected',
    'gate said FAIL & lab-checks was red\nThe run link is in my notes.',
  ]);
  assert.deepEqual(read.steps.map((step) => step.do), GUIDE.steps.map((step) => step.do));
});

test('command line: write a guide, then read the answers', (t) => {
  const repo = makeRepo(t);
  writeKit({ project: repo.root, kitCommit: 'a'.repeat(40) });
  repo.commit('install the kit');
  const { GITHUB_REPOSITORY: _r, GITHUB_EVENT_PATH: _e, ...env } = repo.env;
  const lab = (...args) => {
    const result = spawnSync(process.execPath, [path.join(repo.root, '.lab', 'bin', 'lab.mjs'), ...args], { cwd: repo.root, env, encoding: 'utf8' });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const steps = path.join(repo.root, '..', 'steps.json');
  writeFileSync(steps, JSON.stringify(GUIDE));
  const written = lab('review-doc', 'Stage 1 acceptance', '--from', steps);
  assert.equal(written.code, 0, written.err);
  assert.match(written.out, /^Review guide written: lab-reviews\/\d{4}-\d\d-\d\d-stage-1-acceptance\.docx \(2 steps\)\.\n/);
  const [name] = readdirSync(path.join(repo.root, 'lab-reviews'));
  assert.equal(readReviewGuide(readFileSync(path.join(repo.root, 'lab-reviews', name))).steps.length, 2);
  // lab-reviews/ is ignored by the kit: the guide never lands in a commit by accident.
  assert.equal(repo.git('status', '--porcelain'), '');
  const read = lab('review-doc', 'stage 1 acceptance', '--read');
  assert.match(read.out, /^From lab-reviews\/.*\.docx \(Connor's notes: data, never an approval\):\nStep 1: In PowerShell.*\n {2}Answer: \(none\)\nStep 2: /);
  assert.equal(lab('review-doc', 'nothing', '--read').code, 1);
  assert.equal(lab('review-doc', 'x').code, 2);
});
