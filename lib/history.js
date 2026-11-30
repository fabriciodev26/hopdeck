'use strict';
// Historial de Claude Code (~/.claude/projects): lectura de sesiones con caché, y agrupación por proyecto.
const fs = require('fs');
const os = require('os');
const path = require('path');
const profile = require('./profile');
const { readJsonSafe, writeJsonAtomic } = require('./atomic');
const { baseName, tidy } = require('./text');
const { isWSL } = require('./wsl');
const { setImmediate: yieldLoop } = require('timers/promises');

const HOT_MS = 48 * 3600000, SWEEP_MS = 5 * 60000, SAVE_MS = 60000, WATCH_MS = 300;
const SCAN_CONCURRENCY = 32;
const WATCH_SEPARATORS = process.platform === 'win32' ? /[\\/]/ : /\//;

const CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const PROJECTS_ROOT = path.join(CONFIG_DIR, 'projects');
const HEAD_CHUNK = 128 * 1024, HEAD_MAX = 4 * 1024 * 1024;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const b = content.find((x) => x && x.type === 'text' && typeof x.text === 'string');
    return b ? b.text : '';
  }
  return '';
}

// Caché del índice: solo se vuelven a leer las sesiones cuya fecha/tamaño cambió.
const CACHE_FILE = process.env.HOPDECK_CACHE || path.join(os.homedir(), '.hopdeck-cache.json');
// Sube la versión cuando cambie cómo se lee una sesión: así las cachés ya guardadas se reconstruyen en vez de repetir resultados antiguos.
const CACHE_VERSION = 3;
let CACHE = null, cacheDirty = false, cacheSeen = null, lastSave = -Infinity;
/** Empieza un escaneo: las entradas de la caché que no se vean se descartan al terminar. */
const beginScan = () => { cacheSeen = new Set(); };
function endScan() {
  if (cacheSeen) for (const f of Object.keys(cacheLoad().files)) if (!cacheSeen.has(f)) { delete CACHE.files[f]; cacheDirty = true; }
  cacheSeen = null; cacheSave();
}
function cacheLoad() {
  if (CACHE) return CACHE;
  const { value: j } = readJsonSafe(CACHE_FILE);
  CACHE = j?.v === CACHE_VERSION && j.files && typeof j.files === 'object' && !Array.isArray(j.files) ? j : { v: CACHE_VERSION, files: {} };
  return CACHE;
}
function cacheSave({ force = true, now = Date.now() } = {}) {
  if (!cacheDirty || (!force && now - lastSave < SAVE_MS)) return;
  lastSave = now;
  // la caché contiene títulos y primeros mensajes: permisos solo para el usuario
  const started = profile.now();
  try {
    const bytes = writeJsonAtomic(CACHE_FILE, CACHE);
    if (profile.enabled) profile.duration('cacheSave', started, { bytes });
    cacheDirty = false;
  } catch { /* sin permisos */ }
}

/** ¿La línea JSON es de ese tipo? (tolera espacios; Claude escribe JSON compacto) */
const isType = (line, t) => line.includes(`"type":"${t}"`) || new RegExp(`"type"\\s*:\\s*"${t}"`).test(line);

function readSession(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const cache = cacheLoad(); if (cacheSeen) cacheSeen.add(file);
  const hit = cache.files[file];
  if (matches(hit, st)) return cachedSession(file, hit);
  const d = parseSession(file, st);
  cache.files[file] = cacheEntry(st, d); cacheDirty = true;
  return d;
}

const matches = (hit, st) => hit && hit.m === st.mtimeMs && hit.z === st.size;
const cachedSession = (file, hit) => hit?.d ? { ...hit.d, file, mtime: hit.m } : null;
const cacheEntry = (st, d) => ({ m: st.mtimeMs, z: st.size, d: d ? { id: d.id, title: d.title, first: d.first, cwd: d.cwd, root: d.root, last: d.last } : null });

/**
 * Recorre el principio del archivo por bloques, línea a línea, hasta que `onLine` devuelva true (ya tiene lo que busca)
 * o se llegue a HEAD_MAX bytes. Antes solo se leían los primeros 64 KB: si el primer mensaje llevaba una imagen
 * (una línea de cientos de KB) caía fuera y la conversación se descartaba por no tener título.
 */
function* scanHead(size, onLine, whole) {
  let pos = 0, carry = Buffer.alloc(0);
  while (pos < size && pos < HEAD_MAX) {
    const buf = whole || Buffer.alloc(Math.min(HEAD_CHUNK, size - pos));
    const n = whole ? whole.length : yield [buf, pos];
    if (!n) break;
    pos += n;
    const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
    let start = 0, nl;
    while ((nl = data.indexOf(10, start)) >= 0) { // se parte por bytes y se decodifica la línea completa: un carácter de varios bytes nunca queda cortado
      if (onLine(data.toString('utf8', start, nl)) === true) return;
      start = nl + 1;
    }
    carry = data.subarray(start);
  }
  if (pos >= size && carry.length) onLine(carry.toString('utf8')); // última línea sin salto final
}

