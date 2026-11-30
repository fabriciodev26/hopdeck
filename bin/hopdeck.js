#!/usr/bin/env node
'use strict';
/**
 * Hopdeck
 * Selector visual de proyectos y sesiones para Claude Code.
 * Claude Code y Codex CLI en una misma interfaz de terminal.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const readline = require('readline');
const { StringDecoder } = require('string_decoder');
let provider;
try { provider = require('../lib/provider'); }
catch (err) { if (require.main !== module) throw err; console.error(err.message); process.exit(2); }
const codexHistory = () => require('../lib/codex-history');
const closeCodexHistory = () => { if (provider.isCodex) codexHistory().close(); };
const providerSetup = require('../lib/provider-setup');

const { LANG, T } = require('../lib/i18n');
const { showWelcome } = require('../lib/welcome');
const { rgbTo256, TRUE, NOCOL, LIGHT, setTheme, isLight, fg, bg, R, C, cw, strW, fit, clean } = require('../lib/style');
const mascot = require('../lib/mascot');
const stats = require('../lib/stats');
const limits = require('../lib/limits');
const { samePath, baseName, tidy, home, shortPath, fold, queryWords, matchWords, fuzzy, fuzzyWords, wrapText } = require('../lib/text');
const hist = require('../lib/history');
const { CONFIG_DIR, CACHE_FILE, textOf, isType, cacheLoad, cacheSave, readSession, decodeDir, projectDirs, buildProject, beginScan, endScan } = hist;
const images = require('../lib/images');
const { urlAt, openUrl, spawnOpener } = require('../lib/links');
const { LRU } = require('../lib/lru');
const { createImageWorker } = require('../lib/image-worker');
const imageWorker = createImageWorker();
const gitlib = require('../lib/git');
const deepsearch = require('../lib/deepsearch');
const { createBackground, coalesceMouse } = require('../lib/background');
const { collectImages, decodePNG, decodeImage, scaleBox, fitSize, halfBlocks } = images;
const { parseKeys, KEYMAP, printable, editBuf, normalizeKeys, isCopyKey } = require('../lib/keys');
const { stripJsonc, wtCtrlV, wtSettingsFile } = require('../lib/windows-terminal');

const { cmdLine } = require('../lib/winshell');
const { writeJsonAtomic, readJsonSafe, backupCorrupt } = require('../lib/atomic');
const { readConfig } = require('../lib/config');
const { readText, writeText } = require('../lib/textfile');
const { isWSL } = require('../lib/wsl');
const { copyText } = require('../lib/clipboard');
const { createInput, PASTE, END } = require('../lib/input');
const { escapeTmux, parseTmuxVersion, canUseTmux, tmuxMode, tmuxSession } = require('../lib/tmux');

const profile = require('../lib/profile');
profile.mark('moduleLoaded');
const historyScanner = hist.createProjectScanner({ reloadMs: profile.reloadMs });
const historyAbort = new AbortController();

let VERSION = '0.0.0';
try { VERSION = require('../package.json').version; } catch { /* sin package.json */ }
const WIN = process.platform === 'win32';
// Preferencias propias: proyectos fijados/ocultos, ancho del panel, ratón.
const CFG_FILE = process.env.HOPDECK_CONFIG || provider.configFile;
const CFG = { pinned: [], hidden: [], archived: [], sidebar: 0, mouse: true, notify: true, last: null };
function loadCfg(file, defaults, read = readJsonSafe) {
  let backedUp = false;
  const { value, status } = read(file, (raw) => { try { backupCorrupt(file, raw); backedUp = true; } catch { /* solo lectura */ } });
  if (status === 'ok') Object.assign(defaults, value);
  return status !== 'corrupt' || backedUp;
}
const canSaveCfg = loadCfg(CFG_FILE, CFG, readConfig);
const archived = new Set(CFG.archived);
function toggleArchive(id) {
  const i = CFG.archived.indexOf(id);
  if (i >= 0) CFG.archived.splice(i, 1); else CFG.archived.push(id);
  archived.clear(); for (const sid of CFG.archived) archived.add(sid);
  invalidateView();
  return i < 0;
}
const saveCfg = () => { if (canSaveCfg) try { writeJsonAtomic(CFG_FILE, CFG, { space: 2 }); } catch { /* solo lectura */ } };

// ───────────────────────── i18n ─────────────────────────

// ───────────────────────── estilo ─────────────────────────
// ───────────────────────── datos ─────────────────────────

function sortProjects(list) {
  return list.sort((a, b) => (b.pinned - a.pinned) || (b.isCwd - a.isCwd) || (b.mtime - a.mtime));
}

function realFolder(dir) { try { return fs.realpathSync.native(dir); } catch { return dir; } }
const sameFolder = (a, b) => samePath(realFolder(a), realFolder(b));

function finishScan(projects) {
  if (provider.isCodex) for (const p of projects) for (const s of p.sessions) s.title = CFG.titles?.[s.id] || s.title;
  const cur = realFolder(process.cwd()), paths = new Map();
  const real = (d) => { if (!paths.has(d)) paths.set(d, realFolder(d)); return paths.get(d); };
  const have = (d) => projects.some((p) => samePath(real(p.cwd), real(d)));
  if (!have(cur)) projects.push({ key: '__cwd', cwd: cur, name: baseName(cur), sessions: [], mtime: Date.now() });
  // carpetas abiertas desde el selector y chats vivos que aún no tienen historial: se muestran igualmente
  for (const x of Array.isArray(CFG.recent) ? CFG.recent : []) {
    if (!x || typeof x.dir !== 'string' || !x.dir || !fs.existsSync(x.dir)) continue;
    const d = real(x.dir);
    if (!have(d)) projects.push({ key: '__recent:' + d, cwd: d, name: baseName(d), sessions: [], mtime: x.t || 0 });
  }
  for (const x of E.sessions.values()) if (!have(x.cwd)) projects.push({ key: '__live:' + x.cwd, cwd: x.cwd, name: baseName(x.cwd), sessions: [], mtime: Date.now() });
  linkChats(projects);
  for (const p of projects) {
    p.isCwd = samePath(real(p.cwd), cur);
    p.pinned = CFG.pinned.includes(p.cwd) ? 1 : 0;
    p.hidden = CFG.hidden.includes(p.cwd) && !p.isCwd;
    p.isCwd = p.isCwd ? 1 : 0;
  }
  sortProjects(projects); profile.scanEnd(projects);
  return projects;
}

/** Un chat nuevo ya escribió su historial: se enlaza con su archivo para que la lista lo muestre como la conversación real. */
function linkChats(projects) {
  const all = [...E.sessions.values()], pend = all.filter((x) => !x.sid);
  if (!pend.length) return;
  const taken = new Set(all.map((x) => x.sid).filter(Boolean));
  for (const x of pend) {
    if (pend.filter((y) => y.cwd === x.cwd).length !== 1) continue; // varios chats nuevos en la misma carpeta: ambiguo
    const p = projects.find((q) => q.cwd === x.cwd); if (!p) continue;
    const candidates = p.sessions.filter((q) => q.mtime >= x.t0 - 2000 && !taken.has(q.id) && !E.sessions.has(q.id) && (!provider.isCodex || !x.knownIds?.has(q.id))).sort((a, b) => b.mtime - a.mtime);
    const c = provider.isCodex && candidates.length !== 1 ? null : candidates[0];
    if (c) { x.sid = c.id; x.title = c.title; taken.add(c.id); }
  }
  embedLive();
}

function toggleProject(p, field) {
  const list = CFG[field];
  const i = list.indexOf(p.cwd);
  if (i >= 0) list.splice(i, 1); else list.push(p.cwd);
  p[field] = field === 'pinned' ? (i < 0 ? 1 : 0) : i < 0;
  saveCfg(); sortProjects(S.projects); invalidateView();
}

// Se llama en cada dibujo; en WSL leer un archivo de /mnt/c cuesta unos 4 ms, así que el resultado se guarda unos segundos.
const BRANCH = new LRU(256);
function gitBranch(cwd) {
  const now = Date.now(), hit = BRANCH.get(cwd);
  if (hit && now - hit.t < 3000) return hit.v;
  let v = '';
  try {
    const h = fs.readFileSync(path.join(cwd, '.git', 'HEAD'), 'utf8').trim();
    const m = h.match(/^ref: refs\/heads\/(.+)$/);
    v = m ? m[1] : h.slice(0, 7);
  } catch { /* sin git */ }
  BRANCH.set(cwd, { t: now, v });
  return v;
}

function scan() {
  profile.mark('scanStart');
  if (provider.isCodex) return finishScan(codexHistory().scanSync());
  beginScan();
  const projects = projectDirs().map(buildProject).filter(Boolean);
  endScan();
  return finishScan(projects);
}

/** Igual que scan() pero cede el control al bucle de eventos para poder animar el loader. */
async function scanAsync(onProgress, full = false) {
  profile.mark('scanStart');
  if (provider.isCodex) return finishScan(await codexHistory().scanProjectsAsync(onProgress));
  return finishScan(await historyScanner.scanProjectsAsync({ onProgress, full, signal: historyAbort.signal }));
}

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return T.now;
  if (s < 3600) return Math.floor(s / 60) + ' ' + T.min;
  if (s < 86400) return Math.floor(s / 3600) + ' ' + T.h;
  if (s < 86400 * 14) return Math.floor(s / 86400) + ' ' + T.d;
  if (s < 86400 * 60) return Math.floor(s / 604800) + ' ' + T.w;
  return Math.floor(s / 2592000) + ' ' + T.mo;
}

// ───────────────────────── estado ─────────────────────────
const S = { auto: false, qpos: 0, pc: 0, fb: null, confirmMk: null, confirmClose: null, more: new Set(), qs: null, promptKind: 'folder', renameTarget: null, deep: false, deepHits: null, showHidden: false, prompt: null, help: false, loading: false, projects: [], pi: 0, si: 0, focus: 0, query: '', searching: false, poff: 0, soff: 0, flash: '', c: 0, coff: 0, open: null, live: new Set(), liveKey: '' };
let viewMemo, flatMemo, qsView;
// Las referencias y los valores simples se comparan al leer; las mutaciones in situ se invalidan aquí.
const qsMemo = new Map();
function invalidateView() { viewMemo = flatMemo = qsView = null; qsMemo.clear(); }
// Los dos buscadores usan el mismo texto normalizado.
const searchText = (p, s) => s._f ?? (s._f = fold(p.name + ' ' + s.title + ' ' + s.first));
function replaceProjects(projects) {
  const prev = new Map();
  for (const p of S.projects) for (const s of p.sessions) if (s._f !== undefined) prev.set(s.id, { p, s });
  if (prev.size) for (const p of projects) for (const s of p.sessions) {
    const old = prev.get(s.id);
    if (old && old.s.mtime === s.mtime && old.p.name === p.name && old.s.title === s.title && old.s.first === s.first) s._f = old.s._f;
  }
  S.projects = projects; invalidateView();
}
const SIDEBAR = process.argv.includes('--sidebar');
let EMBED = false; // vista dividida con terminal embebido (Windows / sin tmux)
const E = { sessions: new Map(), shown: null, focus: 'left', pend: null, deps: null, mouse: CFG.mouse !== false, hideSide: false, git: !!CFG.git, note: null, sel: null, gallery: null, hover: null, sixelDetected: false, cell: { w: 10, h: 20 }, sixelKey: null, sixelAt: 0, sixelStale: false, sixelRetry: null };
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
let spinT = null, frameN = 0, reloading = false, scanLoading = false, cachePaint = false, spinVisible = false;
function needsSpin() {
  if (scanLoading || S.loading || (E.gallery && (E.gallery.loading || E.gallery.pending)) || E.hover?.g.pending || E.sessions.get(E.shown)?.ready === false) return true;
  for (const x of E.sessions.values()) if (x.working) return true;
  return false;
}
function spinTick(drawing = active, visible = !EMBED || spinVisible) {
  if (!needsSpin()) { clearInterval(spinT); spinT = null; return; }
  frameN++;
  if (drawing && visible) scheduleRender();
}
function ensureSpin() { if (!spinT) spinT = setInterval(spinTick, 90); }
const spin = () => SPIN[frameN % SPIN.length];

/** Recarga la lista conservando la selección; `after` aplica cambios del llamador. */
async function reloadAsync(after, silent, { incremental = false, startup = false } = {}) {
  if (reloading) return;
  const started = profile.now();
  reloading = true; if (!silent && !scanLoading) { scanLoading = true; ensureSpin(); if (active) render(); }
  deepPrev = null;
  try {
    const projects = await scanAsync(undefined, !incremental);
    const restore = selectionRestore();
    replaceProjects(projects); restore();
  }
  catch (err) { S.flash = String(err.message).split('\n')[0]; }
  finally { reloading = false; scanLoading = false; }
  if (after) after();
  if (active) render();
  if (profile.enabled && !startup) profile.duration('reload', started);
}

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

/** Marca junto a una conversación: ↻N = es la misma conversación continuada N veces (se muestra solo la última); #xxxx = otra distinta con el mismo título. */
const sessTag = (s) => (s.parts ? '↻' + s.parts : s.dup ? '#' + s.id.slice(0, 4) : '');

function view() {
  if (viewMemo && viewMemo.projects === S.projects && viewMemo.query === S.query && viewMemo.hidden === S.showHidden && viewMemo.hits === S.deepHits) return viewMemo.result;
  const result = computeView();
  viewMemo = { projects: S.projects, query: S.query, hidden: S.showHidden, hits: S.deepHits, result };
  return result;
}

function computeView() {
  // La búsqueda son palabras sueltas, sin importar el orden, mayúsculas ni acentos: «vistas roles» encuentra «Roles y vistas».
  // Cada conversación se compara con proyecto + título + primer mensaje; el proyecto entero sale si lo que se busca está en su nombre o ruta.
  const ws = queryWords(S.query);
  const base = S.projects.filter((p) => S.showHidden || !p.hidden);
  const vis = (x) => S.showHidden || !archived.has(x.id);
  if (!ws.length) return base.map((p) => ({ p, ss: p.sessions.filter(vis) }));
  const hitS = (p, x) => matchWords(ws, searchText(p, x)) || !!(S.deepHits && S.deepHits.has(x.id));
  const out = [];
  for (const p of base) {
    const hit = matchWords(ws, p._f || (p._f = fold(p.name + ' ' + p.cwd)));
    const ss = (hit ? p.sessions : p.sessions.filter((x) => hitS(p, x))).filter(vis);
    if (hit || ss.length) out.push({ p, ss });
  }
  return out;
}

// búsqueda dentro del texto de las conversaciones (Tab en el modo búsqueda): en hilos de trabajo y con los aciertos en directo
let deepT = null, deepTok = 0, deepPrev = null, deepJob = null;
function queryChanged() {
  clearTimeout(deepT); deepTok++; S.deepHits = null;
  if (deepJob) { deepJob.cancel(); deepJob = null; }
  // Codex history is served by its CLI; this release searches titles, projects and first messages.
  if (provider.isCodex) { S.deep = false; S.auto = false; S.loading = false; return; }
  // Si ningún título ni proyecto coincide, se busca solo dentro del contenido sin que haya que pedirlo con Tab
  S.auto = !S.deep && S.query.trim().length >= 3 && !view().length;
  const deepOn = S.deep || S.auto;
  if (!deepOn || !S.query.trim()) deepPrev = null;
  if (!deepOn || S.query.trim().length < 3) { if (!reloading) S.loading = false; return; }
  const tok = deepTok; S.loading = true; ensureSpin();
  deepT = setTimeout(() => {
    const q = S.query.trim().toLowerCase(), hits = new Set();
    const all = S.projects.flatMap((p) => p.sessions);
    // si la búsqueda anterior era un prefijo de esta, solo hay que mirar sus aciertos
    const list = (deepPrev && q.startsWith(deepPrev.q) ? all.filter((x) => deepPrev.hits.has(x.id)) : all).filter((x) => x.file);
    const idOf = new Map(list.map((x) => [x.file, x.id]));
    S.deepHits = hits; // se va llenando: los aciertos aparecen en la lista según se encuentran
    const files = cacheLoad().files;
    const job = deepsearch.deepSearch(list.map((x) => ({ file: x.file, size: files[x.file]?.z })), q, (file) => { if (tok !== deepTok) return; hits.add(idOf.get(file)); invalidateView(); if (active) scheduleRender(); });
    deepJob = job;
    job.done.then(() => { if (tok === deepTok) { deepPrev = { q, hits }; S.loading = false; deepJob = null; if (active) render(); } });
  }, 250);
}

const scroll = (off, sel, h) => clamp(off, sel - h + 1, sel);

// ───────────────────────── render ─────────────────────────
function frame(cols, rows) {
  const W = cols, H = rows;
  if (W < 60 || H < 12) return [fit([[T.small, C.warn]], W)];
  const V = view();
  S.pi = clamp(S.pi, 0, Math.max(0, V.length - 1));
  const cur = V[S.pi];
  const ents = cur ? [{ neu: true }, ...cur.ss] : [];
  S.si = clamp(S.si, 0, Math.max(0, ents.length - 1));

  const inner = W - 2;
  const lw = clamp(Math.floor(inner * 0.4), 26, 46);
  const rw = inner - lw - 1;
  const bodyH = H - 6;
  const listH = bodyH - 3;
  const B = (s) => C.faint + s + R;
  const lines = [];

  // borde superior
  const title = ' » Hopdeck ';
  const ver = ` v${VERSION} `;
  const fill = Math.max(0, inner - 1 - strW(title) - strW(ver));
  lines.push(B('╭─') + C.brand + C.bold + ' » Hop' + R + C.text + C.bold + 'deck ' + R + B('─'.repeat(fill)) + C.dim + ver + R + B('╮'));

  // cabeceras
  const hl = S.focus === 0 ? C.accent + C.bold : C.dim;
  const hr = S.focus === 1 ? C.accent + C.bold : C.dim;
  lines.push(B('│') + fit([[' ' + T.projects, hl], ['  ' + V.length, C.dim], [(scanLoading || S.loading) ? '  ' + spin() : '', C.accent]], lw) + B('│') +
    fit([[' ' + T.sessions, hr], [cur ? ' · ' + cur.p.name : '', C.dim]], rw) + B('│'));
  lines.push(B('├' + '─'.repeat(lw) + '┼' + '─'.repeat(rw) + '┤'));

  // cuerpo
  S.poff = scroll(S.poff, S.pi, bodyH);
  S.soff = scroll(S.soff, S.si, listH);
  for (let r = 0; r < bodyH; r++) {
    // izquierda: proyectos
    let left;
    const pv = V[S.poff + r];
    if (pv) {
      const sel = S.poff + r === S.pi;
      const base = sel ? (S.focus === 0 ? C.selOn : C.selOff) : '';
      const mark = sel ? (S.focus === 0 ? '▌' : '▎') : ' ';
      const nameW = lw - 14;
      const cnt = String(pv.p.sessions.length || '·').padStart(3);
      const when = pv.p.sessions.length ? ago(pv.p.mtime).padStart(7) : ' '.repeat(7);
      left = fit([
        [mark + ' ', C.accent],
        [(pv.p.pinned ? '★ ' : '') + (pv.p.isCwd ? '● ' : '') + pv.p.name, sel ? C.text + C.bold : pv.p.hidden ? C.dim : (pv.p.isCwd ? C.ok : C.text)],
      ], nameW + 2, base) + fit([[' ' + cnt, sel ? C.accent : C.dim], [' ' + when, C.dim]], lw - nameW - 2, base);
    } else if (r === 0 && !V.length) {
      left = fit([[' ' + T.noMatch, C.dim]], lw);
    } else left = ' '.repeat(lw);

    // derecha: sesiones (y detalle en las últimas 3 filas)
    let right;
    if (r < listH) {
      const e = ents[S.soff + r];
      if (e) {
        const sel = S.soff + r === S.si && S.focus === 1;
        const base = sel ? C.selOn : '';
        const mark = sel ? '▌ ' : '  ';
        if (e.neu) {
          right = fit([[mark, C.accent], ['＋ ', C.accent], [T.newChat, sel ? C.accent + C.bold : C.accent]], rw, base);
        } else {
          const when = ago(e.mtime);
          const tw = rw - 2 - when.length - 2;
          right = fit([[mark, C.accent], [e.title, sel ? C.text + C.bold : C.text],
            [e.first && e.first !== e.title ? '  ' + e.first : '', C.dim],
            [sessTag(e) ? '  ' + sessTag(e) : '', C.accent]], tw + 2, base) +
            fit([['  ' + when, C.dim]], rw - tw - 2, base);
        }
      } else right = ' '.repeat(rw);
    } else if (r === listH) {
      right = C.faint + '┄'.repeat(rw) + R;
    } else if (r === listH + 1) {
      const missing = cur && !fs.existsSync(cur.p.cwd);
      right = fit([[' ⌂ ', C.dim], [shortPath(cur ? cur.p.cwd : ''), missing ? C.warn : C.dim],
        [cur && cur.p.isCwd ? '  · ' + T.current : '', C.ok]], rw);
    } else {
      const e = ents[S.si];
      if (e && !e.neu) {
        right = fit([[' ' + (e.first && e.first !== e.title ? '“' + e.first + '”' : e.id.slice(0, 8)), C.ital + C.dim]], rw);
      } else right = fit([[cur ? ' ' + T.sess(cur.p.sessions.length) : '', C.dim]], rw);
    }
    lines.push(B('│') + left + B('│') + right + B('│'));
  }

  // pie
  lines.push(B('├' + '─'.repeat(lw) + '┴' + '─'.repeat(rw) + '┤'));
  let foot;
  if (S.flash) foot = fit([[' ' + S.flash, C.warn]], inner);
  else if (S.searching || S.query) {
    foot = fit([[' / ', C.accent], [S.query, C.text], [S.searching ? '▏' : '', C.accent],
      ['   Tab ' + (S.deep ? '◉ ' : '○ ') + T.deep, S.deep ? C.ok : C.dim], ['   ' + T.searchHint, C.dim]], inner);
  } else {
    const k = T.k;
    const hints = S.focus === 0
      ? [['↑↓', k.move], ['→', k.open], ['n', k.neu], ['/', k.find], ['q', k.quit]]
      : [['↑↓', k.move], ['⏎', k.resume], ['←', k.back], ['n', k.neu], ['/', k.find], ['q', k.quit]];
    const segs = [[' ', '']];
    for (const [key, desc] of hints) segs.push([key, C.accent], [' ' + desc + '   ', C.dim]);
    foot = fit(segs, inner);
  }
  lines.push(B('│') + foot + B('│'));
  lines.push(B('╰' + '─'.repeat(inner) + '╯'));
  return lines;
}


// ───────────────────────── utilidades de interfaz ─────────────────────────
// ───────────────────────── modo panel lateral (tmux) ─────────────────────────
const LIMIT = 8; // sesiones visibles por proyecto antes de "mostrar N más…"
function flatList(embed = EMBED) {
  const projects = view();
  if (flatMemo && flatMemo.projects === projects && flatMemo.open === S.open && flatMemo.embed === embed &&
      flatMemo.more === S.more && flatMemo.size === S.more.size) return flatMemo.result;
  const result = computeFlatList(projects, embed);
  flatMemo = { projects, open: S.open, embed, more: S.more, size: S.more.size, result };
  return result;
}

