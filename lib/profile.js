'use strict';

const file = process.env.HOPDECK_PROFILE;
const noop = () => {};
const disabled = { enabled: false, reloadMs: 20000, mark: noop, first: noop, now: noop, duration: noop, frame: noop, scanEnd: noop, start: noop, baseline: noop };

function createProfile() {
  const { appendFileSync } = require('node:fs');
  const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
  const now = () => performance.now();
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const override = Number(process.env.HOPDECK_RELOAD_MS);
  const reloadMs = Number.isInteger(override) && override > 0 && override <= 0x7fffffff ? override : 20000;
  const seen = new Set(), frames = [];
  let maps, timer, previousCpu, previousTime;
  function mark(ev, data) {
    try { appendFileSync(file, JSON.stringify({ t: now(), ev, ...data }) + '\n', { mode: 0o600 }); } catch { /* medición opcional */ }
  }
  function first(ev) {
    if (!seen.has(ev)) { seen.add(ev); mark(ev); }
  }
  function sample(reason) {
    const t = now(), cpu = process.cpuUsage(), { rss, heapUsed } = process.memoryUsage();
    const eventLoop = delay.count ? { p50: delay.percentile(50) / 1e6, p99: delay.percentile(99) / 1e6, max: delay.max / 1e6 } : null;
    mark('sample', { reason, wallMs: t - previousTime, cpu: { user: cpu.user - previousCpu.user, system: cpu.system - previousCpu.system }, rss, heapUsed, eventLoop, maps: maps() });
    previousCpu = cpu; previousTime = t; delay.reset();
    frames.sort((a, b) => a - b);
    const count = frames.length;
    mark('renderEmbed', { reason, count, p50: frames[Math.ceil(count * 0.5) - 1] ?? null, p95: frames[Math.ceil(count * 0.95) - 1] ?? null, max: frames[count - 1] ?? null });
    frames.length = 0;
  }
  function start(readMaps) {
    maps = readMaps; previousTime = now(); previousCpu = process.cpuUsage();
    delay.enable();
    timer = setInterval(() => sample('interval'), 10000).unref();
  }
  function baseline() {
    sample('baseline');
    timer.refresh();
  }
  process.once('exit', () => { if (maps) { sample('exit'); delay.disable(); } });
  return { enabled: true, reloadMs, mark, first, now, start, baseline,
    duration: (ev, startTime, data) => mark(ev, { ms: now() - startTime, ...data }),
    frame: (startTime) => frames.push(now() - startTime),
    scanEnd: (projects) => mark('scanEnd', { projects: projects.length, sessions: projects.reduce((n, p) => n + p.sessions.length, 0) }) };
}

module.exports = file ? createProfile() : disabled;
