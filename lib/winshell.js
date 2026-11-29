'use strict';

const escapeCmd = (s) => s.replace(/[()\[\]%!^"<>&|;, *?]/g, '^$&');
function cmdLine(bin, args) {
  // cmd /s quita las comillas exteriores. El escapado del nombre conserva la ruta
  // como una unidad; %* en los shims .cmd añade una segunda pasada para los argumentos.
  const batch = /\.cmd$/i.test(bin);
  if (/["\r\n\0]/.test(bin) || args.some((arg) => /[\r\n\0]/.test(arg))) {
    throw Object.assign(new Error('Invalid Windows command line'), { code: 'HOPDECK_CMD_LINE' });
  }
  const quoted = args.map((arg) => {
    const value = '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
    const escaped = escapeCmd(value);
    return batch ? escapeCmd(escaped) : escaped;
  });
  // Las comillas protegen los espacios, pero cmd expande % y ! dentro de ellas.
  const command = /[%!]/.test(bin) ? escapeCmd(bin) : '"' + bin + '"';
  return [command, ...quoted].join(' ');
}

module.exports = { cmdLine };
