'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { tmp, makeFixture, makePNG, launchHub } = require('../test/helpers');
const { decodeImage, scaleBox } = require('../lib/images');
const { encodeSixel } = require('../lib/sixel');

const rubric = {
  a: ['Cold start to list', 'ms', 1500, 4000, 8000, 15],
  b: ['Warm start to list', 'ms', 300, 800, 2000, 15],
  c: ['Reload event-loop p99', 'ms', 30, 100, 300, 10],
  d: ['Idle CPU (higher of both)', '%', 0.5, 2, 5, 15],
  e: ['Streaming renderEmbed p95', 'ms', 4, 12, 30, 15],
  f: ['Streaming key latency p95', 'ms', 16, 50, 120, 10],
  g: ['Memory RSS growth', 'MB', 50, 200, 500, 10],
  h: ['4K decode: UI block (slower format)', 'ms', 50, 250, 1000, 10],
};

const USAGE = 'Usage: node scripts/bench.js [--quick] [--sessions N] [--only a,b,...] [--cols N] [--rows N] [--out file.json]';

function options(args) {
  const opt = { quick: false, only: [...Object.keys(rubric), 'i'], cols: 140, rows: 26, out: 'bench-results.json' };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help' || flag === '-h') { console.log(USAGE); process.exit(0); }
    if (flag === '--quick') { opt.quick = true; continue; }
    if (!['--sessions', '--only', '--out', '--cols', '--rows'].includes(flag) || !args[i + 1] || args[i + 1].startsWith('--')) {
      console.error(USAGE); process.exit(2);
    }
    const value = args[++i];
    if (flag === '--sessions') opt.sessions = Number(value);
    if (flag === '--cols' || flag === '--rows') opt[flag.slice(2)] = Number(value);
    if (flag === '--only') opt.only = [...new Set(value.split(','))];
    if (flag === '--out') opt.out = value;
  }
  opt.sessions ??= opt.quick ? 1000 : 5000;
  assert(Number.isSafeInteger(opt.sessions) && opt.sessions > 0, '--sessions must be a positive integer');
  for (const key of ['cols', 'rows']) assert(Number.isSafeInteger(opt[key]) && opt[key] > 0, `--${key} must be a positive integer`);
  assert(opt.only.every((key) => key === 'i' || Object.hasOwn(rubric, key)), '--only takes scenario letters a through i');
  return opt;
}

const WAIT_MS = Number(process.env.HOPDECK_BENCH_TIMEOUT_MS) || 20000;
const fmt = (n) => n.toFixed(2);
const pct = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
const cpuPercent = (windows) => windows.reduce((n, s) => n + s.cpu.user + s.cpu.system, 0) /
  windows.reduce((n, s) => n + s.wallMs, 0) / 10;
const score = (value, a, c, e) => Math.max(0, Math.min(10, value <= c ? 10 - 4 * (value - a) / (c - a) : 6 - 4 * Math.min(1, (value - c) / (e - c))));

function screen(h, pattern, input) {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!pattern.test(h.screen())) return;
      clearTimeout(timer); event.dispose(); resolve(performance.now());
    };
    const event = h.term.onWriteParsed(check);
    const timer = setTimeout(() => {
      event.dispose(); reject(new Error(`Timed out waiting for ${pattern}\n${h.screen()}`));
    }, WAIT_MS);
    if (input) h.write(input);
    check();
  });
}

const readProfile = (file) => fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
const periodic = (rows, ev = 'sample') => rows.filter((row) => row.ev === ev && row.reason === 'interval');

async function until(read, label, timeout = WAIT_MS) {
  const end = performance.now() + timeout;
  for (;;) {
    const value = read();
    if (value) return value;
    if (performance.now() >= end) throw new Error(`Timed out waiting for ${label}`);
    await sleep(25);
  }
}

