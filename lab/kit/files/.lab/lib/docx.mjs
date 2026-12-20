// A small .docx writer and reader for the lab's review guides (PROTOCOL.md section 8,
// "Review guides"). A .docx is a zip of XML. The kit's scripts stay dependency-free, so
// this writes the zip itself and reads one back with Node's built-in zlib (Word saves its
// files compressed).

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Builds a zip from [{name, data}]. Entries are deflated, with a fixed date, so the same
// input gives the same bytes.
export function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const packed = deflateRawSync(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // version needed
    header.writeUInt16LE(0x0800, 6); // names are UTF-8
    header.writeUInt16LE(8, 8); // deflate
    header.writeUInt16LE(0, 10); // time
    header.writeUInt16LE(0x21, 12); // date: 1980-01-01
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    parts.push(header, name, packed);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    header.copy(record, 8, 6, 30); // flags through name length
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

// Reads a zip: {name: Buffer}. It goes by the central directory, as Word's files need
// (their local headers may leave the sizes out), and checks each entry's CRC.
export function unzip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip file');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip directory is damaged');
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const packedSize = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    const dataAt = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const packed = buffer.subarray(dataAt, dataAt + packedSize);
    let data;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed);
    else throw new Error(`${name}: unsupported zip compression`);
    if (crc32(data) !== crc) throw new Error(`${name}: the zip entry is damaged`);
    files[name] = data;
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unescapeXml = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const run = (text, { bold = false } = {}) =>
  `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
const paragraph = (runs, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${runs}</w:p>`;

export const ANSWER_LABEL = 'Your answer: ';
const BLANK = '____________________';

// A .docx from paragraphs: [{text, heading?: 1 | 2, label?: bold text put before it}].
export function docx(paragraphs) {
  const body = paragraphs
    .map((p) => paragraph(`${p.label ? run(p.label, { bold: true }) : ''}${run(p.text)}`, p.heading ? `Heading${p.heading}` : undefined))
    .join('');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const heading = (id, size) =>
    `<w:style w:type="paragraph" w:styleId="Heading${id}"><w:name w:val="heading ${id}"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return zip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
    {
      name: 'word/styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${ns}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:sz w:val="22"/></w:rPr></w:style>${heading(1, 32)}${heading(2, 26)}</w:styles>`,
    },
    {
      name: 'word/document.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${ns}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`,
    },
  ]);
}

// The text of each paragraph of a .docx, in order.
export function docxParagraphs(buffer) {
  const xml = unzip(buffer)['word/document.xml'];
  if (!xml) throw new Error('not a Word document');
  const paragraphs = [];
  for (const p of xml.toString('utf8').matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const text = [...p[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)].map((m) => (m[1] === undefined ? ' ' : unescapeXml(m[1]))).join('');
    paragraphs.push(text);
  }
  return paragraphs;
}

// A review guide: steps Connor works through in order. Each step says what to open or
// run and what he should see, with a blank right there for his answer.
//   guide  {title, intro?, steps: [{do, expect}]}
export function reviewGuide(guide) {
  if (typeof guide?.title !== 'string' || !Array.isArray(guide.steps) || guide.steps.length === 0) {
    throw new Error('a review guide needs a title and at least one step');
  }
  const paragraphs = [{ text: guide.title, heading: 1 }];
  if (guide.intro) paragraphs.push({ text: guide.intro });
  paragraphs.push({ text: 'Work through the steps in order. Type your answer after each "Your answer:", or note anything that looks wrong. Save the file when you are done and tell Claude.' });
  paragraphs.push({ text: 'This file collects findings and notes. It cannot approve anything: replies such as go or gate change are typed in the session.' });
  guide.steps.forEach((step, i) => {
    if (typeof step?.do !== 'string' || typeof step?.expect !== 'string') throw new Error(`step ${i + 1} needs "do" and "expect"`);
    paragraphs.push({ text: `Step ${i + 1}`, heading: 2 });
    paragraphs.push({ label: 'Do: ', text: step.do });
    paragraphs.push({ label: 'You should see: ', text: step.expect });
    paragraphs.push({ label: ANSWER_LABEL, text: BLANK });
  });
  return docx(paragraphs);
}

// Reads a review guide back, as Connor saved it: {title, steps: [{do, expect, answer}]}.
// An answer is whatever he typed after "Your answer:", with the blank's underscores gone.
export function readReviewGuide(buffer) {
  const paragraphs = docxParagraphs(buffer);
  const steps = [];
  let current = null;
  for (const text of paragraphs) {
    if (/^Step \d+$/.test(text.trim())) {
      current = { do: '', expect: '', answer: '' };
      steps.push(current);
    } else if (current === null) {
      // the title and the introduction
    } else if (text.startsWith('Do: ')) {
      current.do = text.slice(4).trim();
    } else if (text.startsWith('You should see: ')) {
      current.expect = text.slice(16).trim();
    } else if (text.startsWith(ANSWER_LABEL.trim())) {
      current.answer = text.slice(ANSWER_LABEL.trim().length).replace(/_+/g, ' ').trim();
    } else if (text.trim() !== '') {
      // A paragraph he added under a step belongs to that step's answer.
      current.answer = `${current.answer}\n${text.trim()}`.trim();
    }
  }
  return { title: paragraphs[0] ?? '', steps };
}
