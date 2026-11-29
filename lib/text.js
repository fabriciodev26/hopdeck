'use strict';
// Texto: nombres de carpeta, rutas cortas, búsqueda difusa y ajuste de línea.
const os = require('os');
const path = require('path');
const { strW } = require('./style');

const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
function samePath(a, b, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  a = paths.resolve(a); b = paths.resolve(b);
  return platform === 'win32' || platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
const tidy = (s) => s.replace(/\s+/g, ' ').trim();
const home = os.homedir();
function shortPath(p, { home: h = home, platform = process.platform } = {}) {
  const win = platform === 'win32', prefix = p.slice(0, h.length), next = p[h.length];
  const matches = win ? prefix.toLowerCase() === h.toLowerCase() : prefix === h;
  return matches && (p.length === h.length || next === '/' || (win && next === '\\')) ? '~' + p.slice(h.length) : p;
}

/**
 * Minúsculas y sin acentos («Visión» → «vision», «ñ» → «n»). Cada letra se pliega por separado, así el resultado mide lo mismo
 * que el original y una posición encontrada en uno vale para el otro (hace falta para resaltar las coincidencias).
 */
function fold(s) {
  let o = '';
  for (const ch of String(s)) {
    const b = Array.from(ch.normalize('NFD'))[0] || ch, l = b.toLowerCase();
    o += l.length === b.length ? l : b;
  }
  return o;
}
/** Palabras de una búsqueda, ya plegadas. */
const queryWords = (q) => fold(q).split(/\s+/).filter(Boolean);
/** ¿Aparecen todas las palabras (en cualquier orden) en el texto ya plegado? */
const matchWords = (ws, folded) => ws.every((w) => folded.includes(w));

/** Coincidencia difusa: cada palabra de la consulta debe aparecer como subsecuencia. -1 si no coincide. */
const fuzzy = (q, text) => fuzzyWords(queryWords(q), fold(text));
function fuzzyWords(words, t) {
  let total = 0;
  for (const term of words) {
    let pos = -1, run = 0, score = 0;
    const sub = t.indexOf(term);
    if (sub >= 0) { total += 10 + term.length * 3 - Math.min(sub, 30) / 3; continue; }
    for (const ch of term) {
      const i = t.indexOf(ch, pos + 1);
      if (i < 0) return -1;
      run = i === pos + 1 ? run + 1 : 0; score += 1 + run; pos = i;
    }
    total += score;
  }
  return total;
}

function wrapText(text, width) {
  const out = []; let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (strW(w) > width) { // palabra más larga que la línea
      if (line) { out.push(line); line = ''; }
      let piece = ''; for (const ch of w) { if (strW(piece + ch) > width) break; piece += ch; }
      out.push(piece); w = w.slice(piece.length);
    }
    if (!line) line = w; else if (strW(line + ' ' + w) <= width) line += ' ' + w; else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out;
}

module.exports = { samePath, baseName, tidy, home, shortPath, fold, queryWords, matchWords, fuzzy, fuzzyWords, wrapText };