// F1 can be lost while a chat streams (an escape sequence split across reads), so retry it a few times.
async function backToList(h) {
  for (let attempt = 1; ; attempt++) {
    h.write('\x1bOP');
    try { return await until(() => /\[q\] salir/.test(h.screen()), 'the list after F1', 3000); }
    catch (err) { if (attempt === 4) throw new Error(`${err.message}\n${h.screen()}`); }
  }
}

async function hub(opt, root, name, fixture, task, { stream = false, reload, cache, empty = false, archived } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const file = path.join(dir, 'profile.jsonl');
  if (archived) fs.writeFileSync(path.join(dir, 'cfg.json'), JSON.stringify({ archived }));
  const env = { HOPDECK_PROVIDER: 'claude', HOPDECK_PROFILE: file, HOPDECK_RELOAD_MS: reload,
    HOPDECK_CACHE: cache || path.join(dir, 'cache.json'), HOPDECK_SIXEL: '0',
    FAKE_STREAM: stream ? '1' : '', FAKE_MODE: '', FAKE_BANNER: '', FAKE_PRINT: '', FAKE_NOISE: '', FAKE_BUSY: '' };
  if (!reload) delete env.HOPDECK_RELOAD_MS;
  if (process.env.HOPDECK_SCAN_CONCURRENCY) env.HOPDECK_SCAN_CONCURRENCY = process.env.HOPDECK_SCAN_CONCURRENCY;
  const started = performance.now();
  const h = launchHub({ root: dir, fx: fixture, home: dir, cwd: empty ? dir : Object.values(fixture.cwds)[0], env, cols: opt.cols, rows: opt.rows });
  assert(h, 'The PTY and xterm dependencies are required');
  const read = () => readProfile(file);
  try {
    const visible = await screen(h, empty ? /1 proyecto · 0 chats/ : /Bench session 000000/);
    const result = await task(h, read, visible - started);
    await backToList(h);
    h.write('q');
    await until(() => h.exited, 'Hopdeck to exit');
    return { result, log: read() };
  } finally {
    if (!h.exited) await h.close();
    h.term.dispose();
  }
}

function fixtureSession(i, image, short = false) {
  const id = String(i).padStart(6, '0');
  const paragraph = (short ? 'Preview marker ' + id + '. ' : '') + 'Reviewed the configuration, traced the call chain, and verified the output against the original example. ';
  const size = short ? 2000 : 2000 + (i * 7919) % 37500;
  return { id: 'bench-' + id, first: 'Preview marker ' + id + ': summarize the latest changes.',
    ai: 'Bench session ' + id, assistant: paragraph.repeat(Math.ceil(size / paragraph.length)).slice(0, size),
    ageH: 1 + i / 3600, image };
}

const openChat = (h, stream = false) => screen(h, stream ? /stream \d+ rendering output/ : /FAKE CLAUDE/, 'n');
const sampleAt = (read, count) => until(() => periodic(read())[count - 1], `profile window ${count}`, count * 10000 + 5000);

