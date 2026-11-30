'use strict';
const path = require('path');
const os = require('os');
const { readConfig } = require('./config');

// Hopdeck options precede the options forwarded to the selected CLI.
function parseProvider(argv, fallback = 'claude') {
  const args = [...argv]; let id = fallback;
  if (args[0] === '--provider') {
    id = args[1]; args.splice(0, 2);
  } else if (args[0] && args[0].startsWith('--provider=')) id = args.shift().slice(11);
  if (!['claude', 'codex'].includes(id)) throw new Error('Usage: hopdeck --provider claude|codex');
  return { id, args };
}

const argv = require.main && /hopdeck\.js$/.test(require.main.filename) ? process.argv.slice(2) : [];
const value = readConfig().value?.defaultProvider;
const preferred = ['claude', 'codex'].includes(value) ? value : null;
const explicit = !!process.env.HOPDECK_PROVIDER || argv[0] === '--provider' || !!argv[0]?.startsWith('--provider=');
const selected = parseProvider(argv, process.env.HOPDECK_PROVIDER || preferred || 'claude');
const isCodex = selected.id === 'codex';
// Child Hopdeck instances (including tmux panes) inherit the selected provider.
process.env.HOPDECK_PROVIDER = selected.id;
module.exports = {
  ...selected, isCodex, parseProvider,
  explicit, preferred,
  label: isCodex ? 'Codex' : 'Claude',
  configFile: path.join(os.homedir(), isCodex ? '.hopdeck-codex.json' : '.hopdeck.json'),
  launchArgs: (session, extra = []) => [...(session ? (isCodex ? ['resume', session.id] : ['--resume', session.id]) : []), ...extra],
};
