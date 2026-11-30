'use strict';
const fs = require('fs');
const path = require('path');
const { isWSL } = require('./wsl');
const found = new Map();
function findExecutable(name, { env = process.env, platform = process.platform, stat = fs.statSync, access = fs.accessSync } = {}) {
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const extKey = Object.keys(env).find((k) => k.toLowerCase() === 'pathext') || 'PATHEXT';
  const win = platform === 'win32', paths = win ? path.win32 : path.posix, wsl = isWSL({ env, platform });
  const dirs = (env[pathKey] || '').split(win ? ';' : ':').filter(Boolean);
  const mounted = (dir) => /^\/mnt\/[a-z](?:\/|$)/i.test(path.posix.normalize(dir));
  const key = JSON.stringify([platform, wsl, name, env[pathKey], env[extKey]]);
  const cache = stat === fs.statSync && access === fs.accessSync;
  const valid = (file) => {
    try { if (!stat(file).isFile()) return false; if (!win) access(file, fs.constants.X_OK); return true; }
    catch { return false; }
  };
  const hit = cache && found.get(key);
  if (hit && valid(hit)) return hit;
  if (hit) found.delete(key);
  const exts = win ? (env[extKey] || '.EXE;.CMD;.BAT').split(';').filter(Boolean).map((ext) => ext.toLowerCase()) : [''];
  const search = (dirs, exts) => {
    for (const dir of dirs) for (const ext of exts) {
      const file = paths.join(dir, name + ext);
      if (valid(file)) return file;
    }
    return null;
  };
  const file = wsl ? search(dirs.filter((d) => !mounted(d)), exts) || search(dirs.filter(mounted), exts)
    : search(dirs, exts) || (win ? search(dirs, ['']) : null);
  // A newly installed PATHEXT match must supersede an extensionless fallback.
  if (file && cache && (!win || exts.includes(paths.extname(file).toLowerCase()))) found.set(key, file);
  return file;
}
module.exports = { findExecutable };