async function run(opt, root) {
  const results = {};
  const selected = (id) => opt.only.includes(id);
  const add = (id, value, detail, data) => {
    assert(Number.isFinite(value), `Scenario ${id} did not produce a finite measurement`);
    const [metric, unit, a, c, e, weight] = rubric[id];
    results[id] = { metric, unit, value, score: score(value, a, c, e), weight, detail, ...data };
  };
  if (['a', 'b', 'c'].some(selected)) {
    const projects = Array.from({ length: Math.min(100, opt.sessions) }, (_, i) => ({ name: 'bench-project-' + i, sessions: [] }));
    for (let i = 0; i < opt.sessions; i++) projects[i % projects.length].sessions.push(fixtureSession(i));
    const fx = makeFixture(path.join(root, 'history'), projects), cache = path.join(root, 'shared-cache.json');
    const start = async (id, name) => {
      const { result: wallMs, log } = await hub(opt, root, name, fx, (_h, _read, wall) => wall, { cache });
      const { t: firstListMs } = log.find((row) => row.ev === 'firstListRender');
      const scan = log.find((row) => row.ev === 'scanEnd');
      assert.equal(scan.sessions, opt.sessions);
      if (selected(id)) add(id, firstListMs, `Driver ${fmt(wallMs)} ms`, { wallMs, scan, cacheSave: log.filter((row) => row.ev === 'cacheSave') });
    };
    if (selected('a') || selected('b')) await start('a', 'cold');
    if (selected('b')) await start('b', 'warm');
    if (selected('c')) {
      const { result: window, log } = await hub(opt, root, 'reload', fx, (_h, read) => sampleAt(read, 1), { cache, reload: 2000 });
      const startTime = log.find((row) => row.ev === 'sample' && row.reason === 'baseline').t;
      const durations = log.filter((row) => row.ev === 'reload' && row.t >= startTime && row.t <= window.t).map((row) => row.ms);
      assert(durations.length > 0, 'No reload completed in the measurement window');
      const p50 = pct(durations, 0.5), max = Math.max(...durations);
      add('c', window.eventLoop.p99, `Reload p50/max ${fmt(p50)}/${fmt(max)} ms, loop max ${fmt(window.eventLoop.max)} ms`,
        { durations, p50, max, eventLoop: window.eventLoop });
    }
  }

  const emptyFx = { cfg: path.join(root, 'empty-claude') };
  fs.mkdirSync(emptyFx.cfg);
  if (selected('d')) {
    const measure = async (chat) => {
      const count = opt.quick ? 1 : 2;
      const { log } = await hub(opt, root, chat ? 'idle-chat' : 'idle-list', emptyFx, async (h, read) => {
        if (chat) await openChat(h);
        await sampleAt(read, count + 1);
      }, { empty: true });
      return cpuPercent(periodic(log).slice(1, count + 1));
    };
    const noChat = await measure(false), oneChat = await measure(true);
    add('d', Math.max(noChat, oneChat), `List ${fmt(noChat)}%, chat ${fmt(oneChat)}%`, { noChat, oneChat, windowSeconds: opt.quick ? 10 : 20 });
  }
  if (selected('e')) {
    const { log } = await hub(opt, root, 'stream', emptyFx, async (h, read) => {
      await openChat(h, true);
      await sampleAt(read, 1);
      h.write('HOPDECK_TEST_STOP_STREAM\r');
    }, { empty: true, stream: true });
    const render = periodic(log, 'renderEmbed')[0], cpu = cpuPercent(periodic(log).slice(0, 1));
    add('e', render.p95, `p50/max ${fmt(render.p50)}/${fmt(render.max)} ms, ${render.count} frames, CPU ${fmt(cpu)}%`, { render, cpu });
  }
  if (selected('f')) {
    const { result: samples } = await hub(opt, root, 'keys', emptyFx, async (h) => {
      await openChat(h, true);
      const samples = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        samples.push(await screen(h, new RegExp(`eco: k${i}(?!\\d)`), `k${i}\r`) - t);
      }
      h.write('HOPDECK_TEST_STOP_STREAM\r');
      return samples;
    }, { empty: true, stream: true });
    const p50 = pct(samples, 0.5);
    add('f', pct(samples, 0.95), `p50 ${fmt(p50)} ms, ${samples.length} samples`, { samples, p50 });
  }
  if (selected('i')) {
    const fx = makeFixture(path.join(root, 'list-history'), [{ name: 'list-project',
      sessions: Array.from({ length: opt.sessions }, (_, i) => fixtureSession(i, undefined, true)) }]);
    const visible = opt.sessions >= 60 ? Math.ceil(opt.sessions / 2) : opt.sessions;
    const archived = Array.from({ length: opt.sessions - visible }, (_, i) => 'bench-' + String(visible + i).padStart(6, '0'));
    const { result } = await hub(opt, root, 'list-keys', fx, async (h) => {
      const time = async (pattern, input) => {
        const t = performance.now();
        return await screen(h, pattern, input) - t;
      };
      const type = async (query) => {
        const samples = [];
        let prefix = '';
        for (const ch of query) {
          prefix += ch;
          samples.push(await time(new RegExp('^ ⌕ ' + prefix + '▏', 'm'), ch));
        }
        return samples;
      };
      if (opt.sessions > 8) {
        await screen(h, /▌.*mostrar/i, 'G');
        await screen(h, /▌.*Bench session 000008/, '\r');
      }
      const down = [];
      for (let i = 0; i < 30; i++) {
        if (i % visible === 0) {
          if (!/▌.*list-project/.test(h.screen())) await screen(h, /▌.*list-project/, 'g');
          await screen(h, /▌.*Nueva conversación/, '\x1b[B');
        }
        down.push(await time(new RegExp('▌.*Bench session ' + String(i % visible).padStart(6, '0')), '\x1b[B'));
      }
      await screen(h, /saltar a cualquier conversación/, '\x10');
      const quickSwitch = await type('summar');
      await screen(h, /^(?![\s\S]*summar▏)/, '\x1b');
      await screen(h, /^ ⌕ ▏/m, '/');
      const search = await type('bench session');
      await screen(h, /^(?![\s\S]*bench session▏)/, '\x1b');
      return { down, quickSwitch, search };
    }, { archived });
    const latencies = Object.fromEntries(Object.entries(result).map(([name, samples]) =>
      [name, { p50: pct(samples, 0.5), p95: pct(samples, 0.95), samples }]));
    results.i = { metric: 'List and quick-switch latency', unit: 'ms', archived: archived.length, latencies,
      detail: 'p50/p95 ms — ' + Object.entries(latencies).map(([name, l]) => `${name} ${fmt(l.p50)}/${fmt(l.p95)}`).join(', ') };
  }
  if (selected('g')) {
    const previews = 200, galleries = 20;
    const sessions = Array.from({ length: previews }, (_, i) => {
      const image = i % (previews / galleries) === 0 ? makePNG(1920, 1080, (x, y) => pixels(x, y, i)).toString('base64') : undefined;
      return fixtureSession(i, image, true);
    });
    const fx = makeFixture(path.join(root, 'memory-history'), [{ name: 'memory-project', sessions }]);
    const { log } = await hub(opt, root, 'memory', fx, async (h) => {
      for (let i = 0; i < previews; i++) {
        const marker = new RegExp('Preview marker ' + String(i).padStart(6, '0'));
        await screen(h, marker, i === 0 ? 'jj' : i === 8 ? 'j\r' : 'j'); // amplía «mostrar más»
        if (sessions[i].image) {
          await screen(h, /1920×1080/, 'i');
          await screen(h, marker, 'i');
        }
      }
    });
    const baseline = log.find((row) => row.ev === 'sample' && row.reason === 'baseline'), end = log.findLast((row) => row.ev === 'sample');
    assert(end.maps.IMG <= 3, `IMG retained ${end.maps.IMG} conversations after ${galleries} galleries`);
    assert.equal(end.maps.PREV, previews);
    const mb = (end.rss - baseline.rss) / 1e6;
    add('g', mb, Object.entries(end.maps).map(([name, size]) => `${name} ${size}`).join(', '),
      { previews, galleries, rssBefore: baseline.rss, rssAfter: end.rss, mapsBefore: baseline.maps, mapsAfter: end.maps });
  }
  if (selected('h')) {
    const w = 3840, h = 2160;
    const png = makePNG(w, h, pixels), rgba = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [r, g, b] = pixels(x, y);
      const offset = (y * w + x) * 4;
      rgba[offset] = r; rgba[offset + 1] = g; rgba[offset + 2] = b; rgba[offset + 3] = 255;
    }
    const jpeg = require('jpeg-js').encode({ data: rgba, width: w, height: h }, 85).data;
    const time = (data) => {
      const img = { data: data.toString('base64') }, t = performance.now();
      const decoded = decodeImage(img);
      assert(decoded, 'Could not decode the generated image');
      assert.equal(decoded.w, w); assert.equal(decoded.h, h);
      const decodeMs = performance.now() - t, tw = 320, th = 180;
      const rgb = scaleBox(decoded.rgba, w, h, tw, th), scaleMs = performance.now() - t - decodeMs;
      encodeSixel(rgb, tw, th);
      const totalMs = performance.now() - t;
      return { decodeMs, scaleMs, sixelMs: totalMs - decodeMs - scaleMs, totalMs };
    };
    const pngTime = time(png), jpegTime = time(jpeg);
    const gallery = async (data, name) => {
      const session = { ...fixtureSession(0, undefined, true), toolImage: data.toString('base64') };
      const fx = makeFixture(path.join(root, name + '-history'), [{ name, sessions: [session] }]);
      const { result: wallMs, log } = await hub(opt, root, name, fx, async (term) => {
        await screen(term, /Preview marker 000000/, 'jj');
        await sleep(50); // deja que se establezca el monitor antes de abrir la galería
        const start = performance.now();
        const rendered = await screen(term, /3840×2160/, 'i');
        await sleep(50); // permite al monitor registrar el último retraso
        await screen(term, /Preview marker 000000/, 'i');
        return rendered - start;
      });
      const eventLoop = log.findLast((row) => row.ev === 'sample').eventLoop;
      assert(eventLoop, 'No event loop samples collected during gallery run');
      return { wallMs, eventLoop };
    };
    const galleryPng = await gallery(png, 'gallery-png'), galleryJpeg = await gallery(jpeg, 'gallery-jpeg');
    // La rúbrica puntúa el bloqueo de la interfaz: el retraso máximo del bucle de eventos mientras la galería decodifica.
    // (Antes de mover la decodificación a un hilo aparte ese bloqueo era el propio tiempo de decodificación.)
    add('h', Math.max(galleryPng.eventLoop.max, galleryJpeg.eventLoop.max),
      `gallery loop max PNG/JPEG ${fmt(galleryPng.eventLoop.max)}/${fmt(galleryJpeg.eventLoop.max)} ms, decode ${fmt(pngTime.decodeMs)}/${fmt(jpegTime.decodeMs)} ms, full pipeline ${fmt(pngTime.totalMs)}/${fmt(jpegTime.totalMs)} ms`,
      { png: pngTime, jpeg: jpegTime, galleryPng, galleryJpeg });
  }
  return results;
}