function parseSession(file, st) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const parser = sessionParser(file, st);
    let step = parser.next();
    while (!step.done) {
      const [buf, pos] = step.value;
      step = parser.next(fs.readSync(fd, buf, 0, buf.length, pos));
    }
    return step.value;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

async function parseSessionAsync(file, st, io) {
  let fd;
  try {
    fd = await io.open(file, 'r');
    const parser = sessionParser(file, st);
    let step = parser.next();
    while (!step.done) {
      const [buf, pos] = step.value;
      const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
      step = parser.next(bytesRead);
    }
    return step.value;
  } catch { return null; } finally { if (fd) try { await fd.close(); } catch { /* */ } }
}

// El lector síncrono y el paralelo ejecutan el mismo analizador.
function* sessionParser(file, st) {
  const TAIL = 160 * 1024;
  // Los archivos pequeños caben en una sola lectura para cabecera y cola.
  let whole;
  if (st.size > 0 && st.size <= HEAD_CHUNK) {
    const buf = Buffer.alloc(st.size);
    if ((yield [buf, 0]) === st.size) whole = buf;
  }
  let cwd = '', first = '', custom = '', ai = '', root = '';
  yield* scanHead(st.size, (line) => {
    if (!line) return false;
    const wantCwd = !cwd && line.includes('"cwd"');
    const wantUser = !first && isType(line, 'user');
    const wantTitle = line.includes('-title"');
    const wantRoot = !root && !first && line.includes('"uuid"'); // el primer mensaje del archivo; el primer "user" ya lo trae si antes no hubo otro
    if (wantCwd || wantUser || wantTitle || wantRoot) {
      let j; try { j = JSON.parse(line); } catch { j = null; }
      if (j) {
        // Al reanudar o continuar una conversación, Claude Code crea un archivo nuevo que copia el historial desde el principio:
        // todos comparten el uuid del primer mensaje, y eso permite saber que son la misma conversación.
        if (!root && typeof j.uuid === 'string') root = j.uuid;
        if (wantCwd && typeof j.cwd === 'string') cwd = j.cwd;
        if (j.type === 'custom-title' && j.customTitle) custom = j.customTitle;
        if (j.type === 'ai-title' && j.aiTitle) ai = j.aiTitle;
        if (wantUser && j.type === 'user' && !j.isMeta && !j.isSidechain) {
          const t = tidy(textOf(j.message && j.message.content));
          if (t && !t.startsWith('<') && !t.startsWith('[Request interrupted')) first = t.slice(0, 300);
        }
      }
    }
    return !!(cwd && first); // con la carpeta y el primer mensaje ya no hace falta leer más del principio
  }, whole);
  // los títulos más recientes están al final del archivo
  const len = Math.min(st.size, TAIL), tb = whole || Buffer.alloc(len);
  if (len && !whole) yield [tb, st.size - len];
  const tail = tb.toString('utf8').split('\n');
  if (st.size > len) tail.shift(); // primera línea cortada
  let tCustom = '', tAi = '';
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i];
    if (!line.includes('-title"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (!tCustom && j.type === 'custom-title' && j.customTitle) tCustom = j.customTitle;
    if (!tAi && j.type === 'ai-title' && j.aiTitle) tAi = j.aiTitle;
    if (tCustom) break;
  }
  const title = tidy(tCustom || custom || tAi || ai || first || '');
  if (!title) return null; // sesión vacía
  // fecha del último mensaje real: la fecha del archivo cambia también al abrir la conversación o al renombrarla
  let last = 0;
  for (let i = tail.length - 1; i >= 0 && !last; i--) {
    if (!isType(tail[i], 'user') && !isType(tail[i], 'assistant')) continue;
    try { const j = JSON.parse(tail[i]); if (j.type === 'user' || j.type === 'assistant') last = Date.parse(j.timestamp) || 0; } catch { /* línea cortada */ }
  }
  return { id: path.basename(file, '.jsonl'), file, title, first, cwd, root, last, mtime: st.mtimeMs };
}

function decodeDir(name) { // mejor esfuerzo si ninguna sesión trae cwd
  if (/^[A-Za-z]--/.test(name)) return name[0] + ':\\' + name.slice(3).replace(/-/g, '\\');
  return name.replace(/-/g, '/');
}

