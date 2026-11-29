'use strict';
const fs = require('fs');

let microsoft;
function isWSL({ env = process.env, platform = process.platform, readFile = fs.readFileSync } = {}) {
  if (platform !== 'linux') return false;
  if (env.WSL_DISTRO_NAME) return true;
  if (readFile === fs.readFileSync && microsoft !== undefined) return microsoft;
  let detected = false;
  try { detected = /microsoft/i.test(readFile('/proc/sys/kernel/osrelease', 'utf8')); } catch { /* sin procfs */ }
  if (readFile === fs.readFileSync) microsoft = detected;
  return detected;
}

module.exports = { isWSL };
