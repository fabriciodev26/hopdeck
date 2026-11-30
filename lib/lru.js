'use strict';

class LRU {
  constructor(limit, maxBytes = Infinity) {
    this.limit = limit; this.maxBytes = maxBytes; this.bytes = 0; this.entries = new Map();
  }
  get size() { return this.entries.size; }
  peek(key) { return this.entries.get(key)?.value; }
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key); this.entries.set(key, entry);
    return entry.value;
  }
  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.entries.delete(key);
  }
  set(key, value, bytes = 0) {
    this.delete(key);
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, bytes }); this.bytes += bytes;
    this.trim();
  }
  weigh(key, bytes) {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (bytes > this.maxBytes) { this.delete(key); return; }
    this.bytes += bytes - entry.bytes; entry.bytes = bytes;
    this.trim();
  }
  trim() {
    while (this.size > this.limit || this.bytes > this.maxBytes) this.delete(this.entries.keys().next().value);
  }
}

module.exports = { LRU };
