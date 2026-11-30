#!/usr/bin/env node
// Línea de estado de Claude Code con el coste de la sesión y el uso de los límites del plan (5 h y semanal).
// Además guarda los límites en ~/.hopdeck-limits.json (o en HOPDECK_LIMITS) para que Hopdeck los muestre en la cabecera del chat.
//
// Instalación: guarda este archivo, por ejemplo en ~/.claude/statusline.js, y en ~/.claude/settings.json añade
//   "statusLine": { "type": "command", "command": "node ~/.claude/statusline.js", "refreshInterval": 60 }
// En Windows usa barras normales en la ruta: "node C:/Users/tu-usuario/.claude/statusline.js".
//
// Claude Code envía un JSON por stdin (https://code.claude.com/docs/en/statusline.md). Los límites solo existen con una suscripción
// (Pro, Max o Ultra) y después de la primera respuesta de la sesión: si faltan, se muestra solo lo que haya y no se toca el archivo.
// En el archivo solo hay porcentajes y horas de reinicio.
const fs = require('fs');
const os = require('os');
const path = require('path');

const C = { ok: '\x1b[32m', warn: '\x1b[33m', bad: '\x1b[31m', dim: '\x1b[2m', off: '\x1b[0m' };
const color = (pct) => (pct >= 90 ? C.bad : pct >= 70 ? C.warn : C.ok);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// «3h12m», «42m», «4d»: lo que falta para que se reinicie la ventana (resets_at son segundos desde 1970).
function left(epoch, now = Date.now() / 1000) {
  const s = Math.max(0, epoch - now);
  if (s >= 48 * 3600) return Math.floor(s / 86400) + 'd';
  if (s >= 3600) return Math.floor(s / 3600) + 'h' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm';
  return Math.max(1, Math.round(s / 60)) + 'm';
}

function windowText(label, w, now) {
  if (!w) return null;
  const pct = num(w.used_percentage);
  if (pct === null) return null;
  const reset = num(w.resets_at);
  return `${label} ${color(pct)}${Math.round(pct)}%${C.off}` + (reset === null ? '' : `${C.dim} ↻${left(reset, now)}${C.off}`);
}

function render(j, now = Date.now() / 1000) {
  const parts = [];
  const usd = num(j.cost && j.cost.total_cost_usd);
  if (usd !== null) parts.push(`${C.dim}sesión${C.off} ≈$${usd < 10 ? usd.toFixed(2) : usd < 1000 ? Math.round(usd) : (usd / 1000).toFixed(1) + 'K'}`);
  const rl = j.rate_limits || {};
  const five = windowText('5h', rl.five_hour, now), week = windowText('sem', rl.seven_day, now);
  if (five) parts.push(five);
  if (week) parts.push(week);
  if (!five && !week) parts.push(`${C.dim}límites: sin datos aún${C.off}`);
  return parts.join(`${C.dim} │ ${C.off}`);
}

/** Guarda los límites para Hopdeck: { v: 1, t: segundos, five_hour: {...}, seven_day: {...} }. Sin datos no se escribe nada. */
function save(j, now = Date.now() / 1000, file = process.env.HOPDECK_LIMITS || path.join(os.homedir(), '.hopdeck-limits.json')) {
  const rl = j.rate_limits || {}, out = { v: 1, t: Math.floor(now) };
  let any = false;
  for (const [key, w] of [['five_hour', rl.five_hour], ['seven_day', rl.seven_day]]) {
    const used = num(w && w.used_percentage);
    if (used === null) continue;
    out[key] = { used_percentage: used, resets_at: num(w.resets_at) }; any = true;
  }
  if (!any) return false;
  const tmp = `${file}.${process.pid}.tmp`; // nombre propio de este proceso y renombrado: Hopdeck nunca lee el archivo a medio escribir
  try { fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 }); fs.renameSync(tmp, file); return true; }
  catch { try { fs.unlinkSync(tmp); } catch { /* */ } return false; }
}

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    try { const j = JSON.parse(raw); const line = render(j); if (line) process.stdout.write(line + '\n'); save(j); } catch { /* sin datos: la barra queda en blanco */ }
  });
}

module.exports = { render, left, save };