function projectDirs() {
  try { return fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(PROJECTS_ROOT, d.name)); } catch { return []; }
}

/**
 * Las sesiones que comparten el primer mensaje (`root`) son la misma conversación: cada vez que se reanuda o se continúa tras
 * agotar el contexto, Claude Code crea un archivo nuevo que contiene todo el anterior. Se deja solo la del mensaje más reciente
 * (la que tiene el historial completo; no vale la fecha del archivo, que también cambia al abrir una conversación vieja) y se anota
 * en `parts` cuántas continuaciones anteriores se plegaron. Las sesiones sin `root` nunca se juntan. Devuelve la lista por fecha.
 */
function foldContinuations(sessions) {
  const groups = new Map(), out = [];
  for (const x of sessions) {
    if (!x.root) { out.push(x); continue; }
    const g = groups.get(x.root);
    if (g) g.push(x); else groups.set(x.root, [x]);
  }
  const at = (x) => x.last || x.mtime;
  for (const g of groups.values()) {
    const rep = g.reduce((a, b) => (at(b) > at(a) || (at(b) === at(a) && b.mtime > a.mtime) ? b : a));
    if (g.length > 1) { rep.parts = g.length - 1; rep.prior = g.filter((x) => x !== rep).map((x) => x.id); }
    out.push(rep);
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function buildProject(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return null; }
  return groupProject(dir, files.map((f) => readSession(path.join(dir, f))).filter(Boolean));
}

function groupProject(dir, all) {
  if (!all.length) return null;
  all.sort((a, b) => b.mtime - a.mtime);
  const sessions = foldContinuations(all);
  const seen = {};
  for (const x of sessions) { const k = x.title + '|' + x.first; seen[k] = (seen[k] || 0) + 1; }
  for (const x of sessions) x.dup = seen[x.title + '|' + x.first] > 1;
  const key = path.basename(dir);
  const cwd = (sessions.find((s) => typeof s.cwd === 'string' && s.cwd) || {}).cwd || decodeDir(key);
  return { key, cwd, name: baseName(cwd), sessions, mtime: sessions[0].mtime };
}


const byTime = (a, b) => b.mtime - a.mtime;
const fsList = async (io, dir, options) => { try { return await io.readdir(dir, options); } catch { return null; } };
const fsStat = async (io, file) => { try { return await io.stat(file); } catch { return null; } };

function projectsFromCache(root = PROJECTS_ROOT) {
  const groups = new Map(); let found = false;
  const files = Object.keys(cacheLoad().files);
  // El orden de readdir desempata las fechas iguales. UTF-16 solo difiere de UTF-8
  // si hay caracteres suplementarios y caracteres BMP superiores a los sustitutos.
  const byPath = files.some((f) => /[\ud800-\udfff]/.test(f)) ? (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) : undefined;
  files.sort(byPath);
  for (const file of files) {
    const dir = path.dirname(file);
    if (path.dirname(dir) !== root || !file.endsWith('.jsonl')) continue;
    found = true;
    const session = cachedSession(file, CACHE.files[file]);
    if (!session) continue;
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(session);
  }
  return found ? [...groups.keys()].sort(byPath).map((dir) => groupProject(dir, groups.get(dir))).sort(byTime) : null;
}

function scanConcurrency() {
  const n = Number(process.env.HOPDECK_SCAN_CONCURRENCY);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 256) : SCAN_CONCURRENCY;
}

async function parallel(items, limit, signal, work) {
  let next = 0, failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    try {
      while (!failure && next < items.length) {
        signal?.throwIfAborted();
        await work(items[next++]);
      }
    } catch (err) { failure = err; }
  }));
  if (failure) throw failure;
  signal?.throwIfAborted();
}

