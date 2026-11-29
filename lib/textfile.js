'use strict';
const fs = require('fs');

const BOMS = { utf8: Buffer.from([0xef, 0xbb, 0xbf]), utf16le: Buffer.from([0xff, 0xfe]), utf16be: Buffer.from([0xfe, 0xff]) };
function readText(file) {
  const bytes = fs.readFileSync(file);
  const detected = Object.keys(BOMS).find((key) => bytes.subarray(0, BOMS[key].length).equals(BOMS[key]));
  const encoding = detected || 'utf8', bom = Boolean(detected);
  const body = bytes.subarray(bom ? BOMS[encoding].length : 0);
  const text = encoding === 'utf16be' ? Buffer.from(body).swap16().toString('utf16le') : body.toString(encoding);
  return { text, encoding, bom, eol: text.match(/\r?\n/)?.[0] || '\n' };
}
function writeText(file, text, { encoding = 'utf8', bom = false } = {}) {
  const body = encoding === 'utf16be' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, encoding);
  fs.writeFileSync(file, bom ? Buffer.concat([BOMS[encoding], body]) : body);
}

module.exports = { readText, writeText };