function computeFlatList(projects, embed = EMBED) {
  const q = S.query.trim(); const out = [];
  for (const { p, ss } of projects) {
    const open = p.key === S.open || (!!q && ss.length < p.sessions.length);
    out.push({ t: 'p', p, open });
    if (open) {
      out.push({ t: 'n', p });
      if (embed) for (const [key, x] of E.sessions) if (!x.sid && x.cwd === p.cwd) out.push({ t: 'l', p, key, x }); // chat nuevo aún sin historial
      const lim = q || S.more.has(p.key) ? ss.length : LIMIT;
      for (const s of ss.slice(0, lim)) out.push({ t: 's', p, s });
      if (ss.length > lim) out.push({ t: 'm', p, n: ss.length - lim });
    }
  }
  return out;
}

const chatByKey = (id) => E.sessions.get(id) || [...E.sessions.values()].find((x) => x.sid === id);
const chatKeyOf = (id) => (E.sessions.has(id) ? id : ([...E.sessions].find(([, x]) => x.sid === id) || [])[0]);

function chatMark(id) {
  if (!S.live.has(id)) return ['  ', ''];
  const x = EMBED && chatByKey(id);
  if (x && x.working) return [spin() + ' ', C.accent];
  if (x && x.unseen) return ['✔ ', C.warn];
  return ['● ', C.ok];
}

/** Trocea `text` en segmentos [[texto, estilo]] resaltando las coincidencias (sin distinguir mayúsculas) con la búsqueda `q` (en minúsculas). */
function hl(text, q, style) {
  const t = String(text), ws = queryWords(q);
  if (!ws.length) return [[t, style]];
  const f = fold(t);
  if (f.length !== t.length) return [[t, style]]; // algunas letras cambian de largo al plegarlas: no se resalta
  const on = new Array(t.length).fill(false); // cada palabra de la búsqueda, en cualquier parte y sin importar acentos ni mayúsculas
  for (const w of ws) for (let at = f.indexOf(w); at >= 0; at = f.indexOf(w, at + w.length)) for (let i = at; i < at + w.length; i++) on[i] = true;
  if (!on.includes(true)) return [[t, style]];
  const out = [];
  for (let i = 0; i < t.length;) {
    let j = i; while (j < t.length && on[j] === on[i]) j++;
    out.push([t.slice(i, j), on[i] ? C.brand + C.bold : style]);
    i = j;
  }
  return out;
}

/** Resumen de los chats abiertos para la cabecera de la lista: trabajando ⠋, terminados sin ver ✔, abiertos ●. */
function liveSummary() {
  if (!EMBED) return [];
  let w = 0, u = 0, o = 0;
  for (const x of E.sessions.values()) { if (x.working) w++; else if (x.unseen) u++; else o++; }
  const segs = [];
  if (w) segs.push(['  ' + spin() + ' ' + w, C.accent]);
  if (u) segs.push(['  ✔ ' + u, C.warn]);
  if (o) segs.push(['  ● ' + o, C.ok]);
  return segs;
}

const tailFit = (t, n) => (strW(t) > n && n > 3 ? '…' + t.slice(t.length - (n - 1)) : t);

function frameTree(W, H) {
  if (H < 8 || W < 24) return [fit([[T.small, C.warn]], W)];
  const L = flatList();
  S.c = clamp(S.c, 0, Math.max(0, L.length - 1));
  const bodyH = H - 5;
  S.coff = scroll(S.coff, S.c, bodyH);
  const lines = [];
  const searchOn = !S.fb && !S.qs && S.prompt === null && !S.help && (S.searching || !!S.query.trim()); // hay una búsqueda en marcha
  const head = [[' » ', C.brand], ['Hop', C.brand + C.bold], ['deck', C.text + C.bold], [' ' + provider.label, C.dim], ['  ' + S.projects.length, C.dim], [(scanLoading || S.loading) && !searchOn ? '  ' + spin() : '', C.accent], ...liveSummary()];
  // «⌕ / buscar» siempre a la vista, arriba a la derecha (sin la palabra si el título y los chats abiertos ya ocupan el sitio)
  const headW = head.reduce((a, [t]) => a + strW(t), 0);
  if (EMBED && !searchOn && !(S.fb && !S.qs)) {
    const spinner = head.findIndex(([t]) => t.startsWith('  ' + spin()));
    if (spinner >= 0 && head.slice(0, spinner).reduce((n, [t]) => n + strW(t), 0) + 3 <= (headW > W ? W - 1 : W)) spinVisible = true;
  }
  const longHint = ' ⌕ / ' + T.k.find + ' ', hint = headW + strW(longHint) <= W ? longHint : headW + 5 <= W ? ' ⌕ / ' : '';
  lines.push(searchOn
    // el cuadro de búsqueda ocupa el lugar del título, arriba, donde se mira primero
    ? fit([[' ⌕ ', C.accent], ...withCursor(S.query, S.searching ? S.qpos : [...S.query].length, S.searching), [S.query ? '' : ' ' + T.searchPh, C.dim]], W)
    : hint && !S.fb && !S.qs && S.prompt === null && !S.help ? fit(head, W - strW(hint)) + fit([[' ⌕ ', C.accent], ['/ ', C.accent + C.bold], [hint.slice(5), C.dim]], strW(hint))
    : fit(head, W));
  lines.push(C.faint + '─'.repeat(W) + R);
  const sq0 = S.query.trim().toLowerCase(); // búsqueda activa: se resaltan las coincidencias
  const qWords = searchOn ? queryWords(S.query) : [];
  const nHits = searchOn ? L.filter((x) => x.t === 's' || (x.t === 'p' && !x.open)).length : 0; // conversaciones que coinciden (o el proyecto, si coincidió su nombre)
  const qsList = S.qs ? qsItems() : null;
  const fbList = S.fb && !S.qs ? fbRows() : null;
  if (fbList) { S.fb.i = clamp(S.fb.i, 0, Math.max(0, fbList.length - 1)); S.fb.off = scroll(S.fb.off, S.fb.i, bodyH); lines[0] = fit([[' » ' + T.fbTitle, C.accent + C.bold]], W); }
  if (qsList) { S.qs.i = clamp(S.qs.i, 0, Math.max(0, qsList.length - 1)); S.qs.off = scroll(S.qs.off || 0, S.qs.i, bodyH); }
  for (let r = 0; r < bodyH; r++) {
    if (qsList) {
      const it = qsList[S.qs.off + r];
      if (!it) { lines.push(' '.repeat(W)); continue; }
      const sel = S.qs.off + r === S.qs.i, base = sel ? C.selOn : '';
      lines.push(fit([[sel ? '▌ ' : '  ', C.accent], [it.s.title, sel ? C.text + C.bold : C.text], ['  ' + it.p.name, C.dim]], W - 8, base) +
        fit([[' ' + ago(it.s.mtime).padStart(6), C.dim], [' ', '']], 8, base)); // el espacio evita que el nombre del proyecto se pegue a la hora
      continue;
    }
    if (fbList) {
      const it = fbList[S.fb.off + r];
      if (!it) { lines.push(' '.repeat(W)); continue; }
      const sel = S.fb.off + r === S.fb.i, base = sel ? C.selOn : '', mark = [sel ? '▌' : ' ', C.accent];
      if (it.k === 'dir') {
        const full = fbPath(S.fb, it.n), has = S.projects.some((p) => p.cwd === full && p.sessions.length);
        lines.push(fit([mark, [S.fb.dir === '' ? ' ▪ ' : ' ▸ ', C.dim], [it.n, sel ? C.text + C.bold : C.text]], W - 11, base) + fit([[has ? T.fbProj : '', C.dim], [' ', '']], 11, base));
      } else if (it.k === 'recent') {
        lines.push(fit([mark, [' ↻ ', C.accent], [baseName(it.dir), sel ? C.text + C.bold : C.text]], W - 11, base) + fit([[T.fbRecent, C.dim], [' ', '']], 11, base));
      } else if (it.k === 'none') {
        lines.push(fit([mark, ['   ', ''], [T.fbEmpty, C.dim]], W, base));
      } else {
        const lab = it.k === 'here' ? ['✔ ', T.fbHere] : it.k === 'new' ? ['＋ ', T.fbNew] : ['↑ ', T.fbUp];
        lines.push(fit([mark, [' ' + lab[0], C.accent], [lab[1], sel ? C.accent + C.bold : C.accent]], W, base));
      }
      continue;
    }
    if (S.help) { const t = T.help[r]; lines.push(fit([[t ? ' ' + t : '', r === 0 ? C.accent + C.bold : C.dim]], W)); continue; }
    const e = L[S.coff + r];
    if (!e && searchOn && !L.length && r <= 2) { // búsqueda sin resultados: se dice, y se explica qué hacer
      if (EMBED && r === 2 && S.loading && (S.deep || S.auto)) spinVisible = true;
      const msg = r === 0 ? [[' ' + T.noRes(S.query.trim()), C.warn]]
        : r === 2 ? [[' ' + ((S.deep || S.auto) ? (S.loading ? spin() + ' ' + T.searchingContent : '') : T.tryContent), C.dim]] : [];
      lines.push(fit(msg, W)); continue;
    }
    if (!e) { lines.push(' '.repeat(W)); continue; }
    const sel = S.coff + r === S.c;
    const base = sel ? (EMBED && E.focus === 'right' ? C.selOff : C.selOn) : '';
    const mark = [sel ? '▌' : ' ', C.accent];
    if (e.t === 'p') {
      const n = e.p.sessions.length;
      // nº de conversaciones (destacado) · hace cuánto fue la última; alineado con la columna de tiempo de las conversaciones
      const right = n ? [[String(n).padStart(3), sel ? C.text + C.bold : C.text], [' · ', C.faint], [''.padEnd(0), ''], [ago(e.p.mtime).padStart(6), C.dim], [' ', '']] : [[' ', '']];
      // 4) los proyectos plegados se atenúan: el desplegado, el de esta carpeta y el seleccionado destacan
      const nameC = sel ? C.text + C.bold : e.p.hidden ? C.dim : e.p.isCwd ? C.ok : e.open ? C.text : C.dim;
      lines.push(fit([mark, [e.open ? ' ▾ ' : ' ▸ ', e.open ? C.accent : C.dim],
        [(e.p.pinned ? '★ ' : '') + (e.p.isCwd ? '● ' : ''), nameC], ...hl(e.p.name, sq0, nameC)], W - 13, base) +
        fit(right, 13, base));
    } else if (e.t === 'm') {
      lines.push(fit([mark, ['      ', ''], [T.more(e.n), sel ? C.text : C.dim]], W, base));
    } else if (e.t === 'l') {
      const [mk, mc] = chatMark(e.key);
      if (EMBED && mk === spin() + ' ' && W >= 20) spinVisible = true;
      lines.push(fit([mark, ['    ', ''], [mk, mc], [T.newChat + ' …', sel ? C.text + C.bold : C.text]], W - 13, base) +
        fit([[''.padEnd(6), ''], [ago(e.x.t0).padStart(6), C.dim], [' ', '']], 13, base));
    } else if (e.t === 'n') {
      lines.push(fit([mark, ['    ＋ ', C.accent], [T.newChat, sel ? C.accent + C.bold : C.accent]], W, base));
    } else {
      const [mk, mc] = chatMark(e.s.id);
      if (EMBED && mk === spin() + ' ' && W >= 20) spinVisible = true;
      const arch = archived.has(e.s.id), tag = sessTag(e.s);
      const ts = sel ? C.text + C.bold : arch ? C.dim : C.text, inTxt = qWords.length && !matchWords(qWords, fold(e.s.title)); // ⌕: coincide por el proyecto, el primer mensaje o el contenido
      lines.push(fit([mark, ['    ', ''], [mk, mc], ...hl(e.s.title, sq0, ts), ...(inTxt ? [[' ⌕', C.dim]] : [])], W - 13, base) +
        fit([[tag.padEnd(6), C.accent], [ago(e.s.mtime).padStart(6), C.dim], [' ', '']], 13, base));
    }
  }
  const cur = L[S.c];
  lines.push(C.faint + '─'.repeat(W) + R);
  const br = cur && !S.flash ? gitBranch(cur.p.cwd) : '';
  const note = EMBED && E.note;
  const deepOn = S.deep || S.auto;
  if (EMBED && !S.flash && searchOn && deepOn && S.loading && strW(nHits ? T.found(nHits) : T.noMatch) + 5 <= W) spinVisible = true;
  lines.push(fit(S.flash ? [[' ' + S.flash, C.warn]] : searchOn // durante una búsqueda, esta fila dice cuántos resultados hay y dónde se busca
    ? [[' ', ''], nHits ? [T.found(nHits), C.accent + C.bold] : [T.noMatch, C.warn], deepOn ? [S.loading ? '  ' + spin() + ' ' + T.searchingContent : '  · ' + T.inContent, C.dim] : ['', '']]
    : S.fb ? [[S.prompt !== null ? ' ' + T.mkIn + ' ' : ' ⌂ ', C.dim], [tailFit(S.fb.dir === '' ? T.fbDrives : shortPath(S.fb.dir) + (S.prompt !== null ? path.sep : ''), W - 14), C.accent]] : note ? [[' ' + note.t, C.ok]]
    : [[br ? ' ⎇ ' + br + '  ' : '', C.accent], [cur ? (br ? '' : ' ⌂ ') + shortPath(cur.p.cwd) : '', C.dim]], W));
  if (S.qs) {
    lines.push(fit([[' ⌕ ', C.accent], ...withCursor(S.qs.q, S.qs.pc), [S.qs.q ? '' : ' ' + T.qsHint, C.dim]], W));
  } else if (S.prompt !== null) {
    const rn = S.promptKind === 'rename';
    lines.push(fit([[rn ? ' ✎ ' : ' ⌂ ', C.accent], ...withCursor(S.prompt, S.pc), [S.prompt ? '' : ' ' + (rn ? T.renameLbl : T.pathPrompt) + '…', C.dim]], W));
  } else if (S.fb) {
    lines.push(fit(S.fb.filt || S.fb.q ? [[' / ', C.accent], ...withCursor(S.fb.q, S.fb.qp, S.fb.filt)] : [[' ' + T.fbHint, C.dim]], W));
  } else if (searchOn) {
    // teclas de la búsqueda: mientras se escribe, ⏎ abre la conversación marcada; con la búsqueda ya aceptada, / permite editarla
    lines.push(fit([[' ⏎', C.accent], [' ' + T.k.open + '  ', C.dim], S.searching ? ['Tab', C.accent] : ['/', C.accent], S.searching ? [' ' + (deepOn ? '◉ ' : '○ ') + T.deep + '  ', deepOn ? C.ok : C.dim] : [' ' + T.kEdit + '  ', C.dim],
      ['esc', C.accent], [' ' + (S.searching ? T.kEsc : T.kClear), C.dim]], W));
  } else {
    // solo lo que la barra de abajo no dice: qué hace ⏎ en la fila marcada y sus teclas propias (n, /, ?, q… ya están abajo)
    const k = T.k, segs = [[' ', '']];
    const keys = !cur ? [['⏎', k.open]]
      : cur.t === 'p' ? [['⏎', T.kUnfold], ['p', T.kPin], ['x', T.kHide]]
      : cur.t === 's' ? [['⏎', k.resume], ['R', T.kRename], ['a', T.kArchive]]
      : [['⏎', k.open]];
    keys.forEach(([key, desc], i) => segs.push([key, C.accent], [' ' + desc + (i < keys.length - 1 ? '  ' : ''), C.dim])); // sin espacios tras la última: contarían para el ancho y forzarían el «…»
    lines.push(fit(segs, W));
  }
  return lines;
}

const tmux = (...a) => cp.execFileSync('tmux', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tmuxConfig = () => path.resolve(provider.isCodex ? codexHistory().CONFIG_DIR : CONFIG_DIR);
const sessionName = () => tmuxSession(provider.id, tmuxConfig());
const tmuxProviderEnv = () => ['HOPDECK_PROVIDER=' + provider.id, (provider.isCodex ? 'CODEX_HOME=' : 'CLAUDE_CONFIG_DIR=') + tmuxConfig()];
const sq = (x) => `'${String(x).replace(/'/g, "'\\''")}'`;

function chatCmd(bin, args, left) {
  const run = ['env', 'HOPDECK_SKIP=1', 'HOPDECK_INSIDE=1', ...tmuxProviderEnv(), bin, ...args].map(sq).join(' ');
  const self = [process.execPath, __filename, '--idle'].map(sq).join(' ');
  const win = (t) => `"$(tmux display -p -t ${t} '#{window_id}')"`;
  return `printf '\\033[38;5;105m»\\033[0m  %s…\\n\\n' ${sq(T.opening)}; ${run}; tmux set-option -p -t "$TMUX_PANE" -u @hopdeck_key; tmux set-option -p -t "$TMUX_PANE" -u @hopdeck_title; ` +
    `[ ${win('"$TMUX_PANE"')} = ${win(sq(left))} ] && tmux select-pane -t ${sq(left)}; exec env HOPDECK_INSIDE=1 ${self}`;
}

function tmuxPanes() {
  return tmux('list-panes', '-s', '-t', process.env.TMUX_PANE, '-F', '#{pane_id}\t#{@hopdeck_key}').split('\n').filter(Boolean)
    .map((l) => { const [id, key = ''] = l.split('\t'); return { id, key }; });
}

/** Abre (o trae al frente) una conversación en el panel derecho sin matar las demás. */
function launchSlot(project, session) {
  if (!fs.existsSync(project.cwd)) { flash(T.missing + ': ' + shortPath(project.cwd)); return; }
  const bin = findClaude(provider.id);
  if (!bin) { flash(T.noClaude); return; }
  const mine = process.env.TMUX_PANE;
  const key = session ? session.id : 'new-' + Date.now();
  try {
    const panes = tmuxPanes();
    const slot = tmux('list-panes', '-t', mine, '-F', '#{pane_id}').split('\n').find((id) => id && id !== mine);
    let target = session && (panes.find((x) => x.key === key) || {}).id;
    if (!target) {
      const cmd = chatCmd(bin, provider.launchArgs(session, extraArgs), mine);
      const slotInfo = panes.find((x) => x.id === slot);
      if (slotInfo && !slotInfo.key) { tmux('respawn-pane', '-k', '-t', slot, '-c', escapeTmux(project.cwd), cmd); target = slot; }
      else target = tmux('new-window', '-d', '-t', '=' + sessionName() + ':', '-P', '-F', '#{pane_id}', '-c', escapeTmux(project.cwd), cmd);
      tmux('set-option', '-p', '-t', target, '@hopdeck_key', key);
      tmux('set-option', '-p', '-t', target, '@hopdeck_title', escapeTmux(clean(project.name + ' › ' + (session ? session.title : T.newChat))));
    }
    if (target !== slot) tmux('swap-pane', '-d', '-s', target, '-t', slot);
    tmux('select-pane', '-t', target);
  } catch (e) { flash(String(e.message).split('\n').filter(Boolean).pop() || 'tmux error'); }
  refreshLive();
}

function refreshLive() {
  try {
    const live = new Set(tmuxPanes().map((x) => x.key).filter(Boolean));
    const k = [...live].sort().join();
    if (k !== S.liveKey) { S.live = live; S.liveKey = k; render(); }
  } catch { /* sin tmux */ }
}

function selectionRestore() {
  if (SIDEBAR || EMBED) {
    const e = flatList()[S.c], open = S.projects.find((p) => p.key === S.open);
    return () => {
      if (open && !S.projects.some((p) => p.key === open.key)) S.open = S.projects.find((p) => samePath(p.cwd, open.cwd))?.key ?? null;
      if (!e) return;
      const key = S.projects.some((p) => p.key === e.p.key) ? e.p.key : S.projects.find((p) => samePath(p.cwd, e.p.cwd))?.key;
      const sameSession = (s) => s.id === e.s.id || s.prior?.includes(e.s.id);
      const sameRow = (x) => x.t === e.t && x.p.key === key && (e.t === 's' ? sameSession(x.s) : e.t !== 'l' || x.key === e.key);
      let rows = flatList(), i = rows.findIndex(sameRow);
      if (i < 0 && e.t === 's' && S.open === key && view().find((v) => v.p.key === key)?.ss.some(sameSession)) {
        S.more.add(key); rows = flatList(); i = rows.findIndex(sameRow);
      }
      if (i < 0) i = rows.findIndex((x) => x.t === 'p' && x.p.key === key);
      if (i >= 0) S.c = i;
    };
  }
  const cur = view()[S.pi], session = cur?.ss[S.si - 1];
  return () => {
    if (!cur) return;
    const list = view(), i = list.findIndex((v) => v.p.key === cur.p.key);
    if (i < 0) return;
    S.pi = i;
    if (session) S.si = list[i].ss.findIndex((s) => s.id === session.id || s.prior?.includes(session.id)) + 1;
  };
}

const reloadKeep = () => reloadAsync();
const closeClaudeHistory = () => { historyAbort.abort(); historyScanner.closeWatcher(); };

function qsItems() {
  const version = flatList(), q = S.qs.q.trim();
  if (qsView !== version) { qsMemo.clear(); qsView = version; }
  if (qsMemo.has(q)) return qsMemo.get(q);
  const result = computeQsItems(q);
  if (qsMemo.size >= 32) qsMemo.delete(qsMemo.keys().next().value);
  qsMemo.set(q, result);
  return result;
}

function computeQsItems(q) {
  const words = queryWords(q), items = [];
  for (const p of S.projects) {
    if (p.hidden && !S.showHidden) continue;
    for (const x of p.sessions) {
      if (archived.has(x.id) && !S.showHidden) continue;
      const sc = q ? fuzzyWords(words, searchText(p, x)) : 0;
      if (sc >= 0) items.push({ p, s: x, sc });
    }
  }
  return items.sort((a, b) => b.sc - a.sc || b.s.mtime - a.s.mtime).slice(0, 200).map(({ p, s }) => ({ p, s }));
}

function doRename(x, name) {
  name = (name || '').trim();
  if (!x || !name) return;
  if (S.live.has(x.id)) { flash(T.busyRename); return; }
  if (provider.isCodex) {
    CFG.titles = { ...CFG.titles, [x.id]: name }; saveCfg(); reloadKeep(); return;
  }
  // Claude Code guarda el título como una línea más del historial
  try { fs.appendFileSync(x.file, JSON.stringify({ type: 'custom-title', customTitle: name, sessionId: x.id }) + '\n'); } catch (e) { flash(String(e.message).split('\n')[0]); return; }
  reloadKeep();
}

function adjustSidebar(d) {
  const cur = EMBED ? embedLayout().SW || 36 : process.stdout.columns || 40;
  const lim = EMBED ? panelLimits(process.stdout.columns || 100) : { min: 24, max: 80 };
  CFG.sidebar = clamp(cur + d, lim.min, lim.max); saveCfg();
  if (EMBED) return embedResize();
  if (SIDEBAR) { try { tmux('resize-pane', '-t', process.env.TMUX_PANE, '-x', String(CFG.sidebar)); } catch { /* */ } render(); }
}

function rememberState() {
  try {
    const e = flatList()[S.c];
    CFG.last = { open: S.open, e: e ? { t: e.t, pk: e.p.key, sid: e.s && e.s.id } : null };
    saveCfg();
  } catch { /* */ }
}

function restoreState() {
  const l = CFG.last; if (!l || !S.projects.some((p) => p.key === l.open)) return;
  S.open = l.open;
  if (l.e) {
    const i = flatList().findIndex((x) => x.t === l.e.t && x.p.key === l.e.pk && (l.e.t !== 's' || x.s.id === l.e.sid));
    if (i >= 0) S.c = i;
  }
}

/** Abre una conversación nueva en una carpeta cualquiera (acepta ~ y rutas relativas). */
/** Abre la caja de texto inferior (nombre de carpeta / renombrar) con el cursor al final. */
function setPrompt(text, kind) { S.prompt = text; S.promptKind = kind; S.pc = [...text].length; }
/** Texto con el cursor dibujado en `pos` (para las cajas de entrada). */
const withCursor = (str, pos, on = true) => { const a = [...str], i = clamp(Number.isFinite(pos) ? pos : a.length, 0, a.length); return [[a.slice(0, i).join(''), C.text], [on ? '▏' : '', C.accent], [a.slice(i).join(''), C.text]]; };


/** Carpeta base para nombres sueltos: la que se está viendo en el selector (por defecto ~). */
const newFolderBase = () => (S.fb && S.fb.dir ? S.fb.dir : os.homedir());

// ── Selector de carpetas: se navega con flechas desde ~ y se elige dónde abrir el chat ──
const FB_SKIP = new Set(['AppData', 'Application Data', 'Local Settings', 'Cookies', 'NetHood', 'PrintHood', 'Recent', 'SendTo', 'Start Menu', 'Templates', 'node_modules', '$Recycle.Bin', 'System Volume Information']);
function listDrives(onDrive, { access = fs.promises.access, timeout = 1500 } = {}) {
  for (let c = 65; c <= 90; c++) {
    const root = String.fromCharCode(c) + ':\\';
    let expired = false;
    const timer = setTimeout(() => { expired = true; }, timeout);
    access(root).then(() => { clearTimeout(timer); if (!expired) onDrive(root); }, () => clearTimeout(timer));
  }
}
/** Subcarpetas visibles de `dir` (ocultas y carpetas de sistema solo si `hid`). dir === '' → unidades de Windows. */
function fbNames(dir, hid) {
  if (dir === '') return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => {
        if (hid ? false : (d.name.startsWith('.') || FB_SKIP.has(d.name))) return false;
        if (d.isDirectory()) return true;
        if (d.isSymbolicLink()) { try { return fs.statSync(path.join(dir, d.name)).isDirectory(); } catch { return false; } }
        return false;
      })
      .map((d) => d.name).sort((x, y) => x.localeCompare(y));
  } catch { return []; /* sin permiso */ }
}
const fbPath = (f, n) => (f.dir === '' ? n : path.join(f.dir, n));
const fbCanUp = (f) => f.dir !== '' && (path.dirname(f.dir) !== f.dir || WIN);
function fbOpen(dir, sel) {
  const hid = S.fb ? S.fb.hid : false;
  S.fb = { dir, names: fbNames(dir, hid), i: 0, off: 0, hid, q: '', qp: 0, filt: false };
  const rows = fbRows(), j = sel ? rows.findIndex((r) => r.k === 'dir' && r.n === sel) : -1;
  S.fb.i = j >= 0 ? j : 0;
  if (dir === '') {
    const f = S.fb;
    listDrives((root) => {
      if (S.fb !== f) return;
      const current = (f.i || f.names.includes(sel)) ? fbRows()[f.i]?.n : null;
      const selected = root === sel && !f.q ? sel : current;
      f.names.push(root); f.names.sort();
      f.i = Math.max(0, fbRows().findIndex((row) => row.n === selected));
      render();
    });
  }
}
function fbRows() {
  const f = S.fb, r = [];
  if (f.dir !== '') r.push({ k: 'here' }, { k: 'new' });
  if (fbCanUp(f)) r.push({ k: 'up' });
  if (f.dir === os.homedir() && !f.q) {
    for (const x of (Array.isArray(CFG.recent) ? CFG.recent : [])) {
      if (r.filter((y) => y.k === 'recent').length >= 5) break;
      if (!x || typeof x.dir !== 'string' || !x.dir || !fs.existsSync(x.dir)) continue;
      const dir = realFolder(x.dir);
      if (!sameFolder(dir, f.dir) && !r.some((y) => y.k === 'recent' && samePath(y.dir, dir))) r.push({ k: 'recent', dir });
    }
  }
  const q = f.q.toLowerCase(), ds = f.names.filter((n) => !q || n.toLowerCase().includes(q));
  for (const n of ds) r.push({ k: 'dir', n });
  if (!ds.length && f.dir !== '') r.push({ k: 'none' });
  return r;
}
function fbActivate() {
  const f = S.fb, r = fbRows()[f.i]; if (!r || r.k === 'none') return;
  if (r.k === 'here') return openFolder(f.dir);
  if (r.k === 'new') { setPrompt('', 'folder'); return render(); }
  if (r.k === 'recent') return openFolder(r.dir);
  if (r.k === 'up') { const par = path.dirname(f.dir); if (par === f.dir) fbOpen('', f.dir); else fbOpen(par, path.basename(f.dir)); }
  else fbOpen(fbPath(f, r.n));
  render();
}
/** Espacio: abrir el chat en la carpeta resaltada (sin entrar en ella). */
function fbChoose() {
  const f = S.fb, r = fbRows()[f.i]; if (!r || r.k === 'none') return;
  if (r.k === 'dir') return openFolder(fbPath(f, r.n));
  if (r.k === 'up') return openFolder(path.dirname(f.dir));
  return fbActivate();
}
function fbUp() { const f = S.fb; if (!fbCanUp(f)) return; const par = path.dirname(f.dir); if (par === f.dir) fbOpen('', f.dir); else fbOpen(par, path.basename(f.dir)); }
function fbKey(k, raw) {
  const f = S.fb;
  if (f.filt) { // escribiendo un filtro
    const n = fbRows().length;
    if (k === 'esc') { f.filt = false; f.q = ''; f.i = 0; }
    else if (k === 'enter') { f.filt = false; f.i = clamp(f.i, 0, n - 1); }
    else if (k === 'up') f.i = Math.max(0, f.i - 1);
    else if (k === 'down') f.i = Math.min(n - 1, f.i + 1);
    else { const r = editBuf(f.q, f.qp, k, raw); if (r) { const ch = r.s !== f.q; f.q = r.s; f.qp = r.pos; if (ch) { const j = fbRows().findIndex((x) => x.k === 'dir'); f.i = f.q && j >= 0 ? j : 0; } } } // al filtrar, la selección salta a la primera coincidencia
    return render();
  }
  const n = fbRows().length;
  if (k === 'esc') { if (f.q) { f.q = ''; f.i = 0; } else S.fb = null; }
  else if (k === 'q') S.fb = null;
  else if (k === 'up' || k === 'k') f.i = Math.max(0, f.i - 1);
  else if (k === 'down' || k === 'j') f.i = Math.min(n - 1, f.i + 1);
  else if (k === 'pgup') f.i = Math.max(0, f.i - 8);
  else if (k === 'pgdn') f.i = Math.min(n - 1, f.i + 8);
  else if (k === 'home' || k === 'g') f.i = 0;
  else if (k === 'end' || k === 'G') f.i = n - 1;
  else if (k === 'left' || k === 'h' || k === 'bs') fbUp();
  else if (k === 'enter' || k === 'right' || k === 'l') return fbActivate();
  else if (k === ' ') return fbChoose();
  else if (k === 'n' && f.dir !== '') setPrompt('', 'folder');
  else if (k === '/') { f.filt = true; f.qp = [...f.q].length; }
  else if (k === '.') { const sel = (fbRows()[f.i] || {}).n; f.hid = !f.hid; if (f.dir !== '') f.names = fbNames(f.dir, f.hid); f.i = Math.max(0, fbRows().findIndex((r) => r.k === 'dir' && r.n === sel)); f.off = 0; }
  else if (k === '~') fbOpen(os.homedir());
  render();
}

