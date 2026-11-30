'use strict';
const { StringDecoder } = require('string_decoder');

const ESC = '\x1b', PASTE = ESC + '[200~', END = ESC + '[201~';

function tokenEnd(s, i) {
  const ch = s[i + 1];
  if (ch === undefined) return -1;
  if (ch === '[' || ch === 'O') {
    let j = i + 2;
    if (ch === '[' && s[j] === '[') { // F1–F5 en la consola de Linux
      if (s[j + 1] === undefined) return -1;
      if (/[A-E]/.test(s[j + 1])) return j + 2;
    }
    while (j < s.length && /[ -?]/.test(s[j])) j++;
    if (j === s.length) return -1;
    if (!/[@-~]/.test(s[j])) return j;
    if (s.startsWith(PASTE, i)) {
      const end = s.indexOf(END, j + 1);
      return end < 0 ? -1 : end + END.length;
    }
    return j + 1;
  }
  if (ch === ']' || ch === 'P') {
    const end = /\x07|\x1b\\/.exec(s.slice(i + 2));
    return end ? i + 2 + end.index + end[0].length : -1;
  }
  const code = s.codePointAt(i + 1);
  return i + (code < 32 || code === 127 ? 1 : code > 0xffff ? 3 : 2);
}

function createInput({ onFlush = () => {}, delay = 25, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const decoder = new StringDecoder('utf8');
  let pending = '', timer;
  function cancel() { if (timer !== undefined) { clearTimer(timer); timer = undefined; } }
  function feed(chunk) {
    cancel();
    const s = pending + decoder.write(chunk), tokens = [];
    let i = 0;
    while (i < s.length) {
      const end = s[i] === ESC ? tokenEnd(s, i) : i + (s.codePointAt(i) > 0xffff ? 2 : 1);
      if (end < 0) break;
      tokens.push(s.slice(i, end)); i = end;
    }
    pending = s.slice(i);
    if (pending) {
      timer = setTimer(() => { const token = pending; pending = ''; timer = undefined; onFlush([token]); }, delay);
      timer?.unref?.();
    }
    return tokens;
  }
  return { feed, reset() { cancel(); pending = ''; decoder.end(); } };
}

module.exports = { createInput, PASTE, END };
