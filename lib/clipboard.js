'use strict';
const cp = require('child_process');
const fs = require('fs');
const { isWSL } = require('./wsl');

const supportsOsc52 = (env) => !!(env.WT_SESSION || env.KITTY_WINDOW_ID || env.WEZTERM_PANE ||
  /^(iTerm.app|WezTerm|ghostty|vscode|tmux)$/.test(env.TERM_PROGRAM || '') ||
  /^(xterm-kitty|xterm-ghostty|alacritty|foot(?:-extra)?|tmux(?:-256color)?)$/.test(env.TERM || ''));

/** Copia al portapapeles. OSC 52 es de mejor esfuerzo y no tiene confirmación. */
async function copyText(t, { platform = process.platform, env = process.env, spawn = cp.spawn, stdout = process.stdout, wsl = isWSL } = {}) {
  if (env.HOPDECK_COPY_LOG) {
    try { fs.appendFileSync(env.HOPDECK_COPY_LOG, JSON.stringify(t) + '\n'); return 'ok'; } catch { return 'failed'; }
  }
  // OSC 52 se envía siempre (sirve también por SSH); solo cuenta como copiado en terminales que se sabe que lo admiten.
  let osc = false;
  if (stdout.isTTY) {
    try { stdout.write(`\x1b]52;c;${Buffer.from(t).toString('base64')}\x07`); osc = supportsOsc52(env); } catch { /* */ }
  }
  const run = (cmd, args, text = t, options = {}) => new Promise((resolve) => {
    const failed = (err) => resolve(err.code === 'ENOENT' ? 'missing' : 'failed');
    try {
      const c = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], ...options });
      c.on('error', failed);
      c.on('exit', (code) => resolve(code === 0 ? 'ok' : 'failed'));
      c.stdin.on('error', () => {}); c.stdin.end(text);
    } catch (err) { failed(err); }
  });
  const outcome = (result) => osc ? 'ok' : result;
  if (platform === 'darwin') return outcome(await run('pbcopy', [], t, { env: { ...env, LC_ALL: '', LC_CTYPE: 'UTF-8' } }));
  if (platform === 'win32') return outcome(await run('powershell', ['-NoProfile', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']));
  if (wsl({ platform, env })) return outcome(await run('clip.exe', [], Buffer.from('\uFEFF' + t, 'utf16le')));
  if (env.WAYLAND_DISPLAY) {
    const result = await run('wl-copy', []);
    if (result !== 'missing') return outcome(result);
  }
  const result = await run('xclip', ['-selection', 'clipboard']);
  return outcome(result === 'missing' ? await run('xsel', ['--clipboard', '--input']) : result);
}

module.exports = { copyText };
