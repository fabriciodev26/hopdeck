'use strict';

const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { decodeImageAsync, fitSize, scaleBox, halfBlocks } = require('./images');
const { encodeSixel } = require('./sixel');

async function prepare({ img, decoded, layout }) {
  const d = decoded || await decodeImageAsync(img);
  if (!d || !layout) return d ? { decoded: d } : null;
  const { maxW, maxH, cw, ch } = layout;
  let tw, th, iw, ih;
  if (cw && ch) {
    const k = Math.min(maxW * cw / d.w, maxH * ch / d.h, 3);
    iw = Math.max(1, Math.min(maxW, Math.round(d.w * k / cw)));
    ih = Math.max(1, Math.min(maxH, Math.round(d.h * k / ch)));
    tw = iw * cw; th = ih * ch;
  } else ({ tw, th } = fitSize(d.w, d.h, maxW, maxH));
  const rgb = scaleBox(d.rgba, d.w, d.h, tw, th);
  return { decoded: d, tw, iw, ih, display: iw ? encodeSixel(rgb, tw, th) : halfBlocks(rgb, tw, th) };
}

if (!isMainThread && workerData?.imageWorker) {
  parentPort.on('message', async (input) => {
    const result = await prepare(input).catch(() => null);
    parentPort.postMessage(result, result ? [result.decoded.rgba.buffer] : []);
  });
}

function createImageWorker({ makeWorker = () => new Worker(__filename, { workerData: { imageWorker: true } }) } = {}) {
  const queue = [];
  let worker, running, fallback = false, closed = false;
  function finish(job, result) {
    if (running !== job) return;
    running = null; job.resolve(!closed && job.current() ? result : null); pump();
  }
  function runInThread(job) {
    setImmediate(async () => finish(job, !closed && job.current() && job.input.decoded?.rgba.byteLength !== 0 ? await prepare(job.input).catch(() => null) : null));
  }
  function pump() {
    if (running || closed) return;
    while (queue.length && !queue[0].current()) queue.shift().resolve(null);
    if (!queue.length) { worker?.unref(); return; }
    const job = running = queue.shift();
    if (!worker && !fallback) {
      try {
        const w = worker = makeWorker();
        const failed = () => {
          if (worker !== w) return;
          worker = null; fallback = true; void w.terminate();
          if (running) runInThread(running);
        };
        w.on('message', (result) => { if (worker === w && running) finish(running, result); });
        w.on('error', failed); w.on('exit', failed);
      } catch { fallback = true; }
    }
    if (worker) {
      worker.ref();
      try { worker.postMessage(job.input, job.input.decoded ? [job.input.decoded.rgba.buffer] : []); }
      catch { finish(job, null); }
    } else runInThread(job);
  }
  return {
    request: (input, current = () => true) => new Promise((resolve) => {
      if (closed) return resolve(null);
      queue.push({ input, current, resolve }); pump();
    }),
    close: () => {
      closed = true;
      for (const job of queue.splice(0)) job.resolve(null);
      if (running) finish(running, null);
      if (worker) { const w = worker; worker = null; return w.terminate(); }
    },
  };
}

module.exports = { createImageWorker };
