'use strict';

function createBackground({ reload, git, poll, working, reloadMs, interval = setInterval, timeout = setTimeout,
  cancelInterval = clearInterval, cancelTimeout = clearTimeout }) {
  let focused = true, started = false, pollTimer, pollMs, timers = [];
  const deferred = new Set();
  const periodic = (fn) => { if (focused) fn(); else deferred.add(fn); };
  function schedulePoll() {
    if (!started || !poll) return;
    const ms = focused || working() ? 400 : 1000;
    if (pollTimer && ms === pollMs) return;
    if (pollTimer) cancelTimeout(pollTimer);
    pollMs = ms;
    pollTimer = timeout(() => { pollTimer = null; poll(); schedulePoll(); }, ms);
    pollTimer.unref?.();
  }
  return {
    get focused() { return focused; },
    start() {
      started = true;
      timers = [[reload, reloadMs], [git, 4000]].filter(([fn]) => fn).map(([fn, ms]) => {
        const timer = interval(() => periodic(fn), ms); timer.unref?.(); return timer;
      });
      schedulePoll();
    },
    focus(value) {
      if (focused === value) return false;
      focused = value; schedulePoll();
      const reloaded = value && deferred.has(reload);
      if (value) { for (const fn of deferred) fn(true); deferred.clear(); }
      return reloaded;
    },
    update: schedulePoll,
    close() {
      started = false;
      for (const timer of timers) cancelInterval(timer);
      if (pollTimer) cancelTimeout(pollTimer);
      pollTimer = null; timers = []; deferred.clear();
    },
  };
}

function coalesceMouse(send, timeout = setTimeout, cancel = clearTimeout) {
  let timer;
  const queue = [];
  const motion = ([b, , , type]) => type === 'M' && (b & 96) === 32;
  function drain() {
    while (queue.length && !motion(queue[0])) send(...queue.shift());
    if (queue.length && !timer) {
      timer = timeout(() => { timer = null; send(...queue.shift()); drain(); }, 16);
      timer.unref?.();
    }
  }
  const push = (...event) => {
    const previous = queue.at(-1);
    if (motion(event) && previous && motion(previous)) {
      // Un arrastre que vuelve al punto inicial sigue siendo un arrastre.
      event[4] = previous[4] || event[1] !== previous[1] || event[2] !== previous[2];
      queue[queue.length - 1] = event;
    } else queue.push(event);
    drain();
  };
  push.close = () => { if (timer) cancel(timer); timer = null; queue.length = 0; };
  return push;
}

module.exports = { createBackground, coalesceMouse };