function recordFolder(d) {
  const recent = [{ dir: realFolder(d), t: Date.now() }];
  for (const x of Array.isArray(CFG.recent) ? CFG.recent : []) {
    if (recent.length === 12) break;
    if (!x || typeof x.dir !== 'string' || !x.dir) continue;
    const dir = realFolder(x.dir);
    if (!recent.some((y) => samePath(y.dir, dir))) recent.push({ ...x, dir });
  }
  CFG.recent = recent;
  saveCfg();
}

function openFolder(txt) {
  const t = txt.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  // un nombre suelto ("mi-app") o ruta relativa se crea junto a tus otros proyectos; rutas completas, "~" y "./" funcionan igual que antes
  const d = path.isAbsolute(t) || /^\.\.?([\\/]|$)/.test(t) ? path.resolve(t) : path.resolve(newFolderBase(), t);
  let ok = false; try { ok = fs.statSync(d).isDirectory(); } catch { /* no existe */ }
  if (!txt.trim()) { flash(T.missing + ': ' + shortPath(d)); return; }
  if (!ok) { // carpeta nueva: Enter otra vez la crea (con confirmación para no crear carpetas por un error de tecleo)
    if (S.confirmMk !== d) { S.confirmMk = d; setPrompt(txt, 'folder'); flash(T.mkAsk + ': ' + baseName(d)); return; }
    S.confirmMk = null;
    try { fs.mkdirSync(d, { recursive: true }); } catch (e) { flash(T.mkFail + ': ' + String(e.message).split('\n')[0]); return; }
  }
  const dir = realFolder(d);
  S.fb = null; recordFolder(dir);
  const proj = S.projects.find((p) => sameFolder(p.cwd, dir)) || { key: '__open', name: baseName(dir), sessions: [], mtime: Date.now() };
  launch({ ...proj, cwd: dir }, null);
}

function onKeyTree(raw) {
  const k = KEYMAP[raw] || raw;
  const L = flatList(); const e = L[S.c];
  const top = () => { const i = flatList().findIndex((x) => x.t === 'p' && x.p === e.p); if (i >= 0) S.c = i; };
  if (k === 'ctrlc') return quit();
  if (k === 'focus') return reloadKeep();
  if (k === 'f6') { const key = EMBED ? E.shown : null; return key ? closeChat(key) : flash(T.notOpen); }
  if (k === 'f2') { if (EMBED && E.sessions.has(E.shown)) { E.focus = 'right'; render(); } return; }
  if (k === 'f1') return;
  if (S.help) { S.help = false; return render(); }
  if (k === 'ctrlp' || k === 'f5') { S.qs = S.qs ? null : { q: '', pc: 0, i: 0, off: 0 }; return render(); }
  if (S.qs) {
    if (k === 'esc') S.qs = null;
    else if (k === 'enter') {
      const it = qsItems()[S.qs.i]; S.qs = null;
      if (it) {
        S.open = it.p.key; S.query = ''; queryChanged();
        const i = flatList().findIndex((x) => x.t === 's' && x.s.id === it.s.id); if (i >= 0) S.c = i;
        render(); return launch(it.p, it.s);
      }
    }
    else if (k === 'up') S.qs.i = Math.max(0, S.qs.i - 1);
    else if (k === 'down') S.qs.i = Math.min(qsItems().length - 1, S.qs.i + 1);
    else { const r = editBuf(S.qs.q, S.qs.pc, k, raw); if (r) { if (r.s !== S.qs.q) S.qs.i = 0; S.qs.q = r.s; S.qs.pc = r.pos; } }
    return render();
  }
  if (S.prompt !== null) {
    if (k === 'esc') S.prompt = null;
    else if (k === 'enter') {
      const t = S.prompt, kind = S.promptKind, tgt = S.renameTarget; S.prompt = null; render();
      return kind === 'rename' ? doRename(tgt, t) : openFolder(t);
    }
    else { const r = editBuf(S.prompt, S.pc, k, raw); if (r) { S.prompt = r.s; S.pc = r.pos; } }
    return render();
  }
  if (S.fb) return fbKey(k, raw);
  if (S.searching) {
    if (k === 'esc') { S.query = ''; S.searching = false; S.c = 0; queryChanged(); }
    else if (k === 'enter') {
      S.searching = false;
      const en = L[S.c]; // con una conversación marcada, ⏎ la abre ya (como el salto rápido); sobre un proyecto solo termina de escribir
      if (en && en.t === 's') { render(); return launch(en.p, en.s); }
    }
    else if (k === '\t') { S.deep = !S.deep; queryChanged(); }
    else if (k === 'up') S.c = Math.max(0, S.c - 1);
    else if (k === 'down') S.c = Math.min(L.length - 1, S.c + 1);
    else {
      const r = editBuf(S.query, S.qpos, k, raw);
      if (r) {
        const ch = r.s !== S.query; S.query = r.s; S.qpos = r.pos;
        if (ch) { queryChanged(); const i = flatList().findIndex((x) => x.t === 's'); S.c = S.query.trim() && i >= 0 ? i : 0; } // se marca el primer resultado
      }
    }
    return render();
  }
  S.flash = '';
  switch (k) {
    case 'q': return quit();
    case 'up': case 'k': S.c = Math.max(0, S.c - 1); break;
    case 'down': case 'j': S.c = Math.min(L.length - 1, S.c + 1); break;
    case 'pgup': S.c = Math.max(0, S.c - 8); break;
    case 'pgdn': S.c = Math.min(L.length - 1, S.c + 8); break;
    case 'home': case 'g': S.c = 0; break;
    case 'end': case 'G': S.c = Math.max(0, L.length - 1); break;
    case 'enter': case 'right': case 'l':
      if (!e) break;
      if (e.t === 'p') { S.open = (e.open && k === 'enter') ? null : e.p.key; top(); }
      else if (e.t === 'm') { S.more.add(e.p.key); flatMemo = null; }
      else if (e.t === 'l') { const x = E.sessions.get(e.key); if (x) { x.unseen = false; E.shown = e.key; E.focus = 'right'; } return render(); }
      else return launch(e.p, e.t === 's' ? e.s : null);
      break;
    case 'left': case 'h':
      if (!e) break;
      if (e.t !== 'p') top(); else { S.open = null; top(); }
      break;
    case 'n': if (e) return launch(e.p, null); break;
    case '/': S.searching = true; S.qpos = [...S.query].length; break;
    case 'r': reloadKeep(); return;
    case '?': S.help = true; break;
    case 'o': fbOpen(os.homedir()); break;
    case 'R': if (e && e.t === 's') { setPrompt(e.s.title, 'rename'); S.renameTarget = e.s; } break;
    case 'a':
      if (e && e.t === 's') {
        const added = toggleArchive(e.s.id);
        saveCfg(); S.flash = added ? T.archMsg : T.unarchMsg;
      }
      break;
    case 'c': {
      const key = e && e.t === 's' && S.live.has(e.s.id) ? (chatKeyOf(e.s.id) || e.s.id) : e && e.t === 'l' ? e.key : EMBED ? E.shown : null;
      return key ? closeChat(key) : flash(T.notOpen);
    }
    case 't': case 'f9': return toggleTheme(); // tema claro/oscuro en caliente
    case 'b': return toggleGit(); // panel de git (F8 en macOS pide Fn: por defecto son las teclas multimedia)
    case 'i': case 'f7':
      if (e && e.t === 's') {
        if (EMBED) return openGallery(e.p.name, e.s);
        imagesOf(e.s).then(async (imgs) => { // con tmux no hay panel propio: se abren en el visor del sistema
          if (!imgs.length) return flash(T.noImages);
          flash(await openerMessage(openExternal, exportImages(imgs).dir, T.imgFolder, T.imgOpenFailed));
        });
      } else if (EMBED) return openGalleryShown();
      break;
    case '[': return adjustSidebar(-4);
    case ']': return adjustSidebar(4);
    case 'H': S.showHidden = !S.showHidden; invalidateView(); break;
    case 'p': case 'x':
      if (e) {
        const pr = e.p, f = k === 'p' ? 'pinned' : 'hidden';
        toggleProject(pr, f);
        const i = flatList().findIndex((x) => x.t === 'p' && x.p === pr);
        if (i >= 0) S.c = i;
        S.flash = f === 'hidden' ? (pr.hidden ? T.hiddenMsg : '') : (pr.pinned ? T.pinMsg : '');
      }
      break;
    case 'esc': if (S.query) { S.query = ''; S.c = 0; queryChanged(); } break;
    default: break;
  }
  render();
}

function idle() {
  const draw = () => {
    const c = process.stdout.columns || 80, r = process.stdout.rows || 24;
    const rows = [[C.brand + C.bold, '» Hop\u0001deck'], [C.text, T.idle1], [C.dim, T.idle2], ['', ''], [C.dim, T.idle3]];
    let out = '\x1b[2J\x1b[?25l';
    const art = mascotArt(c, r - rows.length - 2), gap = art.length ? 1 : 0; // el panel de tmux también lleva la mascota, si cabe
    const top = art.length ? Math.max(1, Math.floor((r - art.length - gap - rows.length) / 2) + 1) : Math.max(1, Math.floor(r / 2) - 2);
    art.forEach((_, j) => { out += `\x1b[${top + j};1H${mascotRow(art, j, c)}`; });
    rows.forEach(([st, t], i) => { out += `\x1b[${top + art.length + gap + i};${Math.max(1, Math.floor((c - strW(t.replace('\u0001', ''))) / 2) + 1)}H${st}${paintMark(t)}${R}`; });
    process.stdout.write(out);
  };
  watchShutdown(); idleCursor = true;
  draw(); process.stdout.on('resize', draw);
  setInterval(() => { /* mantiene vivo el panel */ }, 1 << 30);
}

