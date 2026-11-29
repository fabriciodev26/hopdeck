'use strict';
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

function writeJsonAtomic(file, value, { mode = 0o600, space, rename = fs.renameSync, platform = process.platform } = {}) {
  const json = JSON.stringify(value, null, space);
  writeAtomic(file, json, mode, rename, platform);
  return Buffer.byteLength(json);
}

function writeAtomic(file, data, mode, rename = fs.renameSync, platform = process.platform) {
  const temp = `${file}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`;
  const fd = fs.openSync(temp, 'wx', mode);
  try {
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { rename(temp, file); break; }
      catch (error) {
        if (platform !== 'win32' || attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
      }
    }
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* */ }
    throw error;
  }
}

function readJsonSafe(file, onCorrupt) {
  let raw;
  try { raw = fs.readFileSync(file); }
  catch (error) { return { value: undefined, status: error.code === 'ENOENT' ? 'missing' : 'corrupt' }; }
  try { return { value: JSON.parse(raw), status: 'ok' }; }
  catch { onCorrupt?.(raw); return { value: undefined, status: 'corrupt' }; }
}

function backupCorrupt(file, bad) {
  const prefix = path.basename(file) + '.corrupt-', dir = path.dirname(file);
  const backups = () => fs.readdirSync(dir).filter((name) => name.startsWith(prefix) && /^\d{13}(?:-[a-f0-9]+)?$/.test(name.slice(prefix.length))).sort().reverse();
  const previous = backups();
  const existing = previous.some((name) => {
    try { return fs.readFileSync(path.join(dir, name)).equals(bad); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
  });
  if (!existing) {
    // Publish the backup atomically as well, so a partial copy never counts as a backup.
    const timestamp = Math.max(Date.now(), Number(previous[0]?.slice(prefix.length, prefix.length + 13) || 0) + 1);
    const dest = `${file}.corrupt-${timestamp}-${randomBytes(6).toString('hex')}`;
    writeAtomic(dest, bad, 0o600);
  }
  for (const name of backups().slice(3)) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

module.exports = { writeJsonAtomic, readJsonSafe, backupCorrupt };
