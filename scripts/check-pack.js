'use strict';

const fs = require('node:fs');
const path = require('node:path');

const [pack] = JSON.parse(fs.readFileSync(process.argv[2] ?? 'pack.json', 'utf8'));
const packed = new Set(pack.files.map(({ path }) => path));
const libModules = fs.readdirSync(path.join(__dirname, '..', 'lib'), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
  .map((entry) => `lib/${entry.name}`);
const required = ['bin/hopdeck.js', 'package.json', 'LICENSE', 'README.md', ...libModules];
const missing = required.filter((file) => !packed.has(file));

if (missing.length) {
  for (const file of missing) console.error(`Falta en el paquete: ${file}`);
  process.exitCode = 1;
} else {
  console.log(`${packed.size} archivos en el paquete, incluidos ${libModules.length} módulos de lib/`);
}