function installedTmux() {
  if (WIN) return null;
  const result = cp.spawnSync('tmux', ['-V'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? parseTmuxVersion(result.stdout) : null;
}

/** Crea (o reabre) la sesión tmux: panel lateral con el hub + panel derecho para los chats. */
function bootstrap() {
  const cols = process.stdout.columns || 120, rows = process.stdout.rows || 32;
  const sock = ['-L', 'hopdeck'], name = sessionName(), target = '=' + name;
  const has = cp.spawnSync('tmux', [...sock, 'has-session', '-t', target], { stdio: 'ignore' }).status === 0;
  let created = false;
  if (!has) {
    const confDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopdeck-tmux-'));
    const conf = path.join(confDir, 'tmux.conf');
    try {
      fs.writeFileSync(conf, [
        'set -g default-shell /bin/sh', 'set -g mouse on', 'set -g escape-time 10', 'set -g history-limit 50000',
        'set -g focus-events on', 'set -g default-terminal "screen-256color"', ...(TRUE ? ['set -ga terminal-overrides ",*:Tc"'] : []),
        'set -g status on', 'set -g status-style "bg=default,fg=colour244"', 'set -g status-left ""', 'set -g status-right-length 120',
        `set -g status-right "#[fg=colour105]F1#[fg=colour244] ${T.bar1}   #[fg=colour105]F2#[fg=colour244] ${T.bar2}   #[fg=colour105]Ctrl+b d#[fg=colour244] ${T.bar3} "`,
        'setw -g window-status-format ""', 'setw -g window-status-current-format ""',
        'set -g pane-border-status top',
        'set -g pane-border-format "#{?@hopdeck_title, #[fg=colour105#,bold]#{@hopdeck_title}#[default] ,}"',
        'set -g pane-border-style "fg=colour239"', 'set -g pane-active-border-style "fg=colour105"',
        'bind -n F1 select-pane -L', 'bind -n F2 select-pane -R', '',
      ].join('\n'));
      const me = [process.execPath, __filename];
      const t = (...a) => cp.execFileSync('tmux', [...sock, ...a], { encoding: 'utf8' }).trim();
      const right = t('-f', conf, 'new-session', '-d', '-s', name, '-x', String(cols), '-y', String(rows), '-P', '-F', '#{pane_id}',
        ['env', 'HOPDECK_INSIDE=1', ...tmuxProviderEnv(), ...me, '--idle'].map(sq).join(' '));
      created = true;
      const sw = CFG.sidebar ? clamp(CFG.sidebar, 24, 80) : clamp(Math.floor(cols * 0.3), 38, 46);
      const left = t('split-window', '-hb', '-t', right, '-l', String(sw), '-P', '-F', '#{pane_id}',
        ['env', 'HOPDECK_INSIDE=1', ...tmuxProviderEnv(), ...me, '--sidebar', ...extraArgs].map(sq).join(' '));
      t('select-pane', '-t', left);
    } catch (err) {
      if (created) cp.spawnSync('tmux', [...sock, 'kill-session', '-t', target], { stdio: 'ignore' });
      console.error(T.tmuxStartFailed(clean(err.message)));
      process.exitCode = 1;
      return;
    } finally { try { fs.rmSync(confDir, { recursive: true, force: true }); } catch { /* */ } }
  }
  const result = cp.spawnSync('tmux', [...sock, 'attach', '-t', target], { stdio: 'inherit' });
  if (result.status !== 0) {
    if (created) cp.spawnSync('tmux', [...sock, 'kill-session', '-t', target], { stdio: 'ignore' });
    console.error(T.tmuxAttachFailed(result.error?.message || result.signal || result.status));
    process.exitCode = result.status || 1;
  }
}

// ───────────────────────── modo embebido (PowerShell / sin tmux) ─────────────────────────
// Un terminal virtual (xterm headless + PTY) dibujado dentro del panel derecho.
const UNIX_PTY = ['darwin', 'linux'].includes(process.platform);
function spawnHelper() {
  const system = process.platform + '-' + process.arch;
  try {
    const entry = require.resolve('@lydell/node-pty');
    const platformEntry = require.resolve('@lydell/node-pty-' + system, { paths: [path.dirname(entry)] });
    const helper = path.resolve(path.dirname(platformEntry), '..', 'prebuilds', system, 'spawn-helper');
    return fs.existsSync(helper) ? helper : null;
  } catch { return null; }
}
const spawnHelperHint = (helper) => helper ? T.ptyChmod(sq(helper)) : T.ptyGeneric;

function loadDeps() {
  try { return { pty: require('@lydell/node-pty'), Terminal: require('@xterm/headless').Terminal }; } catch { return null; }
  finally { profile.first('loadDepsDone'); }
}

/** Límites de un panel lateral al arrastrar su borde con el ratón: del 15 % al 50 % del ancho (y nunca menos de 20 columnas). */
const panelLimits = (W) => ({ min: Math.min(Math.max(20, Math.round(W * 0.15)), Math.floor(W * 0.5)), max: Math.max(20, Math.floor(W * 0.5)) });
/** Ancho de la lista (panel izquierdo): el guardado por el usuario, o 30 % del terminal por defecto. */
const sideWidth = (W) => (E.hideSide ? 0 : CFG.sidebar ? clamp(CFG.sidebar, panelLimits(W).min, panelLimits(W).max) : clamp(Math.floor(W * 0.3), 36, 46));
/** Ancho del panel de git (derecho): el guardado por el usuario, o GIT_W por defecto. */
const gitWidth = (W) => (CFG.gitw ? clamp(CFG.gitw, panelLimits(W).min, panelLimits(W).max) : GIT_W);

function embedLayout() {
  const W = process.stdout.columns || 100, H = process.stdout.rows || 30;
  const SW = sideWidth(W);
  const room = Math.max(10, W - SW - (SW ? 1 : 0));
  const gw = gitWidth(W);
  const GW = E.git && room - gw - 1 >= GIT_MIN_CHAT ? gw : 0; // tercer panel (git): solo si el chat conserva un ancho cómodo
  return { W, H, SW, GW, rw: GW ? room - GW - 1 : room, rh: Math.max(3, H - 1), th: Math.max(3, H - 3) };
}

/**
 * Arrastre de una línea divisoria: `x` es la columna (desde 1) donde está el ratón. La lista ocupa las columnas anteriores
 * a la línea y el panel de git las posteriores. El chat conserva siempre su ancho mínimo, así el panel de git no desaparece.
 */
function dragPanel(which, x) {
  const { W, SW, GW } = embedLayout(), l = panelLimits(W);
  if (which === 'side') {
    const hi = Math.max(l.min, Math.min(l.max, W - 1 - (GW ? GW + 1 + GIT_MIN_CHAT : 40)));
    const n = clamp(x - 1, l.min, hi);
    if (n === SW) return;
    CFG.sidebar = n;
  } else {
    const hi = Math.max(l.min, Math.min(l.max, W - (SW ? SW + 1 : 0) - 1 - GIT_MIN_CHAT));
    const n = clamp(W - x, l.min, hi);
    if (n === GW) return;
    CFG.gitw = n;
  }
  embedResize();
}

// ───────────────────────── panel de git (tercer panel, F8) ─────────────────────────
const GIT_W = 38, GIT_MIN_CHAT = 60;
const GITC = new LRU(32); // carpeta → { t, loading, read }
let background;
function gitInfo(cwd, checkNow = false) {
  const hit = GITC.get(cwd), now = Date.now();
  if (hit && (hit.loading || (!checkNow && (background?.focused === false || now - hit.t < 4000)))) return hit.read?.data ?? null;
  const entry = { t: now, loading: true, read: hit?.read };
  GITC.set(cwd, entry);
  gitlib.refreshGit(cwd, entry.read).then((result) => {
    const changed = entry.read !== result;
    entry.read = result; entry.t = Date.now(); entry.loading = false;
    if (changed && GITC.peek(cwd) === entry && active && E.git) scheduleRender();
  });
  return entry.read?.data ?? null;
}
const gitCwd = () => {
  const sh = E.sessions.get(E.shown);
  if (sh && sh.cwd) return sh.cwd;
  const e = !S.help && !S.qs ? flatList()[S.c] : null;
  return e && e.p ? e.p.cwd : null;
};
function toggleGit() {
  if (!EMBED) return flash(T.gitOnlyEmbed);
  if (!E.git) {
    const W = process.stdout.columns || 100, SW = sideWidth(W);
    const need = SW + (SW ? 1 : 0) + GIT_MIN_CHAT + gitWidth(W) + 1;
    if ((process.stdout.columns || 100) < need) return flash(T.gitNarrow(need));
  }
  E.git = !E.git; CFG.git = E.git; saveCfg();
  embedResize();
}
/** Las `rh` filas del panel de git: título, línea y contenido (rama, cambios, ramas recientes, actividad de ramas). */
function gitRows(GW, rh) {
  const cwd = gitCwd(), d = cwd ? gitInfo(cwd) : null;
  const out = [fit([[' ⎇ Git', C.accent + C.bold], [cwd ? '  ' + baseName(cwd) : '', C.dim]], GW), C.faint + '─'.repeat(GW) + R];
  const body = [], line = (...segs) => body.push(segs);
  const row = (left, right, rc) => body.push({ left, right, rc });
  if (!cwd) line([' ' + T.gitNone, C.dim]);
  else if (!d) line([' ' + spin() + ' …', C.accent]);
  else if (!d.ok) { line([' ' + (d.missing ? T.gitMissing : d.repo ? T.gitErr : T.gitNoRepo), C.dim]); if (d.err && d.repo && !d.missing) line([' ' + d.err, C.faint]); }
  else {
    const s = d.status, n = s.files.length, now = Date.now();
    line([' ', ''], [(s.detached ? '⌀ ' : '⎇ ') + s.branch, C.brand + C.bold], [s.ahead ? '  ↑' + s.ahead : '', C.ok], [s.behind ? '  ↓' + s.behind : '', C.warn]);
    line(n ? [' ● ', C.warn] : [' ✔ ', C.ok], [n ? T.gitDirty(n) : T.gitClean, n ? C.warn : C.dim]);
    const room = Math.max(0, Math.min(6, rh - 2 - 14));
    for (const f of s.files.slice(0, room)) {
      const code = f.x === '?' ? '?' : f.x !== ' ' ? f.x : f.y;
      line(['   ', ''], [code + ' ', code === 'D' ? C.brand : code === 'M' ? C.warn : C.ok], [f.path, C.text]);
    }
    if (n > room && room > 0) line(['   ', ''], [T.gitMore(n - room), C.dim]);
    body.push(null);
    line([' ' + T.gitBranches, C.dim + C.bold]);
    for (const b of d.branches.slice(0, 5)) row([[b.cur ? '  ● ' : '    ', b.cur ? C.ok : ''], [b.name, b.cur ? C.text + C.bold : C.text]], b.t ? ago(b.t * 1000) : '');
    body.push(null);
    line([' ' + T.gitActivity, C.dim + C.bold]);
    if (!d.activity.length) line(['   ' + T.gitNoActivity, C.dim]);
    for (const a of d.activity) {
      const fresh = now - a.t * 1000 < 10 * 60 * 1000, mark = [fresh ? '  ● ' : '    ', fresh ? C.brand : ''];
      const txt = a.k === 'switch' ? [[a.from, C.dim], [' → ', C.accent], [a.to, C.text]]
        : a.k === 'create' ? [['+ ', C.ok], [a.name, C.text], ...(a.from !== 'HEAD' && strW(a.name) + strW(a.from) + strW(T.gitFrom) + 19 <= GW ? [[' ' + T.gitFrom + ' ' + a.from, C.dim]] : [])]
        : a.k === 'merge' ? [['⇄ merge ', C.accent], [a.what, C.text]] : [['↻ rebase', C.accent]];
      row([mark, ...txt], ago(a.t * 1000));
    }
  }
  for (const b of body) {
    if (out.length >= rh) break;
    if (b === null) out.push(' '.repeat(GW));
    else if (Array.isArray(b)) out.push(fit(b, GW));
    else { const rw = strW(b.right) + 1; out.push(fit(b.left, GW - rw) + fit([[b.right, b.rc || C.dim], [' ', '']], rw)); }
  }
  while (out.length < rh) out.push(' '.repeat(GW));
  return out;
}

function sgr(c, fgMode) {
  const base = fgMode ? 30 : 40;
  const isDef = fgMode ? c.isFgDefault() : c.isBgDefault();
  if (isDef) return '';
  const v = fgMode ? c.getFgColor() : c.getBgColor();
  if (fgMode ? c.isFgRGB() : c.isBgRGB()) {
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    return TRUE ? `;${base + 8};2;${r};${g};${b}` : `;${base + 8};5;${rgbTo256(r, g, b)}`;
  }
  if (v < 8) return `;${base + v}`;
  if (v < 16) return `;${base + 60 + v - 8}`;
  return `;${base + 8};5;${v}`;
}

const termRows = new WeakMap();
function termRow(term, y, width, sel, from = 0) {
  const buf = term.buffer.active, line = buf.getLine(buf.viewportY + y);
  // xterm 6 guarda los caracteres simples y sus estilos en tres enteros por celda.
  // Las celdas combinadas o con atributos extendidos usan el dibujo normal.
  const raw = line?._line, data = raw?._data;
  if (sel || from || width !== term.cols || !(data instanceof Uint32Array) || data.length !== line.length * 3 ||
      !raw._combined || !raw._extendedAttrs || Object.keys(raw._combined).length || Object.keys(raw._extendedAttrs).length) {
    return drawTermRow(term, buf, line, width, sel, from);
  }
  let cache = termRows.get(term);
  if (!cache) { cache = new Map(); termRows.set(term, cache); }
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength), hit = cache.get(raw);
  if (hit && hit.width === width && hit.bytes.equals(bytes)) return hit.row;
  if (!hit && cache.size >= term.rows * 2) cache.delete(cache.keys().next().value);
  const row = drawTermRow(term, buf, line, width, sel, from);
  cache.set(raw, { width, bytes: Buffer.from(bytes), row });
  return row;
}

function drawTermRow(term, buf, line, width, sel, from) {
  let out = '', used = 0, last = null;
  if (line) {
    const cell = buf.getNullCell();
    for (let x = from; x < from + width && x < term.cols; x++) {
      const c = line.getCell(x, cell);
      if (!c) break;
      const w = c.getWidth();
      if (w === 0) continue;
      const ch = c.getChars() || ' ';
      if (used + w > width) break;
      const inSel = sel && x >= sel[0] && x <= sel[1];
      const st = (inSel && !c.isInverse() ? ';7' : '') + (c.isBold() ? ';1' : '') + (c.isDim() ? ';2' : '') + (c.isItalic() ? ';3' : '') + (c.isUnderline() ? ';4' : '') +
        (c.isInverse() ? ';7' : '') + (c.isInvisible() ? ';8' : '') + (c.isStrikethrough() ? ';9' : '') + sgr(c, true) + sgr(c, false);
      if (st !== last) { out += '\x1b[0m' + (st ? '\x1b[' + st.slice(1) + 'm' : ''); last = st; }
      out += ch; used += w;
    }
  }
  return out + '\x1b[0m' + ' '.repeat(Math.max(0, width - used));
}

/** Texto con la marca en dos colores: \u0001 separa "Hop" (color de marca) de "deck" (color del texto). */
const paintMark = (t) => t.replace('\u0001', R + C.text + C.bold);

/** La mascota, del mayor tamaño que quepa (en `width` columnas y `rows` filas); nada si no cabe ni la más pequeña o si no hay colores. */
function mascotArt(width, rows) {
  if (NOCOL) return [];
  const n = mascot.sizeFor(width - 2, rows);
  return n ? mascot.render(n) : [];
}

/** Una fila de la mascota centrada en `width` columnas. */
function mascotRow(art, j, width) {
  const n = art.length * 2, pad = Math.max(0, Math.floor((width - n) / 2));
  return ' '.repeat(pad) + art[j] + ' '.repeat(Math.max(0, width - pad - n));
}

function idleRow(y, width, height) {
  const k = T.k;
  const rows = [[C.brand + C.bold, '» Hop\u0001deck'], [C.text, T.idle1], [C.dim, T.idle2], ['', ''], [C.accent, `⏎ ${k.resume}   n ${k.neu}   / ${k.find}   ? ${T.kHelp}`], [C.dim, T.idle3]];
  const art = mascotArt(width, height - rows.length - 2); // la mascota va encima del texto, si cabe
  const gap = art.length ? 1 : 0;
  const start = art.length ? Math.floor((height - art.length - gap - rows.length) / 2) : Math.floor(height / 2) - 2;
  const j = y - start;
  if (j >= 0 && j < art.length) return mascotRow(art, j, width);
  const i = j - art.length - gap;
  if (i < 0 || i >= rows.length) return ' '.repeat(width);
  const [st, t] = rows[i];
  const vis = t.replace('\u0001', ''), pad = Math.max(0, Math.floor((width - strW(vis)) / 2));
  return ' '.repeat(pad) + st + paintMark(t) + R + ' '.repeat(Math.max(0, width - pad - strW(vis)));
}

function loaderRow(y, width, height, title) {
  const rows = [[C.accent + C.bold, spin() + '  ' + T.opening + '…'], [C.dim, title]];
  const i = y - (Math.floor(height / 2) - 1);
  if (i < 0 || i >= rows.length) return ' '.repeat(width);
  const [st, t0] = rows[i];
  const t = strW(t0) > width - 2 ? t0.slice(0, Math.max(0, width - 3)) + '…' : t0;
  const pad = Math.max(0, Math.floor((width - strW(t)) / 2));
  return ' '.repeat(pad) + st + t + R + ' '.repeat(Math.max(0, width - pad - strW(t)));
}

// ───────────────────────── imágenes de las conversaciones ─────────────────────────
// Claude Code guarda las imágenes adjuntas como bloques base64 dentro del historial. Se muestran con
// "medios bloques" (▀: dos píxeles por celda), que funciona en cualquier terminal con color.
const IMG = new LRU(3, 150 * 1024 * 1024); // archivo → { m, images }

const maxImages = () => (CFG.maxImages > 0 ? CFG.maxImages : 200); // configurable en ~/.hopdeck.json
const previewMsgs = () => (CFG.previewMsgs > 0 ? CFG.previewMsgs : 12);
const extractImages = (file) => images.extractImages(file, maxImages());

async function imagesOf(x) {
  const key = provider.isCodex ? 'codex:' + x.id : x.file, hit = IMG.get(key);
  if (hit && hit.m === x.mtime && Date.now() < hit.until) return hit.images;
  const entry = { m: x.mtime, until: provider.isCodex ? Date.now() + 2000 : Infinity,
    images: provider.isCodex ? codexHistory().imagesSession(x, maxImages()) : extractImages(x.file) };
  IMG.set(key, entry);
  try {
    const list = await entry.images;
    if (IMG.peek(key) === entry) IMG.weigh(key, list.reduce((bytes, im) => bytes + im.data.length * 2, 0));
    return list;
  } catch (err) { if (IMG.peek(key) === entry) IMG.delete(key); throw err; }
}

/** Abre un archivo o carpeta con el programa por defecto del sistema. */
function openExternal(target, { platform = process.platform, env = process.env, spawn = cp.spawn, onError } = {}) {
  if (env.HOPDECK_OPEN_LOG) {
    try { fs.appendFileSync(env.HOPDECK_OPEN_LOG, target + '\n'); return Promise.resolve(true); } catch { return Promise.resolve(false); }
  }
  const open = (command, file) => spawnOpener(command, file, { spawn, onError });
  if (platform === 'win32') return open('explorer.exe', target);
  if (platform === 'darwin') return open('open', target);
  if (isWSL({ platform, env })) {
    try { return open('explorer.exe', cp.execFileSync('wslpath', ['-w', target], { encoding: 'utf8' }).trim()); } catch { /* */ }
  }
  return open('xdg-open', target);
}
async function openerMessage(open, target, success, failed) {
  let missing = false;
  const ok = await open(target, { onError: (error, command) => { missing = process.platform === 'linux' && command === 'xdg-open' && error.code === 'ENOENT'; } });
  return ok ? success : failed(missing);
}
function openerNote(t) { E.note = { t, until: Date.now() + 2500 }; scheduleRender(); }

/**
 * Extensión de una imagen según sus primeros bytes (no según el "media_type" del historial, que no es de fiar:
 * un resultado de herramienta podría declarar "image/exe" y acabaría guardado y abierto como programa).
 * Devuelve null si no es un formato de imagen conocido.
 */
function imageExt(im) {
  const b = Buffer.from(String(im.data).slice(0, 64), 'base64');
  if (b.length >= 4 && b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  return null;
}

const EXPORT_DIRS = new Set();
/** Guarda las imágenes en una carpeta temporal privada (aleatoria, solo del usuario) y devuelve sus rutas. */
function exportImages(images) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopdeck-images-')); EXPORT_DIRS.add(dir);
  return { dir, files: images.map((im, i) => {
    const ext = imageExt(im), f = path.join(dir, `imagen-${i + 1}.${ext || 'bin'}`);
    fs.writeFileSync(f, Buffer.from(im.data, 'base64'), { mode: 0o600 });
    return ext ? f : null; // lo que no es una imagen reconocible se guarda como .bin y no se abre
  }) };
}
function cleanExports() { for (const d of EXPORT_DIRS) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* */ } } EXPORT_DIRS.clear(); }

async function openGallery(project, x) {
  const g = { project, title: x.title, file: x.file, id: x.id, images: [], i: 0, loading: true, pending: false, dec: new Map(), cache: new Map() };
  if (E.hover) E.hover.g.pending = false;
  E.gallery = g; ensureSpin(); render();
  try { g.images = await imagesOf(x); } catch { g.images = []; }
  g.loading = false; if (E.gallery === g && active) render();
}

/** Galería del chat abierto: si es nuevo, su archivo es la sesión más reciente del proyecto. */
async function shownSession(x) {
  let sess = x.sid && S.projects.flatMap((p) => p.sessions).find((q) => q.id === x.sid);
  if (!sess) {
    await reloadAsync(null, true);
    const p = S.projects.find((q) => q.cwd === x.cwd);
    // un chat nuevo aún sin enlazar: solo vale una conversación creada después de abrirlo. Usar "la más reciente del proyecto"
    // podía mostrar la imagen de OTRA conversación cuando coincidía el número
    sess = p && p.sessions.find((q) => q.mtime >= (x.t0 || 0) - 2000);
  }
  return sess;
}

// ── Imágenes reales (Sixel): se usan si el terminal las admite; si no, la vista rápida con medios bloques ──
/** HOPDECK_SIXEL=1 las fuerza, =0 las apaga; sin definir, se usan si el terminal dijo que las admite (consulta DA1 al arrancar). */
// En Windows Terminal (1.22+) la respuesta del terminal no siempre atraviesa ConPTY, así que ahí se activa sin esperarla.
const sixelOn = () => process.env.HOPDECK_SIXEL === '1' || (process.env.HOPDECK_SIXEL !== '0' && (E.sixelDetected || (WIN && !!process.env.WT_SESSION)));

/**
 * Quita de la entrada las respuestas del terminal a nuestras consultas y las guarda en `st`:
 * DA1 (ESC [ ? 61;4;… c): el atributo 4 significa que admite Sixel; y el tamaño en píxeles de una celda (ESC [ 6 ; alto ; ancho t).
 */
