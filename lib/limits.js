'use strict';
// Límites de uso del plan (ventana de 5 h y semanal) para la cabecera del chat.
// Claude Code solo entrega estos datos a su línea de estado (https://code.claude.com/docs/en/statusline.md): el script de docs/claude-statusline.js
// los guarda en un archivo pequeño y este módulo lo lee. Son porcentajes y horas de reinicio, nada más; por eso el archivo es privado (0600).
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = process.env.HOPDECK_LIMITS || path.join(os.homedir(), '.hopdeck-limits.json');
// La línea de estado vuelve a escribir el archivo cada minuto mientras haya una sesión abierta: si lleva más de esto parado,
// no hay ninguna y el dato podría estar muy desfasado (el uso también sube desde claude.ai u otros equipos), así que no se muestra.
const MAX_AGE_S = 15 * 60, READ_EVERY_MS = 5000;

const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null);

/** Texto del archivo → { five, week } con { pct, resets } en cada ventana vigente, o null. Una ventana cuyo reinicio ya pasó se descarta. */
function parseLimits(text, now = Date.now() / 1000) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  if (!j || j.v !== 1 || typeof j.t !== 'number' || now - j.t > MAX_AGE_S || j.t - now > 3600) return null;
  const win = (w) => {
    const p = w && pct(w.used_percentage);
    if (p === null || p === undefined) return null;
    const resets = typeof w.resets_at === 'number' && Number.isFinite(w.resets_at) ? w.resets_at : null;
    return resets !== null && resets <= now ? null : { pct: p, resets };
  };
  const five = win(j.five_hour), week = win(j.seven_day);
  return five || week ? { five, week } : null;
}

let memo = { at: -Infinity, file: null, value: null };
/** Lectura con memoria de unos segundos: se llama al dibujar cada cuadro. */
function readLimits({ file = FILE, now = Date.now(), read = fs.readFileSync } = {}) {
  if (memo.file === file && now - memo.at < READ_EVERY_MS) return memo.value;
  let value = null;
  try { value = parseLimits(read(file, 'utf8'), now / 1000); } catch { /* sin archivo: no hay datos */ }
  memo = { at: now, file, value };
  return value;
}
const forgetLimits = () => { memo = { at: -Infinity, file: null, value: null }; };

/** 23.4 → «23%». */
const fmtPct = (p) => Math.round(p) + '%';

module.exports = { FILE, MAX_AGE_S, parseLimits, readLimits, forgetLimits, fmtPct };