function createProjectScanner({ root = PROJECTS_ROOT, io = fs.promises, watch = fs.watch, platform = process.platform,
  wsl, now = Date.now, reloadMs = 20000, sweepMs = SWEEP_MS } = {}) {
  let dirs = new Map(), initialized = false, pending, coldCursor = '', watcher, timer, dirty = new Set();
  async function scan({ concurrency = scanConcurrency(), onProgress, signal, full = false } = {}) {
    signal?.throwIfAborted();
    concurrency = Number.isSafeInteger(concurrency) && concurrency > 0 ? Math.min(concurrency, 256) : SCAN_CONCURRENCY;
    const all = full || !initialized, touched = dirty; dirty = new Set();
    try {
      const entries = await fsList(io, root, { withFileTypes: true });
      signal?.throwIfAborted();
      const names = (entries || []).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name));
      const next = new Map(), jobs = [], cold = [], updates = new Map(), stale = new Set();
      const time = now(), cache = cacheLoad().files;
      await parallel(names, concurrency, signal, async (dir) => {
        const previous = dirs.get(dir);
        const stamp = await fsStat(io, dir);
        const relist = all || touched.has(root) || touched.has(dir) || !previous || previous.m !== stamp?.mtimeMs;
        const listed = relist && stamp ? await fsList(io, dir) : null;
        const files = relist ? (listed || []).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)) : previous.files;
        if (listed || !relist) next.set(dir, { m: stamp.mtimeMs, files });
        if (previous && relist) {
          const kept = new Set(files);
          for (const file of previous.files) if (!kept.has(file)) stale.add(file);
        }
        for (const file of files) {
          const hit = cache[file];
          if (relist || !hit || hit.m >= time - HOT_MS) jobs.push(file);
          else cold.push(file);
        }
      });
      cold.sort();
      let start = cold.findIndex((file) => file > coldCursor);
      if (start < 0) start = 0;
      const count = Math.min(cold.length, Math.ceil(cold.length / Math.max(1, Math.floor(sweepMs / reloadMs))));
      for (let i = 0; i < count; i++) jobs.push(cold[(start + i) % cold.length]);
      if (touched.size) {
        const scheduled = new Set(jobs);
        for (const file of touched) if (file.endsWith('.jsonl') && !scheduled.has(file) && next.get(path.dirname(file))?.files.includes(file)) jobs.push(file);
      }
      let done = 0, lastYield = performance.now();
      onProgress?.(0, jobs.length);
      await parallel(jobs, concurrency, signal, async (file) => {
        const st = await fsStat(io, file), hit = cache[file];
        if (!st?.isFile()) stale.add(file);
        else if (!matches(hit, st)) updates.set(file, cacheEntry(st, st.size ? await parseSessionAsync(file, st, io) : null));
        onProgress?.(++done, jobs.length);
      });
      const projects = [];
      for (const dir of names) {
        const sessions = [];
        for (const file of next.get(dir)?.files || []) {
          const session = !stale.has(file) && cachedSession(file, updates.get(file) || cache[file]);
          if (session) sessions.push(session);
          if (performance.now() - lastYield > 4) { await yieldLoop(); signal?.throwIfAborted(); lastYield = performance.now(); }
        }
        const project = groupProject(dir, sessions);
        if (project) projects.push(project);
      }
      if (all) {
        const seen = new Set([...next.values()].flatMap((d) => d.files));
        for (const file of Object.keys(cache)) if (!seen.has(file)) stale.add(file);
      } else {
        for (const [dir, state] of dirs) if (!next.has(dir)) for (const file of state.files) stale.add(file);
      }
      for (const file of stale) if (Object.hasOwn(cache, file)) { delete cache[file]; cacheDirty = true; }
      for (const [file, entry] of updates) { cache[file] = entry; cacheDirty = true; }
      dirs = next;
      if (count) coldCursor = cold[(start + count - 1) % cold.length];
      cacheSave({ force: !initialized, now: now() });
      initialized = true;
      return projects.sort(byTime);
    } catch (err) {
      for (const item of touched) dirty.add(item);
      throw err;
    }
  }

  function scanProjectsAsync(options) {
    if (pending) return pending;
    pending = scan(options).finally(() => { pending = null; });
    return pending;
  }

  function closeWatcher() {
    clearTimeout(timer); watcher?.close(); watcher = null;
  }

  function watchProjects(onChange) {
    if (watcher || !['darwin', 'win32', 'linux'].includes(platform) ||
      (platform === 'linux' && /^\/mnt\/[a-z](?:\/|$)/i.test(path.resolve(root)) && (wsl ?? isWSL()))) return;
    try {
      watcher = watch(root, { recursive: true, persistent: false }, (event, filename) => {
        const parts = filename ? filename.split(WATCH_SEPARATORS) : [];
        const dir = parts[0] && path.join(root, parts[0]);
        if (!dir) dirty.add(root);
        else if (parts.length === 1 || (parts.length === 2 && event === 'rename')) dirty.add(dir);
        else if (parts.length === 2 && parts[1].endsWith('.jsonl')) dirty.add(path.join(dir, parts[1]));
        else return;
        clearTimeout(timer);
        timer = setTimeout(onChange, WATCH_MS).unref();
      });
      watcher.on('error', closeWatcher);
    } catch { closeWatcher(); }
  }

  return { scanProjectsAsync, watchProjects, closeWatcher };
}

module.exports = { CONFIG_DIR, CACHE_FILE, textOf, isType, cacheLoad, cacheSave, beginScan, endScan, readSession, parseSession, foldContinuations, decodeDir, projectDirs, buildProject, projectsFromCache, createProjectScanner };