function pixels(x, y, seed = 0) {
  return [(x + seed) & 255, (y * 3 + seed * 7) & 255, ((x >> 3) ^ (y >> 2) ^ seed) & 255, 255];
}

async function main() {
  const opt = options(process.argv.slice(2)), root = tmp('hopdeck-bench-');
  try {
    const results = await run(opt, root), rows = Object.values(results);
    const weighted = rows.filter((row) => row.weight);
    const totalWeight = weighted.reduce((n, row) => n + row.weight, 0);
    const totalScore = totalWeight ? weighted.reduce((n, row) => n + row.score * row.weight, 0) / totalWeight : null;
    const report = { platform: process.platform, arch: process.arch, node: process.version, quick: opt.quick, sessions: opt.sessions, cols: opt.cols, rows: opt.rows,
      score: totalScore, totalWeight, results };
    fs.writeFileSync(opt.out, JSON.stringify(report, null, 2) + '\n');
    console.log('| Scenario | Metric | Result | Score / 10 | Details |\n| --- | --- | ---: | ---: | --- |');
    for (const [id, row] of Object.entries(results)) console.log(`| ${id} | ${row.metric} | ${row.value === undefined ? "—" : fmt(row.value) + " " + row.unit} | ${row.score === undefined ? "—" : fmt(row.score)} | ${row.detail} |`);
    if (totalWeight) console.log(`| | **Weighted score** | | **${fmt(totalScore)}** | ${totalWeight} total weight |`);
    console.log(`\nJSON written to ${opt.out}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

// Salida explícita: en Windows los manejadores de ConPTY pueden mantener vivo el proceso al terminar.
main().then(() => process.exit(process.exitCode ?? 0), (error) => { console.error(error); process.exit(1); });
