'use strict';
const { createHash } = require('crypto');
const path = require('path');

const escapeTmux = (value) => value.replace(/#/g, '##');
function parseTmuxVersion(output) {
  const match = /^tmux\s+(?:next-)?(\d+)\.(\d+)/.exec(output.trim());
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}
function canUseTmux(env, tmuxVersion) {
  return (tmuxVersion?.major > 3 || (tmuxVersion?.major === 3 && tmuxVersion.minor >= 1)) && !env.TMUX && !env.HOPDECK_NOTMUX && !env.HOPDECK_EMBED;
}
// tmux con HOPDECK_TMUX; si no, el terminal embebido; tmux también es la alternativa cuando no hay node-pty.
function tmuxMode({ env, tmuxVersion, deps }) {
  const tmuxOk = canUseTmux(env, tmuxVersion);
  if (env.HOPDECK_TMUX && tmuxOk) return 'tmux';
  if (deps && !env.HOPDECK_NOEMBED) return 'embedded';
  return tmuxOk ? 'tmux' : 'full';
}
const tmuxSession = (id, configDir) => 'hopdeck-' + id + '-' + createHash('sha1').update(path.resolve(configDir)).digest('hex').slice(0, 8);

module.exports = { escapeTmux, parseTmuxVersion, canUseTmux, tmuxMode, tmuxSession };