function parseTermReplies(s, st) {
  return s
    .replace(/\x1b\[\?([0-9;]*)c/g, (m, attrs) => { st.sixelDetected = attrs.split(';').includes('4'); return ''; })
    .replace(/\x1b\[6;(\d+);(\d+)t/g, (m, hh, ww) => { const h = +hh, w = +ww; if (h >= 4 && h <= 200 && w >= 2 && w <= 100) st.cell = { w, h }; return ''; });
}

/** Secuencia que coloca el cursor y dibuja la imagen. Con HOPDECK_SIXEL_LOG (pruebas) la ruta y los datos se anotan en un archivo y no se escribe nada. */
function emitSixel(row, col, data) {
  if (process.env.HOPDECK_SIXEL_LOG) { try { fs.appendFileSync(process.env.HOPDECK_SIXEL_LOG, JSON.stringify({ row, col, data }) + '\n'); } catch { /* */ } return ''; }
  return `\x1b[${row};${col}H` + data;
}

/** Texto de una fila del terminal virtual y la columna de cada carácter (los de ancho 2 ocupan dos celdas). */
function rowChars(term, y) {
  const b = term.buffer.active, line = b.getLine(b.viewportY + y), cols = []; let text = '';
  if (!line) return { text, cols };
  const cell = b.getNullCell();
  for (let x = 0; x < term.cols; x++) {
    const c = line.getCell(x, cell); if (!c) break;
    if (c.getWidth() === 0) continue;
    const ch = c.getChars() || ' ';
    for (let i = 0; i < ch.length; i++) cols.push(x);
    text += ch;
  }
  return { text, cols };
}

/** ¿Hay un "[Image #N]" bajo la columna `col` de la fila `y`? Devuelve { n, x } o null. Tolera espacios no separables y caracteres anchos antes de la marca. */
function imageMarkerAt(term, y, col) {
  const { text, cols } = rowChars(term, y);
  for (const m of text.matchAll(/\[Image\s*#(\d+)\]/g)) {
    const x0 = cols[m.index], x1 = cols[m.index + m[0].length - 1];
    if (col >= x0 && col <= x1) return { n: +m[1], x: x0 };
  }
  return null;
}

async function openGalleryShown() {
  const x = E.sessions.get(E.shown); if (!x) return flash(T.notOpen);
  const sess = await shownSession(x);
  if (!sess) return flash(T.noImages);
  openGallery(x.project, sess);
}

/** Hover sobre un "[Image #N]" del chat: muestra esa imagen (si ya está en el historial) mientras el cursor siga encima. */
/** Cuadro flotante con la imagen del hover: se dibuja sobre el chat, pegado a la marca [Image #N], sin tapar el resto. */
function hoverPopup(hv, rw, th) {
  const g = hv.g, img = g.images[0]; if (!img) return null;
  const sxOn = sixelOn();
  const layout = sxOn ? { maxW: Math.max(8, Math.min(rw - 6, 36)), maxH: Math.max(2, Math.min(th - 5, 9)), cw: E.cell.w, ch: E.cell.h }
    : { maxW: Math.max(8, Math.min(rw - 6, 96)), maxH: Math.max(2, Math.min(th - 6, 18)) * 2 };
  const { result, key } = galleryImage(g, layout, () => E.hover === hv && !E.gallery);
  const d = g.dec.get(0), lab = ` [Image #${hv.n}] `;
  let rows, tw, sx = null;
  if (result?.iw) {
    const { display: data, iw, ih } = result;
    sx = { data, iw, ih, key: hv.k + ':' + key }; tw = iw; rows = Array.from({ length: ih }, () => ' '.repeat(iw));
  } else if (result) {
    rows = result.display; tw = result.tw;
  } else {
    const txt = d === undefined ? spin() + ' …' : `${T.imgNoPrev} (${img.media || '?'})`; // el formato ayuda a saber por qué no se pudo leer
    tw = Math.max(strW(lab) + 1, Math.min(strW(txt) + 2, Math.max(8, rw - 4)));
    rows = [fit([[' ' + txt, d === false ? C.warn : C.accent]], tw)];
  }
  const label = strW(lab) <= tw - 1 ? lab : '', b = C.accent;
  const box = [b + '╭─' + label + '─'.repeat(Math.max(0, tw - 1 - strW(label))) + '╮' + R,
    ...rows.map((r) => b + '│' + R + r + b + '│' + R),
    (() => { const h = ` ${T.imgClickHint} `; return strW(h) <= tw - 1 ? b + '╰─' + C.dim + h + b + '─'.repeat(tw - 1 - strW(h)) + '╯' + R : b + '╰' + '─'.repeat(tw) + '╯' + R; })()];
  const bw = tw + 2, bh = box.length, left = clamp(hv.at.x, 0, Math.max(0, rw - bw));
  let top = hv.at.y + 1; // debajo de la marca; si no cabe, encima; si tampoco, pegado al borde
  if (top + bh > th) top = hv.at.y - bh;
  if (top < 0) top = Math.max(0, th - bh);
  return { left, top, bw, rows: box, sixel: sx ? { ...sx, key: `${hv.k}|${sx.key}|${left},${top}` } : null };
}

/** La imagen que corresponde a "[Image #n]" en la conversación de este chat, o null si aún no está en el historial. */
async function imageForMarker(sh, n, y) {
  try {
    const sess = await shownSession(sh);
    if (!sess) return null;
    if (provider.isCodex) return await codexHistory().imageForNumber(sess, n, codexMarkerOffset(sh.term, y, n));
    const imgs = await imagesOf(sess);
    let img = imgs.find((im) => im.n === n) || (imgs.some((im) => im.n) ? null : imgs[n - 1]) || null;
    if (!img && imgs.length >= maxImages()) img = await images.findImageByNumber(sess.file, n); // pasó el límite de la galería: se busca en todo el archivo
    return img;
  } catch { return null; }
}

// Codex restarts image numbering in each user message. Count from the end of the
// terminal transcript so older visible messages resolve to their own attachment.
function codexMarkerOffset(term, y, n) {
  if (!Number.isInteger(y)) return 0;
  const b = term.buffer.active; let count = 0;
  for (let row = b.viewportY + y + 1; row < b.length; row++) {
    const text = b.getLine(row)?.translateToString(true) || '';
    for (const match of text.matchAll(/\[Image\s*#(\d+)\]/g)) if (+match[1] === n) count++;
  }
  return count;
}

/**
 * Clic en un "[Image #N]": abre esa imagen en el visor del sistema, a su tamaño real. En el terminal solo se puede dibujar una
 * vista rápida (dos píxeles por carácter): una captura de pantalla con texto de 1917 px de ancho queda en unos 50 y no se lee.
 */
async function openMarkerImage(sh, n, y) {
  const img = await imageForMarker(sh, n, y);
  if (!img) return openerNote(T.hoverMiss(n));
  const { files } = exportImages([img]);
  if (!files[0]) return openerNote(T.imgNoPrev); // no es una imagen reconocible: no se abre
  openerNote(await openerMessage(openExternal, files[0], T.imgOpened(n), T.imgOpenFailed));
}

function hoverChat(sh, x, y) {
  const { SW, rw } = embedLayout(), x0 = SW ? SW + 2 : 1;
  let n = 0, at = null;
  if (sh.ready && x >= x0 && y >= 3) {
    const hit = imageMarkerAt(sh.term, y - 3, x - x0);
    if (hit) { n = hit.n; at = { x: hit.x, y: y - 3 }; }
  }
  if (!n) { if (E.hover) { E.hover = null; scheduleRender(); } return; }
  const k = `${sh.sid || sh.t0}:${n}:${at.x}:${at.y}:${sh.term.buffer.active.viewportY}`;
  if (E.hover && E.hover.k === k) return;
  const hv = { n, k, at, g: { project: sh.project, title: sh.title, images: [], i: 0, loading: true, pending: false, dec: new Map(), cache: new Map() } };
  E.hover = hv; scheduleRender();
  (async () => {
    const img = await imageForMarker(sh, n, at.y);
    if (E.hover !== hv) return; // el cursor ya se fue
    if (!img) { hv.g.loading = false; E.note = { t: T.hoverMiss(n), until: Date.now() + 2000 }; return scheduleRender(); }
    hv.g.images = [img]; hv.g.loading = false; scheduleRender();
  })();
}

function pruneGallery(g) {
  for (const map of [g.dec, g.cache]) for (const index of map.keys()) if (Math.abs(index - g.i) > 2) map.delete(index);
}

function galleryImage(g, layout, visible) {
  const i = g.i, key = `${layout.maxW}:${layout.maxH}:${layout.cw || 0}:${layout.ch || 0}`;
  const hit = g.cache.get(i), decoded = g.dec.get(i);
  if (hit?.key === key) { g.pending = false; return { result: hit.result, key }; }
  if (decoded === false) { g.pending = false; return {}; }
  if (g.pending?.i === i && g.pending.key === key) return {};
  const job = g.pending = { i, key };
  const current = () => visible() && g.i === i && g.pending === job;
  if (decoded) g.dec.delete(i); // el búfer pasa al hilo y se recupera con el resultado
  ensureSpin();
  imageWorker.request({ img: decoded ? null : g.images[i], decoded, layout }, current).then((result) => {
    if (!current()) { if (g.pending === job) g.pending = false; return; }
    g.pending = false; g.dec.set(i, result?.decoded || false);
    if (result) g.cache.set(i, { key, result: { ...result, decoded: undefined, w: result.decoded.w, h: result.decoded.h } });
    else g.cache.delete(i);
    if (active) scheduleRender();
  });
  return {};
}

function galleryRows(rw, th, g = E.gallery) {
  const rows = [], blank = ' '.repeat(rw);
  const center = (segs) => { const t = segs.map((q) => q[0]).join(''); const pad = Math.max(0, Math.floor((rw - strW(t)) / 2)); return ' '.repeat(pad) + fit(segs, Math.max(1, rw - pad)); };
  const body = th - 1; let content = [];
  if (g.loading) content = [center([[spin() + '  ' + T.findImgs, C.accent]])];
  else if (!g.images.length) content = [center([[T.noImages, C.dim]])];
  else {
    const img = g.images[g.i];
    const { result } = galleryImage(g, { maxW: rw, maxH: body * 2 }, () => E.gallery === g);
    if (g.dec.get(g.i) === false) content = [center([[T.imgNoPrev, C.warn]]), center([[img.media + ' · o', C.dim]])];
    else if (!result) content = [center([[spin() + '  ' + T.decoding, C.accent]])];
    else {
      const { tw, display: img2 } = result;
      const pad = Math.floor((rw - tw) / 2);
      content = img2.map((l) => ' '.repeat(pad) + l + ' '.repeat(Math.max(0, rw - pad - tw)));
    }
  }
  const top = Math.max(0, Math.floor((body - content.length) / 2));
  for (let i = 0; i < body; i++) rows.push(content[i - top] !== undefined && i >= top ? content[i - top] : blank);
  rows.push(fit([[' ' + T.imgHint, C.accent]], rw));
  return rows;
}

function galleryKey(raw) {
  const g = E.gallery, k = KEYMAP[raw] || raw, n = g.images.length;
  if (k === 'esc' || k === 'q' || k === 'i' || k === 'f7' || k === 'ctrlc') E.gallery = null;
  else if (k === 'left' || k === 'h' || k === 'p') g.i = Math.max(0, g.i - 1);
  else if (k === 'right' || k === 'l' || k === 'n') g.i = Math.min(Math.max(0, n - 1), g.i + 1);
  else if (k === 'home') g.i = 0;
  else if (k === 'end') g.i = Math.max(0, n - 1);
  else if (k === 'o' && n) { cleanExports(); const { files } = exportImages(g.images); if (files[g.i]) openerMessage(openExternal, files[g.i], T.imgFolder, T.imgOpenFailed).then(openerNote); else E.note = { t: T.imgNoPrev, until: Date.now() + 2500 }; }
  if (g.pending && g.pending.i !== g.i) g.pending = false;
  pruneGallery(g); render();
}

// Vista previa de los últimos mensajes de la conversación seleccionada (cuando no hay un chat abierto).
const PREV = new LRU(200);
function previewFor(x) {
  const key = provider.isCodex ? x.id : x.file;
  const hit = PREV.get(key);
  if (hit && hit.m === x.mtime) return hit.msgs;
  const entry = { m: x.mtime, msgs: null };
  PREV.set(key, entry);
  const finish = (msgs) => { entry.msgs = msgs; if (PREV.peek(key) === entry && active) render(); };
  if (provider.isCodex) {
    codexHistory().previewSession(x, previewMsgs()).then((msgs) => {
      finish(msgs);
    }, () => {
      finish(x.first ? [{ role: 'user', text: x.first }] : []);
    });
    return null;
  }
  (async () => {
    let msgs = [];
    try {
      const fh = await fs.promises.open(x.file, 'r');
      try {
        const st = await fh.stat(); const len = Math.min(st.size, 512 * 1024);
        const buf = Buffer.alloc(len); await fh.read(buf, 0, len, st.size - len);
        const lines = buf.toString('utf8').split('\n'); if (st.size > len) lines.shift();
        for (let i = lines.length - 1; i >= 0 && msgs.length < previewMsgs(); i--) {
          const l = lines[i]; if (!isType(l, 'user') && !isType(l, 'assistant')) continue;
          let j; try { j = JSON.parse(l); } catch { continue; }
          if (j.isMeta || j.isSidechain || !j.message) continue;
          const text = tidy(textOf(j.message.content)).slice(0, 700);
          if (!text || text.startsWith('<') || text.startsWith('[Request interrupted')) continue;
          msgs.unshift({ role: j.type, text });
        }
      } finally { await fh.close(); }
    } catch { msgs = []; }
    finish(msgs);
  })();
  return null;
}

function previewRows(msgs, width, height, info = '') {
  const lines = [];
  for (const m of msgs) {
    const user = m.role === 'user';
    // tú: › en violeta y texto destacado; Claude: ● en naranja y texto atenuado
    wrapText(m.text, Math.max(10, width - 4)).forEach((t, i) => lines.push([i === 0 ? (user ? ' › ' : ' ● ') : '   ', user ? C.accent + C.bold : C.brand, t, user ? C.text : C.dim]));
    lines.push(null);
  }
  while (lines.length && lines[lines.length - 1] === null) lines.pop();
  const head = info ? 2 : 0; // fila de resumen + línea en blanco
  const shown = lines.slice(-Math.max(1, height - 2 - head)), rows = [];
  for (let i = 0; i < height; i++) {
    if (i === height - 1) { rows.push(fit([[' ' + T.prevHint, C.accent]], width)); continue; }
    if (info && i === 0) { rows.push(fit([[' ' + info, C.dim]], width)); continue; }
    if (info && i === 1) { rows.push(' '.repeat(width)); continue; }
    const l = shown[i - head];
    rows.push(l ? fit([[l[0], l[1]], [' ' + (l[2] || ''), l[3]]], width) : ' '.repeat(width));
  }
  return rows;
}

/** Título del panel del chat: proyecto › conversación  ⎇ rama */
// ── Estadísticas de la conversación (mensajes, tokens, herramientas, modelo), en la fila del título del chat ──
const STATS = new LRU(12); // archivo → { st, sum, at, busy, m, z }; solo se guardan las últimas conversaciones vistas
let sidIdx = { src: null, map: new Map() };
/** Archivo de una conversación por su id (la lista se recorre una vez por escaneo). */
function fileOfSid(sid) {
  if (sidIdx.src !== S.projects) sidIdx = { src: S.projects, map: new Map(S.projects.flatMap((p) => p.sessions.map((q) => [q.id, q.file]))) };
  return sidIdx.map.get(sid) || null;
}
const chatFile = (x) => x.file || (x.sid ? fileOfSid(x.sid) : null);
/**
 * Resumen de la conversación de ese archivo, o null mientras se lee la primera vez (undefined si no hay archivo). Se calcula en segundo
 * plano y, si el archivo crece (el chat abierto), se actualiza leyendo solo lo nuevo, como mucho cada 3 s.
 */
function chatStats(file) {
  if (provider.isCodex) return undefined;
  if (!file) return undefined;
  let e = STATS.get(file);
  if (!e) { e = { st: stats.newState(), sum: null, at: 0, busy: false, m: -1, z: -1 }; STATS.set(file, e); }
  const now = Date.now();
  if (!e.busy && now - e.at > (e.sum ? 3000 : 0)) {
    e.at = now;
    let s; try { s = fs.statSync(file); } catch { return e.sum; }
    if (!e.sum || s.size !== e.z || s.mtimeMs !== e.m) {
      e.busy = true; e.z = s.size; e.m = s.mtimeMs;
      stats.update(e.st, file).then(() => { e.sum = stats.summary(e.st); }, () => { e.sum = e.sum || stats.summary(e.st); }).finally(() => { e.busy = false; if (active) scheduleRender(); });
    }
  }
  return e.sum;
}

/** Verde por debajo del 70 %, ámbar desde el 70 % y rojo desde el 90 %. */
const limitColor = (p) => (p >= 90 ? C.bad : p >= 70 ? C.warn : C.ok);

/**
 * Campos de las estadísticas, de más a menos importante: se muestran los que quepan, siempre en este orden: MSGS │ TOK │ COST │ 5H │ 7D │ TOOLS │ modelo.
 * COST es el equivalente a precio de API de los tokens de la conversación (≈), o un mínimo (≥) si hay mensajes de modelos sin precio conocido.
 * 5H y 7D son lo usado de los límites del plan (ventana de 5 horas y semanal); salen solo si la línea de estado de Claude Code los guardó hace poco.
 */
function statFields(sum, lim = null) {
  if (sum === undefined) return [];
  if (sum === null) return [{ t: '…', c: C.dim, o: 0 }];
  return [
    { t: 'MSGS ' + sum.msgs, c: C.accent, o: 0 },
    sum.tok ? { t: 'TOK ' + stats.fmtNum(sum.tok), c: C.ok, o: 1 } : null,
    sum.usd != null ? { t: 'COST ' + (sum.usdPartial ? '≥' : '≈') + stats.fmtUsd(sum.usd), c: C.text, o: 2 } : null,
    lim && lim.five ? { t: '5H ' + limits.fmtPct(lim.five.pct), c: limitColor(lim.five.pct), o: 3 } : null,
    lim && lim.week ? { t: '7D ' + limits.fmtPct(lim.week.pct), c: limitColor(lim.week.pct), o: 4 } : null,
    sum.model ? { t: stats.modelShort(sum.model), c: C.brand + C.bold, o: 6 } : null,
    sum.tools ? { t: 'TOOLS ' + sum.tools, c: C.warn, o: 5 } : null,
  ].filter(Boolean);
}

/** Título del panel del chat: proyecto › conversación  ⎇ rama, y a la derecha MSGS │ TOK │ COST │ 5H │ 7D │ TOOLS │ modelo (los que quepan). */
function headerRow(sh, width, sum) {
  if (!sh) return ' '.repeat(width);
  const left = [[' ' + sh.project, C.accent + C.bold], [' › ' + sh.title, C.text], [sh.branch ? '   ⎇ ' + sh.branch : '', C.dim]];
  const leftW = left.reduce((a, [t]) => a + strW(t), 0), budget = width - Math.min(leftW, Math.floor(width * 0.5)) - 1; // el título puede acortarse, pero no desaparecer
  const chosen = []; let used = 0;
  for (const f of statFields(sum, limits.readLimits())) { const w = strW(f.t) + (chosen.length ? 3 : 0); if (used + w > budget) break; chosen.push(f); used += w; } // en orden de importancia
  if (!chosen.length) return fit(left, width);
  chosen.sort((a, b) => a.o - b.o);
  const right = [];
  chosen.forEach((f, i) => { if (i) right.push([' │ ', C.faint]); right.push([f.t, f.c]); });
  right.push([' ', '']);
  const rw = right.reduce((a, [t]) => a + strW(t), 0);
  return fit(left, width - rw) + fit(right, rw);
}

function renderEmbed() {
  spinVisible = false;
  const { W, H, SW, GW, rw, rh, th } = embedLayout();
  if (W < 70 || H < 12) { process.stdout.write('\x1b[2J\x1b[H' + T.small); invalidate(); return; }
  const left = SW ? frameTree(SW, rh) : null;
  const sh = E.sessions.get(E.shown);
  const rowsOut = [];
  // sin chat abierto: vista previa de la conversación seleccionada en la lista
  const selEnt = !sh && !S.help && !S.qs ? flatList()[S.c] : null;
  const pvMsgs = !cachePaint && selEnt?.t === 's' ? previewFor(selEnt.s) : null;
  const pvRows = pvMsgs && pvMsgs.length ? previewRows(pvMsgs, rw, th, T.prevInfo(ago(selEnt.s.mtime), pvMsgs.length)) : null;
  const hdr = sh || (selEnt && selEnt.t === 's' ? { project: selEnt.p.name, title: selEnt.s.title, branch: gitBranch(selEnt.p.cwd), file: selEnt.s.file } : null);
  const gRows = E.gallery ? galleryRows(rw, th) : null;
  const hv = !E.gallery && sh && sh.ready && E.hover && !E.hover.g.loading && E.hover.g.images.length ? E.hover : null;
  const pop = hv ? hoverPopup(hv, rw, th) : null;
  if (gRows ? E.gallery.loading || E.gallery.pending : sh && (!sh.ready || (pop && hv.g.pending))) spinVisible = true;
  const popRow = (ty) => (pop && ty >= pop.top && ty < pop.top + pop.rows.length
    ? termRow(sh.term, ty, pop.left, selRange(ty, rw)) + pop.rows[ty - pop.top] + termRow(sh.term, ty, rw - pop.left - pop.bw, selRange(ty, rw), pop.left + pop.bw)
    : null);
  const div = (E.drag === 'side' || E.focus === 'right' ? C.accent : C.faint) + '│' + R;
  const gdiv = (E.drag === 'git' ? C.accent : C.faint) + '│' + R; // la línea que se está arrastrando se resalta
  const gitR = GW ? gitRows(GW, rh) : null;
  const gd = E.gallery && (E.gallery.dec.get(E.gallery.i) || E.gallery.cache.get(E.gallery.i)?.result);
  for (let y = 0; y < rh; y++) {
    const ty = y - 2; // las 2 primeras filas del panel derecho son el título y su línea
    const right = gRows ? (y === 0 ? fit([[' ' + E.gallery.project, C.accent + C.bold], [' › ' + E.gallery.title, C.text],
        [E.gallery.images.length ? `   ▣ ${E.gallery.i + 1}/${E.gallery.images.length}` + (gd ? ` · ${gd.w}×${gd.h}` : '') : '', C.dim]], rw)
        : y === 1 ? C.faint + '─'.repeat(rw) + R : gRows[ty])
      : y === 0 ? headerRow(hdr, rw, hdr && !cachePaint ? chatStats(chatFile(hdr)) : undefined) : y === 1 ? C.faint + '─'.repeat(rw) + R
      : sh && sh.ready ? (popRow(ty) || termRow(sh.term, ty, rw, selRange(ty, rw))) : sh ? loaderRow(ty, rw, th, sh.title) : pvRows ? pvRows[ty] : idleRow(ty, rw, th);
    rowsOut.push((left ? (left[y] || ' '.repeat(SW)) + div : '') + right + (gitR ? gdiv + gitR[y] : ''));
  }
  const live = E.sessions.size;
  const k = (key, d) => [['[' + key + ']', C.accent + C.bold], [' ' + d + '  ', C.text]]; // [tecla] descripción
  const sb = sh && sh.ready ? sh.term.buffer.active : null;
  const back = sb ? sb.baseY - sb.viewportY : 0;
  // las teclas cambian con el foco: en el chat, las letras son de Claude y solo valen las F; en la lista valen las letras
  const keys = E.focus === 'right' && sh
    ? [...k('F1', T.barList), ...k('F3', E.mouse ? T.bar4 : T.bar5), ...k('F4', E.hideSide ? T.bar7 : T.bar6), ...k('F5', T.barJump), ...k('F8', T.bar8), ...k('F9', T.barTheme)]
    : [...k('/', T.k.find), ...k('n', T.k.neu), ...k('Ctrl+P', T.barJump), ...k('b', T.bar8), ...k('t', T.barTheme), ...k('?', T.kHelp), ...k('q', T.k.quit)];
  // a la derecha: los chats abiertos y cuántos proyectos y chats hay (se omiten si no caben)
  const stat = [[live ? '● ' + live + '  ' : '', C.ok], [T.barCount(S.projects.length, S.projects.reduce((a, p) => a + p.sessions.length, 0)), C.dim], [' ', '']];
  const statW = stat.reduce((a, [t]) => a + strW(t), 0), keysW = keys.reduce((a, [t]) => a + strW(t), 0) + strW(E.note ? E.note.t : '') + 8;
  const full = W - statW >= keysW; // el resumen solo sale si las teclas caben enteras
  const barL = fit([[' ', ''], [E.note ? E.note.t + '   ' : '', C.ok], [back > 0 ? T.up(back, sb && sb.baseY ? Math.round((100 * sb.viewportY) / sb.baseY) : -1) + '   ' : '', C.warn], ...keys], full ? W - statW : W);
  rowsOut.push(full ? barL + fit(stat, statW) : barL);
  const changes = diffRows(rowsOut);
  // imagen real (Sixel) sobre el hueco del cuadro: se dibuja al aparecer y se repite si algo reescribe esas filas (con un mínimo de 150 ms entre dibujos)
  let sx = '';
  if (pop && pop.sixel) {
    const top = pop.top + 3, touched = lastChanged.some((y) => y >= top && y < top + pop.sixel.ih);
    if (E.sixelKey !== pop.sixel.key || touched || E.sixelStale) {
      const now = Date.now();
      if (E.sixelKey === pop.sixel.key && now - E.sixelAt < 150) { E.sixelStale = true; if (!E.sixelRetry) E.sixelRetry = setTimeout(() => { E.sixelRetry = null; scheduleRender(); }, 160); }
      else { sx = emitSixel(pop.top + 4, (SW ? SW + 2 : 1) + pop.left + 1, pop.sixel.data); E.sixelKey = pop.sixel.key; E.sixelAt = now; E.sixelStale = false; }
    }
  } else if (E.sixelKey) { E.sixelKey = null; E.sixelStale = false; } // al quitar el cuadro, las filas que cubría ya se reescriben solas con el texto del chat
  let cur = '';
  if (sh && sh.ready && E.focus === 'right' && !sh.cursorHidden && back === 0) {
    const b = sh.term.buffer.active;
    cur = `\x1b[${Math.min(th, b.cursorY + 1) + 2};${(SW ? SW + 1 : 0) + 1 + Math.min(rw - 1, b.cursorX)}H\x1b[?25h`;
  }
  process.stdout.write((changes || sx ? '\x1b[?2026h\x1b[?25l' + changes + sx : '\x1b[?25l') + cur + (changes || sx ? '\x1b[?2026l' : ''));
  if (SW) profile.first('firstListRender');
}

function scheduleRender() {
  if (E.pend) return;
  E.pend = setTimeout(() => { E.pend = null; render(); }, 16);
}

function embedLive() { invalidateView(); S.live = new Set([...E.sessions.keys(), ...[...E.sessions.values()].map((x) => x.sid).filter(Boolean)]); }

function embedLaunch(project, session) {
  if (!fs.existsSync(project.cwd)) { flash(T.missing + ': ' + shortPath(project.cwd)); return; }
  const bin = findClaude(provider.id);
  if (!bin) { flash(T.noClaude); return; }
  const key = session ? session.id : 'new-' + Date.now();
  const ex = chatKeyOf(key);
  if (ex) { const x = E.sessions.get(ex); x.unseen = false; E.shown = ex; E.focus = 'right'; render(); return; }
  const { pty, Terminal } = E.deps; const { rw, th } = embedLayout();
  const args = provider.launchArgs(session, extraArgs);
  if (WIN && !/\.(exe|com|cmd|bat)$/i.test(bin)) return flash(T.winUnsupported(shortPath(bin)));
  const batch = WIN && /\.(cmd|bat)$/i.test(bin);
  const env = { ...process.env, HOPDECK_SKIP: '1', HOPDECK_INSIDE: '1', TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  let p;
  try {
    p = pty.spawn(batch ? (process.env.ComSpec || 'cmd.exe') : bin, batch ? `/d /s /c "${cmdLine(bin, args)}"` : args,
      { name: 'xterm-256color', cols: rw, rows: th, cwd: project.cwd, env });
  } catch (e) {
    flash(e.code === 'HOPDECK_CMD_LINE' ? T.winBadArgs : UNIX_PTY && /posix_spawnp failed/i.test(e.message)
      ? spawnHelperHint(spawnHelper()) : String(e.message).split('\n')[0]);
    return;
  }
  const term = new Terminal({ cols: rw, rows: th, allowProposedApi: true, scrollback: 2000 });
  const sess = { p, term, cursorHidden: false, ready: false, lastData: Date.now(), quietUntil: 0, working: false, busy: false, unseen: false, title: session ? session.title : T.newChat, t0: Date.now(), project: project.name, cwd: project.cwd, sid: session ? session.id : null, closing: false, branch: gitBranch(project.cwd) };
  if (provider.isCodex) sess.knownIds = new Set(project.sessions.map((s) => s.id));
  const vis = (hidden) => (params) => { if (params.some((x) => x === 25 || (Array.isArray(x) && x.includes(25)))) sess.cursorHidden = hidden; return false; };
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, vis(false));
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, vis(true));
  term.onData((d) => { try { p.write(d); } catch { /* cerrado */ } }); // respuestas a consultas del terminal
  p.onData((d) => {
    if (Date.now() >= sess.quietUntil) sess.lastData = Date.now(); // lo que Claude repinta justo tras redimensionar no es trabajo
    // "listo" = ya hay texto visible. En Windows ConPTY manda secuencias de control al arrancar, antes de que Claude dibuje nada.
    term.write(d, () => { if (!sess.ready && hasContent(term)) sess.ready = true; if (background?.focused === false) background.update(); if (E.shown === key) scheduleRender(); });
  });
  setTimeout(() => { if (!sess.ready) { sess.ready = true; if (E.shown === key) scheduleRender(); } }, 20000).unref(); // por si el chat nunca imprime
  p.onExit((ev) => {
    const code = ev && ev.exitCode;
    if ((code || !sess.ready) && !sess.closing) flash(T.exited(code || 0));
    E.sessions.delete(key); embedLive();
    if (E.shown === key) { E.shown = null; E.focus = 'left'; }
    try { term.dispose(); } catch { /* */ }
    render();
  });
  E.sessions.set(key, sess); E.shown = key; E.focus = 'right'; embedLive();
  if (!S.projects.some((q) => q.cwd === project.cwd && q.sessions.length)) { // carpeta sin historial: que la lista la muestre ya, con su chat nuevo
    reloadAsync(() => { const q = S.projects.find((x) => x.cwd === project.cwd); if (q) S.open = q.key; }, true);
  }
  ensureSpin(); render();
}

function selNorm(sl) {
  let a = sl.a, b = sl.b;
  if (b.y < a.y || (b.y === a.y && b.x < a.x)) [a, b] = [b, a];
  return [a, b];
}
// La selección del chat guarda en `y` la línea del historial del terminal (absoluta), no la fila de la pantalla: así sigue sobre
// el mismo texto aunque el chat se desplace mientras se arrastra, y puede abarcar más de lo que cabe en pantalla.
function selRange(ty, rw) {
  if (!E.sel) return null;
  const sh = E.sessions.get(E.shown); if (!sh) return null;
  const y = sh.term.buffer.active.viewportY + ty, [a, b] = selNorm(E.sel);
  if (y < a.y || y > b.y) return null;
  return [y === a.y ? a.x : 0, y === b.y ? b.x : rw - 1];
}
function selText(sh, sl) {
  const [a, b] = selNorm(sl); const buf = sh.term.buffer.active; const out = [];
  for (let y = a.y; y <= b.y; y++) {
    const l = buf.getLine(y);
    out.push(l ? l.translateToString(true, y === a.y ? a.x : 0, y === b.y ? b.x + 1 : sh.term.cols) : '');
  }
  return out.join('\n').replace(/\s+$/, '');
}
/** Copia la selección marcada y la quita. Solo por atajo de copia, clic derecho o "copyOnSelect". */
function copySelection(sh) {
  const sl = E.sel; E.sel = null; stopSelScroll();
  const t = sl && sh ? selText(sh, sl) : '';
  if (t) copyText(t).then((result) => {
    E.note = { t: result === 'ok' ? T.copied(t.length) : result === 'missing' && process.platform === 'linux' && !isWSL()
      ? T.copyNoTool(!!process.env.WAYLAND_DISPLAY) : T.copyFailed,
      until: Date.now() + 3000 };
    if (active) render();
  });
}

// Al arrastrar contra el borde de arriba o de abajo, el chat se desplaza solo (aunque el ratón se quede quieto) y la selección sigue.
let selTimer = null;
function stopSelScroll() { if (selTimer) { clearInterval(selTimer); selTimer = null; } if (E.sel) E.sel.dir = 0; }
function selScrollTick() {
  const sel = E.sel, sh = E.sessions.get(E.shown);
  if (!sel || !sel.down || !sel.dir || !sh || sh.term.buffer.active.type === 'alternate') return stopSelScroll();
  sh.term.scrollLines(-sel.dir * 2); // dir > 0: hacia arriba
  const row = sel.dir > 0 ? 0 : embedLayout().th - 1;
  sel.b = { x: sel.b.x, y: sh.term.buffer.active.viewportY + row };
  render();
}
/** `row`: fila del ratón respecto a la zona del chat (negativa = encima, ≥ th = debajo). Pone en marcha o para el desplazamiento. */
function selEdge(sh, row) {
  const th = embedLayout().th, dir = row < 0 ? 1 : row >= th ? -1 : 0;
  E.sel.dir = dir;
  if (dir && sh.term.buffer.active.type !== 'alternate') { if (!selTimer) { selTimer = setInterval(selScrollTick, 60); selScrollTick(); } }
  else if (selTimer) { clearInterval(selTimer); selTimer = null; }
}
function scrollSession(sh, lines) { // lines > 0 = hacia arriba
  if (!sh || sh.term.buffer.active.type === 'alternate') return;
  sh.term.scrollLines(-lines);
}

/** Rueda sobre el chat: si Claude captura el ratón o usa pantalla alternativa, se la reenviamos; si no, scroll del historial. */
function wheelChat(sh, up, x, y) {
  if (!sh || !sh.ready) return;
  const t = sh.term, alt = t.buffer.active.type === 'alternate';
  if (t.modes.mouseTrackingMode !== 'none') {
    const { SW, rw, th } = embedLayout(), x0 = SW ? SW + 2 : 1;
    const cx = clamp(x - x0 + 1, 1, rw), cy = clamp(y - 3 + 1, 1, th);
    try { sh.p.write(`\x1b[<${up ? 64 : 65};${cx};${cy}M`.repeat(3)); } catch { /* cerrado */ }
  } else if (alt) {
    const k = (up ? '\x1b[A' : '\x1b[B').replace('[', t.modes.applicationCursorKeysMode ? 'O' : '[');
    try { sh.p.write(k.repeat(3)); } catch { /* cerrado */ }
  } else scrollSession(sh, up ? 3 : -3);
}

/** Modos de ratón que se piden al terminal: clics, formato SGR y (solo en el modo embebido, que lo usa para el hover) el movimiento. */
const mouseModes = (on) => (EMBED ? ['1000', '1003', '1006'] : ['1000', '1006']).map((m) => `\x1b[?${m}${on ? 'h' : 'l'}`).join('');

function setMouse(on) {
  E.mouse = on;
  process.stdout.write(mouseModes(on));
  render();
}

/**
 * Ratón en el modo tmux (la lista es su propio panel): rueda para moverse y clic para abrir. tmux solo reenvía los
 * eventos a un panel cuyo programa los ha pedido; sin esto, los clics solo cambiaban el foco del panel.
 */
function sidebarMouse(b, x, y, type, rows = process.stdout.rows || 30) {
  if (b & 64) { // rueda
    const d = (b & 1) === 0 ? -3 : 3;
    if (S.fb) S.fb.i = clamp(S.fb.i + d, 0, Math.max(0, fbRows().length - 1));
    else if (S.qs) S.qs.i = clamp(S.qs.i + d, 0, Math.max(0, qsItems().length - 1));
    else S.c = clamp(S.c + d, 0, Math.max(0, flatList().length - 1));
    return render();
  }
  if (type !== 'M' || (b & 3) !== 0 || (b & 32)) return; // solo clic izquierdo (no soltar, ni arrastrar, ni otros botones)
  if (y === 1 && !S.help && !S.fb && !S.qs && S.prompt === null) { S.searching = true; S.qpos = [...S.query].length; return render(); } // clic en la fila de arriba: buscar
  if (S.help || S.prompt !== null || y < 3 || y > rows - 3) return; // las filas de la lista van de la 3 a rows-3
  if (S.qs) { const i = S.qs.off + (y - 3); if (qsItems()[i]) { S.qs.i = i; return onKeyTree('\r'); } return; }
  if (S.fb) { const i = S.fb.off + (y - 3); if (fbRows()[i]) { S.fb.i = i; fbActivate(); } return; }
  const i = S.coff + (y - 3);
  if (flatList()[i]) { S.c = i; return onKeyTree('\r'); }
}

function onMouse(b, x, y, type, movedBetweenFrames = false) {
  if (E.gallery) return;
  const { SW, GW, rw, rh, th } = embedLayout();
  const sh = E.sessions.get(E.shown);
  // líneas divisorias arrastrables (columna de cada '│'): lista|chat y chat|git
  const sx = SW ? SW + 1 : 0, gx = GW ? sx + rw + 1 : 0;
  if (E.drag) {
    if (type === 'm') { E.drag = null; saveCfg(); return render(); }
    if ((b & 32) && (b & 3) === 0) return dragPanel(E.drag, x);
  } else if (type === 'M' && !(b & 96) && (b & 3) === 0 && y <= rh && ((SW && x === sx) || (GW && x === gx))) {
    E.drag = x === sx ? 'side' : 'git'; E.sel = null; E.hover = null;
    return render();
  }
  if (GW && x > (SW ? SW + 1 : 0) + rw) { if (E.hover) { E.hover = null; scheduleRender(); } return; } // el panel de git es de solo lectura
  if (b & 64) { // rueda
    E.hover = null;
    const up = (b & 1) === 0;
    if (x <= SW && S.fb) S.fb.i = clamp(S.fb.i + (up ? -3 : 3), 0, fbRows().length - 1);
    else if (x <= SW) { const n = flatList().length; S.c = clamp(S.c + (up ? -3 : 3), 0, Math.max(0, n - 1)); }
    else wheelChat(sh, up, x, y);
    return render();
  }
  if ((b & 32) && (b & 3) === 3) { // movimiento sin botón (hover): previsualiza la conversación bajo el cursor
    if (S.help || S.qs || (E.sel && E.sel.down)) return;
    if (S.fb) { const i = S.fb.off + (y - 3); if (x <= SW && y >= 3 && y <= rh - 2 && fbRows()[i] && i !== S.fb.i) { S.fb.i = i; scheduleRender(); } return; }
    if (sh) { if (x > SW) hoverChat(sh, x, y); else if (E.hover) { E.hover = null; scheduleRender(); } return; }
    if (x > SW || y < 3 || y > rh - 2) return;
    const i = S.coff + (y - 3), L = flatList();
    if (L[i] && i !== S.c) { S.c = i; scheduleRender(); }
    return;
  }
  const x0 = SW ? SW + 2 : 1, inPane = (SW ? x > SW + 1 : true) && y >= 3 && y < th + 3 && sh && sh.ready;
  // celda del chat bajo el ratón; `y` es la línea del historial (ver selRange), así que sirve aunque el chat esté desplazado
  const cell = () => { const L = embedLayout(); return { x: clamp(x - x0, 0, L.rw - 1), y: sh.term.buffer.active.viewportY + clamp(y - 3, 0, L.th - 1) }; };
  if ((b & 32) && (b & 3) === 0) { // arrastre
    if (E.sel && E.sel.down && sh) { E.sel.b = cell(); if (movedBetweenFrames || E.sel.a.x !== E.sel.b.x || E.sel.a.y !== E.sel.b.y) E.sel.moved = true; selEdge(sh, y - 3); render(); }
    return;
  }
  if (type === 'm') { // soltar
    stopSelScroll();
    const sl = E.sel;
    if (!sl || !sl.down) return render();
    if (!sl.moved && sl.a.x === sl.b.x && sl.a.y === sl.b.y) { // clic: imágenes y enlaces web; arrastrar sigue seleccionando texto
      E.sel = null;
      if (sh && sh.ready) {
        const row = sl.a.y - sh.term.buffer.active.viewportY, hit = imageMarkerAt(sh.term, row, sl.a.x);
        if (hit) openMarkerImage(sh, hit.n, row);
        else { const url = urlAt(sh.term, row, sl.a.x); if (url) openerMessage(openUrl, url, T.linkOpened, T.linkFailed).then(openerNote); }
      }
      return render();
    }
    sl.down = false; // la selección se queda marcada: no se copia sola (se copia con Ctrl+C o clic derecho), salvo con "copyOnSelect": true
    if (CFG.copyOnSelect) copySelection(sh); else E.note = { t: T.selHint, until: Date.now() + 8000 };
    return render();
  }
  if (type === 'M' && (b & 3) === 2 && E.sel && !E.sel.down && sh) { copySelection(sh); return render(); } // clic derecho: copiar lo marcado
  if (type !== 'M' || (b & 3) !== 0) return; // solo clic izquierdo
  if (x <= SW && y === 1 && !S.fb && !S.qs && S.prompt === null && !S.help) { E.focus = 'left'; E.sel = null; S.searching = true; S.qpos = [...S.query].length; return render(); } // clic en la fila de arriba de la lista: buscar
  if (inPane) { E.focus = 'right'; const c = cell(); stopSelScroll(); E.sel = { a: c, b: c, down: true, dir: 0 }; return render(); }
  stopSelScroll(); E.sel = null;
  if (S.fb && x <= SW) {
    E.focus = 'left'; const i = S.fb.off + (y - 3);
    if (S.prompt === null && y >= 3 && y <= rh - 2 && fbRows()[i]) { S.fb.i = i; return fbActivate(); }
    return render();
  }
  if (x <= SW) {
    E.focus = 'left';
    const i = S.coff + (y - 3), L = flatList();
    if (y >= 3 && y <= rh - 2 && L[i]) { S.c = i; return onKeyTree('\r'); }
  } else if (x > SW + 1 && sh && sh.ready) E.focus = 'right';
  render();
}

function hasContent(term) {
  const b = term.buffer.active;
  for (let y = 0; y < term.rows; y++) {
    const l = b.getLine(b.viewportY + y);
    if (l && l.translateToString(true).trim()) return true;
  }
  return false;
}

function embedInput(s, write) {
  if (E.sel && !E.sel.down) { // copiar/Esc actúan sobre la selección sin llegar al chat
    if (isCopyKey(s)) { copySelection(E.sessions.get(E.shown)); return render(); }
    if (s === '\x1b') { E.sel = null; E.note = null; return render(); }
  }
  stopSelScroll(); E.sel = null; E.hover = null;
  const sh = E.sessions.get(E.shown);
  const b = sh.term.buffer.active, scrolled = b.baseY > b.viewportY;
  const paging = /^\x1b\[([56])(?:;2)?~$/.exec(s);
  if (paging) { scrollSession(sh, Math.max(1, Math.floor(embedLayout().th / 2)) * (paging[1] === '5' ? 1 : -1)); return render(); }
  if (scrolled && (s === '\x1b[F' || s === '\x1b[4~' || s === '\x1bOF')) { sh.term.scrollToBottom(); return render(); }
  if (scrolled) { sh.term.scrollToBottom(); render(); }
  let d = s;
  // Ctrl+V → Alt+V: en Windows Claude Code pega imágenes con Alt+V; así funciona el atajo de siempre.
  if (WIN && d === '\x16') d = '\x1bv';
  if (s.startsWith(PASTE) && s.endsWith(END)) {
    if (!sh.term.modes.bracketedPasteMode) d = s.slice(PASTE.length, -END.length);
  } else if (sh.term.modes.applicationCursorKeysMode) d = d.replace(/^\x1b\[([ABCDHF])$/, '\x1bO$1');
  if (d.includes('\r')) { sh.busy = true; if (!sh.sid) { clearTimeout(sh.linkT); sh.linkT = setTimeout(() => reloadAsync(null, true), 4000); } } // se envió un mensaje: avisar cuando termine
  write(sh, d);
}

/** Aviso de escritorio cuando un chat termina mientras miras otra cosa. */
function notifyDesktop(msg) {
  if (CFG.notify === false) return;
  msg = clean(msg).slice(0, 200); // viene del historial: sin caracteres de control
  try {
    process.stdout.write(`\x1b]9;${msg}\x07`);
    const spawnQuiet = (cmd, args, env) => { const c = cp.spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, env: { ...process.env, ...env } }); c.on('error', () => {}); c.unref(); };
    if (process.platform === 'darwin') spawnQuiet('osascript', ['-e', 'display notification (system attribute "HOPDECK_MSG") with title "Hopdeck"'], { HOPDECK_MSG: msg });
    else if (WIN) spawnQuiet('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.Visible=$true; $n.ShowBalloonTip(6000,"Hopdeck",$env:HOPDECK_MSG,"Info"); Start-Sleep 7; $n.Dispose()'], { HOPDECK_MSG: msg });
    else spawnQuiet('notify-send', ['--', 'Hopdeck', msg], {}); // "--": un mensaje que empiece por "-" no es una opción
  } catch { /* sin notificaciones */ }
}

/** Cierra una conversación abierta (si está trabajando pide confirmar con una segunda pulsación). */
function closeChat(key) {
  if (SIDEBAR) {
    try {
      const x = tmuxPanes().find((q) => q.key === key); if (!x) return flash(T.notOpen);
      const mine = process.env.TMUX_PANE;
      const slot = tmux('list-panes', '-t', mine, '-F', '#{pane_id}').split('\n').find((id) => id && id !== mine);
      if (x.id === slot) { // el panel visible se deja como "elige una conversación"
        tmux('respawn-pane', '-k', '-t', slot, ['env', 'HOPDECK_INSIDE=1', process.execPath, __filename, '--idle'].map(sq).join(' '));
        tmux('set-option', '-p', '-t', slot, '-u', '@hopdeck_key'); tmux('set-option', '-p', '-t', slot, '-u', '@hopdeck_title');
      } else tmux('kill-pane', '-t', x.id);
      tmux('select-pane', '-t', mine);
    } catch (e) { flash(String(e.message).split('\n').filter(Boolean).pop()); }
    refreshLive(); return;
  }
  const x = E.sessions.get(key);
  if (!x) return flash(T.notOpen);
  if (x.working && !(S.confirmClose && S.confirmClose.key === key && S.confirmClose.until > Date.now())) {
    S.confirmClose = { key, until: Date.now() + 4000 }; return flash(T.confirmClose);
  }
  S.confirmClose = null; x.closing = true;
  if (WIN) killTree(x.p.pid);
  try { x.p.kill(); } catch { /* ya terminó */ }
  flash(T.closed(x.title));
}

/**
 * ¿Claude Code está trabajando de verdad? Mientras genera, su pantalla muestra «esc to interrupt» (o «ctrl+c to interrupt»).
 * Antes bastaba con que el chat escribiera algo en el último segundo, y eso también pasa sin trabajo: al redimensionar los
 * paneles, al cambiar de ventana, o al actualizar su barra de estado. Se mira solo la pantalla viva (no lo que se ve al subir).
 */
const BUSY_HINT = /(esc|ctrl\+c) to interrupt/i;
function showsBusy(term) {
  const b = term.buffer.active;
  for (let y = Math.max(0, term.rows - 14); y < term.rows; y++) {
    const l = b.getLine(b.baseY + y);
    if (l && BUSY_HINT.test(l.translateToString(true))) return true;
  }
  return false;
}

const chatWorking = (x, now) => x.ready && now - x.lastData < 1200 && (process.env.HOPDECK_BUSY === 'output' || showsBusy(x.term));

function pollChats() {
  const now = Date.now(); let changed = false;
  for (const [key, x] of E.sessions) {
    // HOPDECK_BUSY=output devuelve el criterio antiguo (cualquier salida reciente) por si una versión de Claude cambia ese texto
    const working = chatWorking(x, now);
    if (x.working && !working && x.busy) {
      x.busy = false;
      if (E.shown !== key || E.focus !== 'right') { x.unseen = true; E.note = { t: '✔ ' + x.project + ' › ' + x.title, until: now + 6000 }; process.stdout.write('\x07'); notifyDesktop(x.project + ' › ' + x.title); }
    }
    if (x.working !== working) { x.working = working; changed = true; }
    if (x.unseen && E.shown === key && E.focus === 'right') { x.unseen = false; changed = true; }
  }
  if (E.note && E.note.until < now) { E.note = null; changed = true; }
  if (changed) { if (needsSpin()) ensureSpin(); render(); }
}

function embedResize() {
  invalidate(); stopSelScroll(); E.sel = null; // al cambiar el ancho las líneas se reajustan: la selección ya no marcaría lo mismo
  const { rw, th } = embedLayout();
  for (const sess of E.sessions.values()) { sess.quietUntil = Date.now() + 1500; try { sess.p.resize(rw, th); sess.term.resize(rw, th); } catch { /* */ } } // todos los chats se repintan al cambiar el tamaño
  render();
}

function killTree(...pids) {
  const ids = pids.filter((pid) => Number.isInteger(pid) && pid > 0);
  if (!ids.length) return;
  try { cp.spawnSync('taskkill.exe', [...ids.flatMap((pid) => ['/PID', String(pid)]), '/T', '/F'],
    { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch { /* */ }
}
function embedKillAll() {
  // quit() puede salir antes de que node-pty termine de enumerar los procesos de ConPTY.
  if (WIN) killTree(...[...E.sessions.values()].map((sess) => sess.p.pid));
  for (const { p } of E.sessions.values()) {
    if (!WIN && Number.isInteger(p.pid) && p.pid > 0) {
      // node-pty's kill() signals only the session leader on POSIX.
      try { process.kill(-p.pid, 'SIGHUP'); continue; } catch { /* sin grupo */ }
    }
    try { p.kill(); } catch { /* */ }
  }
}

// Redibujado diferencial: solo se reescriben las filas que cambiaron desde el último cuadro.
let lastRows = [], forceFull = true;
const invalidate = () => { forceFull = true; };
let lastChanged = []; // índices de las filas que reescribió el último diffRows (si pisan una imagen Sixel hay que volver a dibujarla)
function diffRows(rows) {
  let out = ''; lastChanged = [];
  for (let i = 0; i < rows.length; i++) {
    if (forceFull || lastRows[i] !== rows[i]) { out += `\x1b[${i + 1};1H` + rows[i]; lastChanged.push(i); }
  }
  lastRows = rows.slice(); forceFull = false;
  return out;
}

function render() {
  if (!active) return;
  if (EMBED) { if (!profile.enabled) return renderEmbed(); const started = profile.now(); renderEmbed(); profile.frame(started); return; }
  const cols = process.stdout.columns || 100, rows = process.stdout.rows || 30;
  const lines = SIDEBAR ? frameTree(cols, rows) : frame(cols, rows);
  const full = [];
  for (let i = 0; i < rows; i++) full.push(lines[i] || ' '.repeat(cols));
  const out = diffRows(full);
  if (out) process.stdout.write(out);
  if (SIDEBAR ? cols >= 24 && rows >= 8 : cols >= 60 && rows >= 12) profile.first('firstListRender');
}

// ───────────────────────── terminal ─────────────────────────
let active = false, idleCursor = false, hubInput;
const terminalReset = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?25h\x1b[?1049l' + R;
function safely(fn) { try { fn(); } catch { /* */ } }
// sync: al salir por una señal o un fallo se escribe directamente al descriptor (el proceso termina enseguida);
// en leave() se usa el stream para no adelantarse a un cuadro aún en cola (en Windows el TTY puede ser asíncrono).
function restoreTerminal(sync = false) {
  const reset = active ? terminalReset : idleCursor ? '\x1b[?25h' : '';
  active = idleCursor = false;
  safely(() => hubInput?.reset());
  safely(() => embeddedMouse.close());
  if (reset) safely(() => (sync ? fs.writeSync(process.stdout.fd, reset) : process.stdout.write(reset)));
  if (process.stdin.isRaw) safely(() => process.stdin.setRawMode(false));
  safely(() => process.stdin.pause());
}
function enter() {
  if (active) return; active = true; invalidate();
  profile.first('enter');
  process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J' + ((EMBED || SIDEBAR) && E.mouse ? mouseModes(true) : '') + (EMBED && process.env.HOPDECK_SIXEL !== '0' ? '\x1b[c\x1b[16t' : '') + (EMBED || SIDEBAR ? '\x1b[?1004h' : '')); // consulta: ¿admite imágenes (Sixel)? ¿qué tamaño tiene una celda?
  process.stdin.setRawMode(true); process.stdin.resume();
}
function leave() { if (active) restoreTerminal(); }
function createShutdown({ restore, cleanup, report, exit }) {
  let started = false;
  return (code = 0, ...crash) => {
    if (started) return;
    started = true;
    safely(restore);
    for (const step of cleanup) safely(step);
    if (crash.length) safely(() => report(crash[0]));
    safely(() => exit(code));
  };
}
let shuttingDown = false;
const quit = createShutdown({
  restore: () => { shuttingDown = true; restoreTerminal(true); },
  cleanup: [
    cleanExports,
    () => imageWorker.close(),
    () => background?.close(),
    () => { if (EMBED || SIDEBAR) rememberState(); },
    () => { if (EMBED) embedKillAll(); },
    closeCodexHistory,
    closeClaudeHistory,
    cacheSave,
  ],
  report: (error) => fs.writeSync(process.stderr.fd, String(error?.stack || error) + '\n'),
  exit: (code) => {
    if (SIDEBAR) safely(() => tmux('kill-session', '-t', '=' + sessionName()));
    process.exit(code);
  },
});
function watchShutdown() {
  process.on('SIGTERM', () => quit(143));
  process.on('SIGHUP', () => quit(129));
  process.on('uncaughtException', (error) => quit(1, error));
  process.on('unhandledRejection', (error) => quit(1, error));
}

function load(keepKey) {
  replaceProjects(scan());
  if (keepKey) { const i = S.projects.findIndex((p) => p.key === keepKey); if (i >= 0) S.pi = i; }
}

const extraArgs = [];

/** Busca el ejecutable real de claude en el PATH (no depende de funciones del shell). */
/** Busca un programa en el PATH (por defecto `claude`). Recuerda el resultado mientras el archivo siga existiendo. */
function findClaude(name = 'claude') {
  return providerSetup.findProvider(name);
}

const ensureSelectedProvider = () => providerSetup.ensureProvider({ id: provider.id, config: CFG, save: saveCfg, ask: readKey, T,
  install: () => providerSetup.installProvider(provider.id), run: providerSetup.runCommand });
let settingUpProvider = false;

/** El id de una sesión sale del nombre de su archivo; solo se pasa a `claude --resume` si es un identificador normal. */
const safeId = (id) => /^[A-Za-z0-9._-]{1,128}$/.test(String(id || ''));

async function launch(project, session) {
  if (session && !safeId(session.id)) { flash(T.badId); return; }
  if (!findClaude(provider.id)) {
    if (settingUpProvider) return;
    settingUpProvider = true;
    const wasActive = active; leave(); closeCodexHistory();
    let ready = false;
    try { ready = await ensureSelectedProvider(); }
    catch (error) { process.stdout.write(clean(error.message) + '\n'); }
    finally { settingUpProvider = false; if (wasActive) { enter(); render(); } }
    if (!ready) return flash(T.setupUnavailable(provider.label, provider.id));
  }
  if (SIDEBAR) return launchSlot(project, session);
  if (EMBED) return embedLaunch(project, session);
  if (!fs.existsSync(project.cwd)) { flash(T.missing + ': ' + shortPath(project.cwd)); return; }
  const bin = findClaude(provider.id);
  if (!bin) { flash(T.noClaude); return; }
  if (WIN && !/\.(exe|com|cmd|bat)$/i.test(bin)) return flash(T.winUnsupported(shortPath(bin)));
  leave();
  process.stdout.write('\x1b[2J\x1b[H');
  const args = provider.launchArgs(session, extraArgs);
  const opts = { cwd: project.cwd, stdio: 'inherit', env: { ...process.env, HOPDECK_SKIP: '1' } };
  const onInt = () => { /* Ctrl-C es del proceso hijo */ };
  process.on('SIGINT', onInt);
  let res;
  try {
    res = WIN && /\.(cmd|bat)$/i.test(bin)
      ? cp.spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine(bin, args)}"`], { windowsVerbatimArguments: true, ...opts })
      : cp.spawnSync(bin, args, opts);
  } catch (error) { res = { error }; }
  process.removeListener('SIGINT', onInt);
  if (res.error) {
    process.stdout.write(`\n${C.warn}${res.error.code === 'HOPDECK_CMD_LINE' ? T.winBadArgs : res.error.message}${R}\n${C.dim}${T.pressKey}${R}\n`);
    process.stdin.setRawMode(true); process.stdin.resume();
    process.stdin.once('data', () => { process.stdin.setRawMode(false); process.stdin.pause(); back(project.key); });
    return;
  }
  back(project.key);
}
function back(key) {
  S.focus = 0; S.si = 0; S.soff = 0; S.query = ''; S.searching = false;
  enter(); render();
  reloadAsync(() => { const i = S.projects.findIndex((p) => p.key === key); if (i >= 0) S.pi = i; });
}

let flashT;
/** Cambia entre el tema claro y el oscuro sin reiniciar, y lo recuerda para la próxima vez. */
function toggleTheme() {
  const next = isLight() ? 'dark' : 'light';
  setTheme(next); CFG.theme = next; saveCfg();
  invalidate(); // todas las filas se repintan con los colores nuevos
  flash(T.themeNow(next));
}
function flash(msg) { S.flash = msg; render(); clearTimeout(flashT); flashT = setTimeout(() => { S.flash = ''; render(); }, 2500); }


function move(d) {
  const V = view(); S.flash = '';
  if (S.focus === 0) { S.pi = clamp(S.pi + d, 0, Math.max(0, V.length - 1)); S.si = 0; S.soff = 0; }
  else { const n = V[S.pi] ? V[S.pi].ss.length + 1 : 1; S.si = clamp(S.si + d, 0, n - 1); }
}

function onKey(raw) {
  const k = KEYMAP[raw] || raw;
  const V = view(); const cur = V[S.pi];
  if (k === 'ctrlc') return quit();
  if (S.searching) {
    if (k === 'esc') { S.query = ''; S.searching = false; S.pi = 0; S.si = 0; queryChanged(); }
    else if (k === 'enter') S.searching = false;
    else if (k === '\t') { S.deep = !S.deep; queryChanged(); }
    else if (k === 'bs') { S.query = S.query.slice(0, -1); S.pi = 0; S.si = 0; queryChanged(); }
    else if (k === 'up' || k === 'down') move(k === 'up' ? -1 : 1);
    else if (!KEYMAP[raw] && printable(k)) { S.query += k; S.pi = 0; S.si = 0; S.focus = 0; queryChanged(); }
    return render();
  }
  switch (k) {
    case 'q': return quit();
    case 'up': case 'k': move(-1); break;
    case 'down': case 'j': move(1); break;
    case 'pgup': move(-8); break;
    case 'pgdn': move(8); break;
    case 'home': case 'g': if (S.focus === 0) { S.pi = 0; S.si = 0; } else S.si = 0; break;
    case 'end': case 'G': if (S.focus === 0) { S.pi = Math.max(0, V.length - 1); S.si = 0; } else S.si = cur ? cur.ss.length : 0; break;
    case 'left': case 'h': S.focus = 0; break;
    case 'right': case 'l': if (cur) { S.focus = 1; S.si = Math.min(1, cur.ss.length); } break;
    case 'enter':
      if (!cur) break;
      if (S.focus === 0) { S.focus = 1; S.si = Math.min(1, cur.ss.length); break; }
      return launch(cur.p, S.si === 0 ? null : cur.ss[S.si - 1]);
    case 'n': if (cur) return launch(cur.p, null); break;
    case '/': S.searching = true; S.focus = 0; break;
    case 'r': reloadKeep(); break;
    case 'H': S.showHidden = !S.showHidden; invalidateView(); break;
    case 'p': case 'x':
      if (cur) {
        const pr = cur.p; toggleProject(pr, k === 'p' ? 'pinned' : 'hidden');
        const i = view().findIndex((x) => x.p === pr); S.pi = i >= 0 ? i : Math.max(0, S.pi - 1); S.si = 0;
      }
      break;
    case 'esc':
      if (S.focus === 1) S.focus = 0; else if (S.query) { S.query = ''; S.pi = 0; } else return quit();
      break;
    default: break;
  }
  render();
}

function splash(done, total) {
  const c = process.stdout.columns || 80, r = process.stdout.rows || 24;
  const lines = [[C.brand + C.bold, '» Hopdeck'], ['', ''],
    [C.dim, `${spin()}  ${T.loading}${total ? `  ${done}/${total}` : '…'}`]];
  let out = '\x1b[2J';
  const art = mascotArt(c, r - lines.length - 2), gap = art.length ? 1 : 0; // la mascota va encima, si cabe
  const top = art.length ? Math.max(1, Math.floor((r - art.length - gap - lines.length) / 2) + 1) : Math.max(1, Math.floor(r / 2) - 1);
  art.forEach((_, j) => { out += `\x1b[${top + j};1H${mascotRow(art, j, c)}`; });
  lines.forEach(([st, t], i) => { out += `\x1b[${top + art.length + gap + i};${Math.max(1, Math.floor((c - strW(t)) / 2) + 1)}H${st}${t}${R}`; });
  process.stdout.write(out);
  profile.first('firstRender');
}

const FKEY = {
  '\x1bOP': 1, '\x1b[11~': 1, '\x1b[1;1P': 1, '\x1bOQ': 2, '\x1b[12~': 2, '\x1b[1;1Q': 2,
  '\x1bOR': 3, '\x1b[13~': 3, '\x1b[1;1R': 3, '\x1bOS': 4, '\x1b[14~': 4, '\x1b[1;1S': 4,
  '\x1b[15~': 5, '\x1b[17~': 6, '\x1b[18~': 7, '\x1b[19~': 8, '\x1b[20~': 9,
};
function consumeTermReply(s) {
  return /^\x1b\[(?:\?[0-9;]*c|6;\d+;\d+t)$/.test(s) && !parseTermReplies(s, E);
}
const embeddedMouse = coalesceMouse((...event) => { if (active) onMouse(...event); });
function dispatchInput(tokens) {
  let chat = null, outgoing = [];
  const flush = () => {
    if (outgoing.length) { try { chat.p.write(outgoing.join('')); } catch { /* cerrado */ } outgoing = []; }
  };
  const write = (sh, s) => { if (sh !== chat) { flush(); chat = sh; } outgoing.push(s); };
  const listKey = SIDEBAR || EMBED ? onKeyTree : onKey;
  for (const token of tokens) {
    if (!active) break;
    const s = /^\x1b\[\[[A-E]$/.test(token) ? normalizeKeys(token) : token;
    const f = FKEY[s], right = EMBED && E.focus === 'right' && E.sessions.has(E.shown);
    if (EMBED && consumeTermReply(s)) continue;
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(s);
    if (mouse) { flush(); if (EMBED || SIDEBAR) (EMBED ? embeddedMouse : sidebarMouse)(+mouse[1], +mouse[2], +mouse[3], mouse[4]); continue; }
    if (s === '\x1b[I' || s === '\x1b[O') {
      flush();
      const focused = s === '\x1b[I', caughtUp = background?.focus(focused);
      if (SIDEBAR && focused && !caughtUp) listKey(s);
      continue;
    }
    if ((EMBED || SIDEBAR) && f === 3) { flush(); CFG.mouse = !E.mouse; saveCfg(); setMouse(!E.mouse); continue; }
    if (EMBED && E.gallery) { galleryKey(f === 7 ? '\x1b[18~' : s); continue; }
    if (EMBED && f) {
      flush();
      if (f === 1) {
        if (right) { stopSelScroll(); E.sel = null; E.hover = null; E.focus = 'left'; if (E.hideSide) { E.hideSide = false; embedResize(); } else render(); }
      } else if (f === 2) listKey('\x1bOQ');
      else if (f === 4) { E.hideSide = !E.hideSide && E.sessions.has(E.shown); E.focus = E.hideSide ? 'right' : 'left'; embedResize(); }
      else if (f === 5) { E.focus = 'left'; E.hideSide = false; S.qs = { q: '', pc: 0, i: 0, off: 0 }; embedResize(); }
      else if (f === 6) listKey('\x1b[17~');
      else if (f === 7) openGalleryShown();
      else if (f === 8) toggleGit();
      else if (f === 9) toggleTheme();
      continue;
    }
    if (right) { embedInput(s, write); continue; }
    flush();
    if (s.startsWith(PASTE)) {
      if (s.endsWith(END) && (S.prompt !== null || S.searching || S.qs || S.fb?.filt)) {
        for (const ch of s.slice(PASTE.length, -END.length)) if (printable(ch)) listKey(ch);
      }
    } else if (!/^\x1b[^\x00-\x1f\x7f]$/u.test(s)) listKey(s); // Alt+tecla no es Esc
  }
  flush();
}

async function run() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) { printList(); return; }
  if (!SIDEBAR && process.env.HOPDECK_INSIDE) { console.log(T.inside); return; }
  watchShutdown();
  if (!SIDEBAR) {
    if (process.env.HOPDECK_WELCOME_DONE) { CFG.welcomeSeen = true; saveCfg(); }
    await showWelcome({ config: CFG, save: saveCfg, lang: LANG,
      wait: () => readKey(k => /^[\r\n]+$/.test(k) || k === '\x1b' ? true : undefined) });
    if (!provider.explicit && !provider.preferred && providerSetup.canPrompt()) {
      const selected = await providerSetup.chooseProvider({ ask: readKey, T });
      if (!selected) return;
      CFG.defaultProvider = selected; saveCfg();
      if (selected !== provider.id) {
        process.exitCode = await providerSetup.runCommand(process.execPath, [__filename, '--provider', selected, ...provider.args],
          { env: { ...process.env, HOPDECK_PROVIDER: selected, HOPDECK_WELCOME_DONE: '1' }, timeout: 0 });
        return;
      }
    }
    if (!await ensureSelectedProvider()) { if (!providerSetup.canPrompt()) process.exitCode = 1; return; }
  }
  if (!SIDEBAR) await offerShortcut(); // primera vez: ¿quieres que `claude` abra Hopdeck?
  const nestedTmux = !SIDEBAR && !WIN && !!process.env.HOPDECK_TMUX && !!process.env.TMUX;
  if (!SIDEBAR) {
    const env = process.env;
    let tmuxVersion = env.HOPDECK_TMUX && !nestedTmux ? installedTmux() : null;
    if (env.HOPDECK_TMUX && canUseTmux(env, tmuxVersion)) return bootstrap();
    if (!env.HOPDECK_NOEMBED) E.deps = loadDeps();
    if (!E.deps && !env.HOPDECK_TMUX) tmuxVersion = installedTmux(); // sin node-pty, tmux es la alternativa
    const mode = tmuxMode({ env, tmuxVersion, deps: E.deps });
    if (mode === 'tmux') return bootstrap();
    EMBED = mode === 'embedded';
  }
  const pollHistory = (catchUp = false) => {
    if (reloading || (!catchUp && (S.loading || S.searching || S.query || S.prompt !== null || S.help))) return;
    void reloadAsync(null, true, { incremental: true });
  };
  background = createBackground({ reload: pollHistory, reloadMs: profile.reloadMs, poll: EMBED ? pollChats : null,
    working: () => {
      const now = Date.now();
      for (const x of E.sessions.values()) if (x.working || chatWorking(x, now)) return true;
      return false;
    },
    git: EMBED ? () => { if (active && E.git && embedLayout().GW) { const cwd = gitCwd(); if (cwd) gitInfo(cwd, true); } } : null });
  let inputReady = false;
  hubInput = createInput({ onFlush: (tokens) => { if (active && inputReady) dispatchInput(tokens); } });
  process.stdin.on('data', (buf) => {
    if (!active) return;
    const tokens = hubInput.feed(buf);
    if (inputReady) dispatchInput(tokens);
    else for (const token of tokens) {
      if (token === '\x1b[I' || token === '\x1b[O') background.focus(token === '\x1b[I');
      else if (EMBED) consumeTermReply(token);
    }
  });
  enter();
  const cached = provider.isCodex ? null : hist.projectsFromCache();
  const warm = cached !== null;
  if (warm) { replaceProjects(finishScan(cached)); scanLoading = true; ensureSpin(); }
  else {
    splash(0, 0);
    const prog = [0, 0];
    const tick = setInterval(() => { frameN++; splash(prog[0], prog[1]); }, 90);
    try { replaceProjects(await scanAsync((d, t) => { prog[0] = d; prog[1] = t; })); }
    finally { clearInterval(tick); invalidate(); }
  }
  if (SIDEBAR || EMBED) {
    S.open = S.projects[0] && S.projects[0].key;
    restoreState();
    if (SIDEBAR) setInterval(refreshLive, 2000).unref();
  }
  process.stdout.on('resize', EMBED ? embedResize : () => { invalidate(); render(); });
  background.start();
  inputReady = true;
  cachePaint = warm;
  if (nestedTmux) flash(EMBED ? T.tmuxNested : T.tmuxNestedFull);
  else render();
  cachePaint = false;
  profile.baseline();
  if (warm) void reloadAsync(null, false, { startup: true });
  if (!provider.isCodex) historyScanner.watchProjects(pollHistory);
}

function doctor() {
  const ok = (m) => console.log(`  ${C.ok}✔${R} ${m}`);
  const bad = (m, hint) => console.log(`  ${C.warn}✘${R} ${m}${hint ? `\n      ${C.dim}${hint}${R}` : ''}`);
  console.log(`\n  ${C.brand}${C.bold}» Hop${R}${C.text}${C.bold}deck doctor${R}  ${C.dim}v${VERSION}${R}\n`);
  if (parseInt(process.versions.node, 10) < 22) bad(T.dcNodeOld(process.version), T.dcNodeOldHint);
  else ok(`Node ${process.version} · ${process.platform} ${process.arch}`);
  const histDir = shortPath(provider.isCodex ? codexHistory().CONFIG_DIR : path.join(CONFIG_DIR, 'projects'));
  const bin = findClaude(provider.id);
  bin ? ok(T.dcClaude(shortPath(bin))) : bad(T.dcNoClaude, provider.isCodex ? 'npm install -g @openai/codex' : WIN ? T.dcInstallWin : T.dcInstallUnix);
  try {
    const n = provider.isCodex ? (bin ? codexHistory().scanSync().length : 0) : projectDirs().length;
    n ? ok(T.dcHist(n, histDir)) : bad(T.dcNoHist(histDir), T.dcNoHistHint);
  } catch (err) { bad(clean(err.message), 'codex app-server'); }
  const env = process.env, tmuxVersion = installedTmux(), deps = loadDeps();
  const mode = tmuxMode({ env, tmuxVersion, deps });
  if (mode === 'tmux') ok(T.dcTmux);
  else if (mode === 'embedded') ok(T.dcEmbed + (canUseTmux(env, tmuxVersion) ? ' · ' + T.dcTmuxOpt : ''));
  else ok(T.dcNone);
  if (tmuxVersion && !canUseTmux({}, tmuxVersion)) bad(T.dcTmuxOld);
  if (!WIN && env.TMUX && env.HOPDECK_TMUX) ok(mode === 'embedded' ? T.tmuxNested : T.tmuxNestedFull);
  if (deps && UNIX_PTY) {
    const helper = spawnHelper();
    if (helper) {
      try { fs.accessSync(helper, fs.constants.X_OK); ok(T.dcPtyHelper); }
      catch { bad(T.dcPtyHelperBad, spawnHelperHint(helper)); }
    } else if (process.platform === 'darwin') bad(T.dcPtyHelperBad, spawnHelperHint(helper));
  }
  let wrapped = false;
  for (const t of targets()) { try { const { text: txt } = readText(t.file); if (txt.includes(MARK_A) && txt.includes('hopdeck --provider codex')) wrapped = true; } catch { /* */ } }
  wrapped ? ok(T.dcShort) : bad(T.dcNoShort, findClaude('hopdeck') ? T.dcNoShortHint : T.dcNoCmdHint); // sin el comando en el PATH, "hopdeck shortcut on" no existe todavía
  if (WIN) {
    try {
      const policy = cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-ExecutionPolicy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim();
      if (/^(Restricted|AllSigned)$/i.test(policy)) bad(T.dcPolicy(policy), T.dcPolicyHint);
    } catch { /* */ }
  }
  ok(T.dcPrefs(shortPath(CFG_FILE), shortPath(CACHE_FILE)));
  if (process.env.WT_SESSION) { // dentro de Windows Terminal: Ctrl+V solo pega texto y no deja pegar imágenes
    const f = wtSettingsFile(); let st = null;
    try { st = f ? wtCtrlV(fs.readFileSync(f, 'utf8')) : null; } catch { /* */ }
    if (st === 'custom') ok(T.wtOk);
    else if (st === 'paste') bad(T.wtBad, T.wtHint);
    else bad(T.wtUnknown, T.wtHint);
  }
  console.log('');
}

function printList() {
  for (const p of scan()) {
    console.log(clean(`${p.name}  (${p.sessions.length})  ${shortPath(p.cwd)}`));
    for (const s of p.sessions.slice(0, 5)) console.log(clean(`   ${ago(s.mtime).padEnd(8)} ${s.title}`));
  }
}

// ───────────────────────── instalación del atajo ─────────────────────────
const MARK_A = '# >>> hopdeck >>>';
const MARK_B = '# <<< hopdeck <<<';
const SNIP = {
  posix: `${MARK_A}
unalias claude 2>/dev/null || :
[ -x "$HOME/.claude/local/claude" ] && case ":$PATH:" in *":$HOME/.claude/local:"*) ;; *) PATH="$PATH:$HOME/.claude/local" ;; esac
claude() {
  if [ $# -eq 0 ] && [ -t 0 ] && [ -t 1 ] && [ -z "$HOPDECK_SKIP" ] && command -v hopdeck >/dev/null 2>&1; then
    hopdeck
  else
    command claude "$@"
  fi
}
${MARK_B}
`,
  fish: `${MARK_A}
function claude
    if test (count $argv) -eq 0; and isatty stdin; and isatty stdout; and test -z "$HOPDECK_SKIP"; and type -q hopdeck
        hopdeck
    else
        command claude $argv
    end
end
${MARK_B}
`,
  pwsh: `${MARK_A}
function claude {
  if ($args.Count -eq 0 -and -not $env:HOPDECK_SKIP -and -not $MyInvocation.ExpectingInput -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected -and (Get-Command hopdeck -ErrorAction SilentlyContinue)) { hopdeck }
  else {
    $cli = (Get-Command claude -CommandType Application | Select-Object -First 1).Source
    if ($MyInvocation.ExpectingInput) { $input | & $cli @args }
    else { & $cli @args }
  }
}
${MARK_B}
`,
};

// Keep one managed block, so upgrading an existing Claude-only shortcut is idempotent.
// Arguments always go straight to the original CLI; only a bare command opens Hopdeck.
for (const kind of Object.keys(SNIP)) {
  const claude = SNIP[kind].replace(MARK_A, '').replace(MARK_B, '').trim()
    .replace(/\{ hopdeck \}/g, '{ hopdeck --provider claude }').replace(/^(\s+)hopdeck$/gm, '$1hopdeck --provider claude');
  const codex = claude.replace(/\bclaude\b/g, 'codex');
  SNIP[kind] = `${MARK_A}\n${claude}\n${codex}\n${MARK_B}\n`;
}

function stripBlock(txt, onUnclosed) {
  let from = 0, out = '';
  for (let a = txt.indexOf(MARK_A); a >= 0; a = txt.indexOf(MARK_A, from)) {
    const body = a + MARK_A.length, b = txt.indexOf(MARK_B, body), next = txt.indexOf(MARK_A, body);
    if (b < 0 || (next >= 0 && next < b)) { onUnclosed?.(); return txt; }
    const start = txt.slice(from, a);
    out += /^ added newline\r?\n/.test(txt.slice(body)) ? start.replace(/\r?\n$/, '') : start;
    from = b + MARK_B.length;
    if (txt.startsWith('\r\n', from)) from += 2;
    else if (txt[from] === '\n') from++;
  }
  return out + txt.slice(from);
}

function targets({ platform = process.platform, env = process.env, home: h = os.homedir(), exists = fs.existsSync } = {}) {
  // HOPDECK_PROFILES (rutas separadas como las del PATH): perfiles a usar en lugar de los detectados. Pensado para las pruebas.
  if (env.HOPDECK_PROFILES) return env.HOPDECK_PROFILES.split(platform === 'win32' ? ';' : ':').filter(Boolean).map((file) => ({ file, kind: /\.ps1$/i.test(file) ? 'pwsh' : /\.fish$/i.test(file) ? 'fish' : 'posix' }));
  const list = [];
  const add = (file, kind) => { if (!list.some((t) => t.file === file)) list.push({ file, kind }); };
  const sh = env.SHELL || '';
  if (platform === 'win32') {
    for (const exe of ['pwsh', 'powershell']) {
      try {
        const out = cp.execFileSync(exe + '.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $PROFILE.CurrentUserCurrentHost'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim();
        if (out) add(out, 'pwsh');
      } catch { /* no instalado */ }
    }
    if (exists(path.join(h, '.bashrc'))) add(path.join(h, '.bashrc'), 'posix'); // Git Bash
  } else {
    const zshrc = path.join(env.ZDOTDIR || h, '.zshrc');
    const bashrc = path.join(h, '.bashrc'), bashProfile = path.join(h, '.bash_profile');
    const bash = platform === 'darwin' && (exists(bashProfile) || !exists(bashrc)) ? bashProfile : bashrc;
    if (/zsh/.test(sh) || exists(zshrc)) add(zshrc, 'posix');
    if (/bash/.test(sh) || exists(bash)) add(bash, 'posix');
    if (/fish/.test(sh)) add(path.join(env.XDG_CONFIG_HOME || path.join(h, '.config'), 'fish', 'conf.d', 'hopdeck.fish'), 'fish');
    if (!list.length) add(bash, 'posix');
  }
  return list;
}

/**
 * Copia de seguridad del perfil de shell antes de tocarlo por primera vez: `<perfil>.hopdeck-backup`.
 * La primera copia es la original y no se sobrescribe. Si no se puede copiar, lanza el error y el perfil no se modifica.
 */
function backupProfile(file) {
  const bak = file + '.hopdeck-backup';
  if (!fs.existsSync(file) || fs.existsSync(bak)) return null;
  fs.copyFileSync(file, bak);
  return bak;
}

/** Añade (o quita, si `remove`) el atajo `claude` de los perfiles de shell. `list`/`quiet` permiten probarlo sin tocar tus perfiles reales. */
function install(remove, list = targets(), quiet = false) {
  const log = (m) => { if (!quiet) console.log(m); };
  const done = [], baks = [];
  for (const t of list) {
    try {
      let meta;
      try { meta = readText(t.file); }
      catch (e) {
        if (e.code !== 'ENOENT') throw e;
        meta = { text: '', eol: WIN && t.kind === 'pwsh' ? '\r\n' : '\n', bom: WIN && t.kind === 'pwsh' };
      }
      const before = meta.text;
      if (remove && !before.includes(MARK_A)) continue;
      let unclosed = false, out = stripBlock(before, () => { unclosed = true; });
      if (unclosed) { log(`${C.warn}✗ ${T.shortcutUnclosed(t.file)}${R}`); continue; }
      if (!remove) {
        // Registra solo el salto añadido para poder quitarlo sin tocar los saltos del perfil.
        const addEol = out && !out.endsWith('\n');
        const snippet = addEol ? SNIP[t.kind].replace(MARK_A, MARK_A + ' added newline') : SNIP[t.kind];
        out += (addEol ? meta.eol : '') + snippet.replace(/\n/g, meta.eol);
      }
      if (out !== before) {
        const bak = backupProfile(t.file); if (bak) baks.push(bak);
        fs.mkdirSync(path.dirname(t.file), { recursive: true });
        writeText(t.file, out, meta);
      }
      done.push(t.file);
    } catch (e) { log(`${C.warn}✗ ${t.file}: ${e.message}${R}`); }
  }
  const ok = (s) => `${C.ok}✓${R} ${s}`;
  baks.forEach((b) => log(ok(T.bakMsg(shortPath(b)))));
  if (remove) {
    log(ok(LANG === 'es' ? 'Atajos eliminados. "claude" y "codex" vuelven a su comportamiento normal.' : 'Shortcuts removed. "claude" and "codex" are back to normal.'));
  } else {
    done.forEach((f) => log(ok(shortPath(f))));
    if (!quiet) tutorial(true);
  }
  return { done, baks };
}

/**
 * Desinstala Hopdeck por completo: quita el atajo del perfil, borra sus preferencias y su caché y ejecuta `npm uninstall -g hopdeck`.
 * Pregunta antes (sin terminal exige --yes). No toca el historial de Claude Code ni las copias de seguridad de tus perfiles.
 * HOPDECK_NO_NPM=1 no ejecuta npm (para las pruebas). Devuelve el código de salida.
 */
async function uninstallAll({ yes = false, list = targets() } = {}) {
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  if (!yes) {
    if (!tty) { console.error(`${C.warn}${T.unNeedYes}${R}`); return 2; }
    process.stdout.write(`\n  ${C.text}${C.bold}${T.unQ}${R}\n  ${C.dim}${T.unInfo}${R}\n\n  ${C.accent}${T.unKeys}${R}\n`);
    const ans = await readKey((k) => (/^[sSyY]$/.test(k) ? 'yes' : /^[nN]$/.test(k) || k === '\r' || k === '\n' || k === '\x1b' ? 'no' : undefined));
    if (ans !== 'yes') { console.log(`\n  ${C.dim}${T.unCancel}${R}`); return 0; }
  }
  const ok = (m) => console.log(`  ${C.ok}✓${R} ${m}`), note = (m) => console.log(`  ${C.dim}· ${m}${R}`);
  console.log('');
  const had = hasShortcut(list);
  const r = install(true, list, true);
  if (had && r.done.length) ok(T.unShortcutOff); else note(T.unNoShortcut);
  const dataFiles = [CFG_FILE, CACHE_FILE, CACHE_FILE + '.tmp'];
  if (!process.env.HOPDECK_CONFIG) dataFiles.push(path.join(os.homedir(), '.hopdeck.json'), path.join(os.homedir(), '.hopdeck-codex.json'));
  for (const f of new Set(dataFiles)) { try { fs.rmSync(f, { force: true }); } catch { /* */ } }
  ok(T.unData);
  if (process.env.HOPDECK_NO_NPM) { note(T.unSkipNpm); console.log(`\n  ${C.dim}${T.unDone}${R}`); return 0; }
  const res = cp.spawnSync('npm uninstall -g hopdeck', { shell: true, stdio: 'inherit' }); // comando fijo, sin datos de fuera
  if (res.status === 0 && !fs.existsSync(__filename)) ok(T.unProgram);
  else console.log(`  ${C.warn}✗${R} ${T.unProgramFail(path.dirname(__dirname))}`);
  console.log(`\n  ${C.dim}${T.unDone}${R}`);
  return 0;
}

// ── Primer arranque: ofrecer que escribir `claude` abra Hopdeck ──
const markAsked = () => { CFG.shortcutAsked = true; saveCfg(); };
const hasShortcut = (list) => list.some((t) => { try { return readText(t.file).text.includes(MARK_A); } catch { return false; } });

/** Espera una tecla; `accept(k)` devuelve el valor a entregar, o undefined para seguir esperando. Ctrl+C sale. */
function readKey(accept) {
  profile.first('firstRender');
  return new Promise((resolve) => {
    const decoder = new StringDecoder('utf8');
    const wasRaw = process.stdin.isRaw;
    process.stdin.setRawMode(true); process.stdin.resume();
    const on = (buf) => {
      const k = decoder.write(buf); if (!k) return;
      if (k === '\x03') { try { process.stdin.setRawMode(false); } catch { /* */ } process.stdout.write('\n'); process.exit(130); }
      const v = accept(k);
      if (v === undefined) return;
      process.stdin.removeListener('data', on);
      try { process.stdin.setRawMode(!!wasRaw); } catch { /* */ }
      process.stdin.pause();
      resolve(v);
    };
    process.stdin.on('data', on);
  });
}

/**
 * Pinta la pregunta, espera la respuesta y la BORRA de la pantalla (si no, se quedaba escrita como si siguiera pendiente).
 * Cada línea se ajusta al ancho del terminal para saber exactamente cuántas ocupa y poder subir el cursor hasta el principio.
 */
async function askShortcut() {
  const width = Math.max(30, (process.stdout.columns || 80) - 4);
  const block = ['', `  ${C.brand}${C.bold}» Hop${R}${C.text}${C.bold}deck${R}`, '', `  ${C.text}${C.bold}${T.offerQ}${R}`,
    ...wrapText(T.offerInfo, width).map((l) => `  ${C.dim}${l}${R}`), '', `  ${C.accent}${T.offerKeys}${R}`];
  process.stdout.write(block.join('\n') + '\n');
  const ans = await readKey((k) => (k === '\r' || k === '\n' || /^[sSyY]$/.test(k) ? 'yes' : /^[nN]$/.test(k) ? 'no' : k === '\x1b' || /^[mM]$/.test(k) ? 'later' : undefined));
  process.stdout.write(`\x1b[${block.length}A\x1b[J`); // sube hasta el principio de la pregunta y la borra
  if (ans === 'no') process.stdout.write(`  ${C.dim}${T.offerNo}${R}\n`);
  else if (ans === 'later') process.stdout.write(`  ${C.dim}${T.offerLater}${R}\n`);
  return ans;
}

/**
 * La primera vez que se abre Hopdeck pregunta si `claude` a secas debe abrirlo (instala el atajo, con copia de seguridad del perfil).
 * Solo pregunta una vez ("Más tarde" no cuenta) y nunca si ya está instalado. Devuelve el resultado; `opts` permite probarlo sin terminal.
 */
async function offerShortcut(opts = {}) {
  if (CFG.shortcutAsked || process.env.HOPDECK_NOPROMPT) return 'skipped';
  const list = opts.list || targets();
  if (hasShortcut(list)) { markAsked(); return 'installed'; }
  const ans = await (opts.ask || askShortcut)();
  if (ans === 'no') { markAsked(); return 'no'; }
  if (ans !== 'yes') return 'later';
  const r = install(false, list, true);
  markAsked();
  if (!opts.quiet) {
    process.stdout.write(`\n  ${r.done.length ? `${C.ok}✓${R} ${T.offerDone}` : `${C.warn}✗${R} ${T.offerFail}`}\n`);
    r.baks.forEach((b) => process.stdout.write(`  ${C.dim}${T.bakMsg(shortPath(b))}${R}\n`));
    process.stdout.write(`\n  ${C.dim}${T.offerCont}${R}`);
    await readKey(() => true);
    process.stdout.write('\r\x1b[2K'); // borra la línea «Pulsa una tecla…» y deja solo el resultado
  }
  return r.done.length ? 'yes' : 'failed';
}

function tutorial(afterInstall) {
  const a = C.accent, d = C.dim, b = C.bold;
  const L = LANG === 'es' ? [
    `${C.brand}${b}» Hop${R}${C.text}${b}deck${R}  ${d}v${VERSION}${R}`, '',
    afterInstall ? `${C.ok}Listo.${R} Abre una terminal nueva y escribe ${b}claude${R}.` : `Escribe ${b}hopdeck${R} (o solo ${b}claude${R} si instalaste el atajo).`, '',
    `${a}1${R} Elige un proyecto con ${a}↑ ↓${R}  ${d}(panel izquierdo)${R}`,
    `${a}2${R} Pulsa ${a}→${R} o ${a}⏎${R} para ver sus conversaciones anteriores`,
    `${a}3${R} ${a}⏎${R} reanuda una conversación · ${a}＋ Nueva${R} o ${a}n${R} empieza una nueva`,
    `${a}4${R} Al salir de Claude (${d}/exit${R}) vuelves aquí, sin abrir otra terminal`, '',
    `${d}/ buscar · r recargar · q salir${R}`,
    `${d}claude con argumentos (claude -p "...", claude --resume) funciona igual que siempre.${R}`,
    `${d}Quitar el atajo: hopdeck shortcut off · Desinstalar todo: hopdeck uninstall${R}`,
  ] : [
    `${C.brand}${b}» Hop${R}${C.text}${b}deck${R}  ${d}v${VERSION}${R}`, '',
    afterInstall ? `${C.ok}Done.${R} Open a new terminal and type ${b}claude${R}.` : `Type ${b}hopdeck${R} (or just ${b}claude${R} if you installed the shortcut).`, '',
    `${a}1${R} Pick a project with ${a}↑ ↓${R}  ${d}(left pane)${R}`,
    `${a}2${R} Press ${a}→${R} or ${a}⏎${R} to see its previous conversations`,
    `${a}3${R} ${a}⏎${R} resumes a conversation · ${a}＋ New${R} or ${a}n${R} starts a fresh one`,
    `${a}4${R} When you exit Claude (${d}/exit${R}) you land back here — no new terminal needed`, '',
    `${d}/ search · r reload · q quit${R}`,
    `${d}claude with arguments (claude -p "...", claude --resume) works as usual.${R}`,
    `${d}Remove the shortcut: hopdeck shortcut off · Uninstall everything: hopdeck uninstall${R}`,
  ];
  if (provider.isCodex) for (let i = 0; i < L.length; i++) L[i] = L[i].replace(/Claude/g, 'Codex').replace(/claude --resume/g, 'codex resume').replace(/claude -p/g, 'codex exec').replace(/\bclaude\b/g, 'codex');
  L.push('', LANG === 'es' ? `${d}claude → Hopdeck Claude · codex → Hopdeck Codex (con los atajos instalados).${R}` : `${d}claude → Hopdeck Claude · codex → Hopdeck Codex (with shortcuts installed).${R}`);
  L.push(`${d}hopdeck --provider claude | hopdeck --provider codex${R}`);
  console.log('\n' + L.map((x) => '  ' + x).join('\n') + '\n');
}

// ───────────────────────── entrada ─────────────────────────
// ── Comandos: UNA sola forma para cada uno (shortcut on|off, uninstall, doctor, help). Lo demás no hace nada: da un error con una sugerencia ──
const COMMANDS = ['shortcut', 'theme', 'mascot', 'uninstall', 'doctor', 'help'];
// Palabras que alguien escribiría para lo mismo: no son comandos y no se ejecutan, solo sirven para sugerir el correcto
const SYNONYMS = { install: 'shortcut on', instalar: 'shortcut on', atajo: 'shortcut on', desinstalar: 'uninstall', remove: 'uninstall', delete: 'uninstall', ayuda: 'help', diagnostico: 'doctor', version: '--version', list: '--list', tema: 'theme', mascota: 'mascot', sapo: 'mascot', frog: 'mascot', modo: 'theme', mode: 'theme', dark: 'theme dark', light: 'theme light', oscuro: 'theme dark', claro: 'theme light' };
/** Nombre de comando si `arg` es exactamente uno (sin guiones ni variantes); null si no. */
const commandName = (arg) => (COMMANDS.includes(String(arg || '').toLowerCase()) ? String(arg).toLowerCase() : null);
const editDistance = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
/** El comando que se quiso escribir (por parecido, sin contar guiones, o por sinónimo), o null. */
function suggestCommand(word) {
  const w = String(word || '').replace(/^-+/, '').toLowerCase();
  if (SYNONYMS[w]) return SYNONYMS[w];
  let best = null, bd = 3;
  for (const c of COMMANDS) { const d = editDistance(w, c); if (d < bd) { bd = d; best = c; } }
  return best;
}
// Opciones que el propio programa entiende; el resto de lo que empiece por "-" se pasa a claude
const OWN_FLAGS = ['--help', '-h', '--version', '-v', '--list', '--idle', '--frame', '--sidebar'];

function main() {
  const [cmd, ...rest] = provider.args;
  // una palabra suelta, o una opción con guiones que se parece a un comando (--uninstall, --unistall…), es una errata: no se abre
  // Hopdeck ni se le pasa nada a claude
  if (cmd && !commandName(cmd) && !OWN_FLAGS.includes(cmd) && (!cmd.startsWith('-') || suggestCommand(cmd))) {
    const sug = suggestCommand(cmd);
    console.error(`${C.warn}${T.unknownCmd(cmd)}${R}${sug ? ' ' + T.didYouMean(sug) : ''}\n${C.dim}${T.cmdList}${R}`);
    process.exit(2);
  }
  if (commandName(cmd) === 'shortcut') { // hopdeck shortcut on | off: solo el atajo de claude
    if (rest.length !== 1 || !['on', 'off'].includes(rest[0])) { console.error(`${C.warn}${T.shortcutUsage}${R}`); process.exit(2); }
    install(rest[0] === 'off'); markAsked();
  }
  else if (commandName(cmd) === 'theme') { // hopdeck theme [light|dark|auto]: guarda el tema (la variable HOPDECK_THEME manda sobre esto)
    if (rest.length > 1 || (rest[0] && !['light', 'dark', 'auto'].includes(rest[0]))) { console.error(`${C.warn}${T.themeUsage}${R}`); process.exit(2); }
    if (rest[0]) { if (rest[0] === 'auto') delete CFG.theme; else CFG.theme = rest[0]; saveCfg(); }
    const env = !!process.env.HOPDECK_THEME; // lo que se usará la próxima vez que abras Hopdeck
    const eff = env ? (LIGHT ? 'light' : 'dark') : CFG.theme || (/;(7|15)$/.test(process.env.COLORFGBG || '') ? 'light' : 'dark');
    console.log(T.themeShow(CFG.theme || 'auto', eff, CFG.theme ? 'config' : 'auto', env));
  }
  else if (commandName(cmd) === 'mascot') { // hopdeck mascot [--size small|normal|large] [--plain]: dibuja la mascota (sin colores con --plain o NO_COLOR)
    const sizes = { small: 32, normal: 48, large: 64 }; let size = 'normal', plain = false, bad = false;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--plain') plain = true;
      else if (rest[i] === '--size' && sizes[rest[i + 1]]) size = rest[++i];
      else bad = true;
    }
    if (bad) { console.error(`${C.warn}${T.mascotUsage}${R}`); process.exit(2); }
    if (plain || NOCOL) console.log(mascot.ASCII);
    else { const cols = process.stdout.isTTY ? process.stdout.columns || 80 : 999; console.log(mascot.render(Math.max(16, Math.min(sizes[size], cols))).join('\n')); }
  }
  else if (commandName(cmd) === 'uninstall') { // desinstalación completa: atajo, preferencias, caché y programa
    if (rest.some((a) => a !== '--yes' && a !== '-y')) { console.error(`${C.warn}${T.unknownCmd(rest.find((a) => a !== '--yes' && a !== '-y'))}${R}\n${C.dim}${T.cmdList}${R}`); process.exit(2); }
    uninstallAll({ yes: rest.length > 0 }).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
  }
  else if (commandName(cmd) === 'help' || cmd === '--help' || cmd === '-h') tutorial(false);
  else if (cmd === '--version' || cmd === '-v') console.log(VERSION);
  else if (cmd === '--list') printList();
  else if (commandName(cmd) === 'doctor') doctor();
  else if (cmd === '--idle') idle();
  else if (cmd === '--frame') { // vista previa de un cuadro (pruebas)
    load();
    S.pi = +process.env.HOPDECK_PI || 0; S.focus = +process.env.HOPDECK_FOCUS || 0; S.si = +process.env.HOPDECK_SI || 0;
    const c = +process.env.COLUMNS || 100, r = +process.env.LINES || 28;
    if (process.env.HOPDECK_TREE) { S.open = S.projects[1] && S.projects[1].key; S.c = +process.env.HOPDECK_C || 0; console.log(frameTree(c, r).join('\n')); }
    else console.log(frame(c, r).join('\n'));
  } else {
    extraArgs.push(...[cmd, ...rest].filter((a) => a && a !== '--sidebar'));
    run().catch((e) => quit(1, e));
  }
}

if (require.main === module) {
  if (profile.enabled) profile.start(() => ({ IMG: IMG.size, PREV: PREV.size, GITC: GITC.size, BRANCH: BRANCH.size, STATS: STATS.size }));
  process.on('exit', () => { if (!shuttingDown) { if (active || idleCursor || process.stdin.isRaw) restoreTerminal(true); safely(closeCodexHistory); safely(closeClaudeHistory); safely(cacheSave); } });
  try { main(); } catch (err) { if (idleCursor) quit(1, err); else { console.error(err.message); process.exitCode = 1; } }
}
else {
  // al hacer require() (pruebas automáticas) no se ejecuta nada: solo se exponen las piezas puras
  module.exports = {
    cw, strW, fit, clean, hl, gitRows, gitInfo, toggleGit, imageExt, exportImages, safeId, findClaude, install, backupProfile, loadCfg, createShutdown, ago, tidy, fuzzy, wrapText, parseKeys, KEYMAP, isType, T, S, CFG, E,
    readSession, buildProject, scan, scanAsync, finishScan, sortProjects, projectDirs,
    view, flatList, computeView, computeFlatList, qsItems, replaceProjects, invalidateView, embedLive, toggleArchive, archived, spinTick, scheduleRender, termRow, stripBlock, targets, offerShortcut, uninstallAll, commandName, suggestCommand, parseTermReplies, sixelOn, SNIP, MARK_A, MARK_B, toggleProject, cacheLoad, selNorm,
    decodePNG, decodeImage, scaleBox, fitSize, halfBlocks, collectImages, extractImages,
    pruneGallery, IMG, PREV, GITC, BRANCH, STATS,
    onMouse, dragPanel, panelLimits, embedLayout, sessTag, editBuf, normalizeKeys, stripJsonc, wtCtrlV, openExternal, listDrives, fbNames, fbOpen, fbRows, sidebarMouse, toggleTheme, gitBranch, imageMarkerAt, codexMarkerOffset, shownSession, linkChats, findImageByNumber: images.findImageByNumber,
  };
}
