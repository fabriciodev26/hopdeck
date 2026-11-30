'use strict';
const os = require('os');
const path = require('path');
const { readJsonSafe } = require('./atomic');

const CONFIG_FILE = process.env.HOPDECK_CONFIG || path.join(os.homedir(), '.hopdeck.json');

function memoizeConfig(read = readJsonSafe) {
  const files = new Map();
  return (file = CONFIG_FILE, onCorrupt) => {
    if (!files.has(file)) {
      let raw;
      const result = read(file, (bytes) => { raw = bytes; });
      files.set(file, { result, raw });
    }
    const { result, raw } = files.get(file);
    if (raw !== undefined) onCorrupt?.(raw);
    return result;
  };
}

module.exports = { CONFIG_FILE, readConfig: memoizeConfig(), memoizeConfig };
