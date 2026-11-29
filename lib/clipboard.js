'use strict';
const cp = require('child_process');
const fs = require('fs');
const { isWSL } = require('./wsl');

/** Copia al portapapeles con OSC 52 y el comando del sistema. */
function copyText(t, { platform = process.platform, env = process.env, spawn = cp.spawn, stdout = process.stdout } = {}) {
  if (env.HOPDECK_COPY_LOG) { try { fs.appendFileSync(env.HOPDECK_COPY_LOG, JSON.stringify(t) + '\n'); } catch { /* */ } return; }
  try { stdout.write(`\x1b]52;c;${Buffer.from(t).toString('base64')}\x07`); } catch { /* */ }
  const run = (cmd, args, text = t) => { try { const c = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] }); c.on('error', () => {}); c.stdin.on('error', () => {}); c.stdin.end(text); } catch { /* */ } };
  if (platform === 'darwin') run('pbcopy', []);
  else if (platform === 'win32') run('powershell', ['-NoProfile', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']);
  else if (isWSL({ platform, env })) run('clip.exe', [], Buffer.from('\uFEFF' + t, 'utf16le'));
  else if (env.WAYLAND_DISPLAY) run('wl-copy', []);
  else run('xclip', ['-selection', 'clipboard']);
}

module.exports = { copyText };
