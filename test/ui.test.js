'use strict';
// Pruebas de interfaz en un PTY real: selector de carpetas, cajas de texto con cursor, hover, rueda del ratón y chats nuevos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmp, makeFixture, makePNG, launchHub, cleanHopdeckEnv } = require('./helpers');

let available = true;
try { require('@lydell/node-pty'); require('@xterm/headless'); } catch { available = false; }
const opts = { skip: !available && 'node-pty/xterm no disponibles', timeout: 90000 };

const alpha = (extra = {}) => ({ name: 'alpha', sessions: [
  { id: 'e1', first: 'primer mensaje de alfa', ai: 'Sesión uno', ageH: 1, ...extra },
  { id: 'e2', first: 'otro mensaje', ai: 'Sesión dos', ageH: 2 },
] });

test('selector de carpetas: navegar, ocultas, filtro, cursor al escribir y crear carpeta nueva', opts, async () => {
  const root = tmp('hopdeck-ui-fb-'); const home = path.join(root, 'home');
  for (const d of ['Documentos', 'Proyectos/uno', 'Proyectos/dos', '.oculta']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, home, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/alpha/, 'lista de proyectos');
    h.write('o');
    await h.waitFor(/Elegir carpeta/, 'selector abierto');
    await h.waitFor(/Documentos/, 'carpetas de ~');
    await h.waitFor(/Proyectos/, 'termina de dibujar las carpetas de ~');
    assert.doesNotMatch(h.screen(), /\.oculta/, 'las carpetas ocultas no se muestran');
    h.write('.'); await h.waitFor(/\.oculta/, 'con "." se muestran las ocultas');
    h.write('.'); await h.waitGone(/\.oculta/, 'otro "." las oculta');

    h.write('/'); h.write('proy');
    await h.waitFor(/ \/ proy▏/, 'caja de filtro');
    await h.waitGone(/Documentos/, 'el filtro deja solo lo que coincide');
    h.write('\r');                                    // termina de escribir el filtro
    h.write('\r');                                    // entra a Proyectos
    await h.waitFor(/~\\Proyectos|~\/Proyectos/, 'ruta actual: ~/Proyectos');
    await h.waitFor(/uno/, 'subcarpetas'); assert.match(h.screen(), /dos/);

    h.write('n'); h.write('abde');                    // cursor: ←← y escribir en medio
    await h.waitFor(/abde▏/, 'texto escrito');
    h.write('\x1b[D\x1b[D'); h.write('c');
    await h.waitFor(/abc▏de/, 'las flechas mueven el cursor al escribir el nombre');
    for (let i = 0; i < 5; i++) h.write('\x7f');
    h.write('\x1b[F'); for (let i = 0; i < 5; i++) h.write('\x7f');
    h.write('nuevo\r');
    await h.waitFor(/otra vez para crear/, 'pide confirmar antes de crear');
    assert.ok(!fs.existsSync(path.join(home, 'Proyectos', 'nuevo')), 'todavía no se creó');
    h.write('\r');
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto en la carpeta nueva');
    assert.ok(fs.existsSync(path.join(home, 'Proyectos', 'nuevo')), 'la carpeta se creó');
    await h.waitFor(/nuevo › /, 'cabecera con el proyecto nuevo');

    // el chat nuevo (aún sin historial) aparece en la lista, bajo su proyecto
    h.write('\x1bOP');
    await h.waitFor(/● Nueva conversac/, 'el chat vivo aparece en la lista');
    assert.match(h.screen(), /nuevo/);
    h.write('q');
  } finally { await h.close(); }
});

test('buscadores con cursor: / y Ctrl+P aceptan flechas, Inicio/Fin y Supr', opts, async () => {
  const root = tmp('hopdeck-ui-search-');
  const fx = makeFixture(root, [alpha(), { name: 'beta', sessions: [{ id: 'b1', first: 'hola beta', ai: 'Cosa beta', ageH: 3 }] }]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/alpha/, 'lista');
    h.write('/'); h.write('apha');
    h.write('\x1b[D\x1b[D\x1b[D'); h.write('l');      // a|pha → al|pha
    await h.waitFor(/⌕ al▏pha/, 'cursor en medio del texto de búsqueda (arriba, en el lugar del título)');
    assert.doesNotMatch(h.screen(), /beta/, 'el filtro "alpha" oculta beta');
    h.write('\x1b'); await h.waitGone(/⌕ al/, 'Esc limpia la búsqueda');

    h.write('\x10');                                  // Ctrl+P
    await h.waitFor(/saltar a cualquier conversación/, 'salto rápido');
    h.write('xyz'); h.write('\x1b[H'); h.write('b');
    await h.waitFor(/⌕ ▏?b▏?xyz|⌕ b▏xyz/, 'Inicio mueve el cursor al principio');
    h.write('\x1b[3~'); h.write('\x1b[3~'); h.write('\x1b[3~');
    await h.waitFor(/⌕ b▏ /, 'Supr borra hacia la derecha');
    h.write('\x1b[15~');                              // F5 en medio: una tecla desconocida no mete basura
    assert.doesNotMatch(h.screen(), /\[15~/);
    h.write('\x1b');
  } finally { await h.close(); }
});

test('hover: pasar el cursor por la lista previsualiza la conversación y por [Image #N] muestra la imagen', opts, async () => {
  const root = tmp('hopdeck-ui-hover-');
  const png = makePNG(16, 8, (x, y) => [x * 15, y * 30, 200, 255]).toString('base64');
  const fx = makeFixture(root, [alpha({ first: '[Image #1] mira esta imagen', image: png })]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: 'aquí va [Image #1] y [Image #7]' } });
  try {
    await h.waitFor(/Sesión dos/, 'lista con las sesiones');
    const dos = h.find('Sesión dos'), uno = h.find('Sesión uno');
    h.mouse(35, 5, dos.y);
    await h.waitFor(/otro mensaje/, 'hover sobre "Sesión dos" → vista previa');
    h.mouse(35, 5, uno.y);
    await h.waitFor(/mira esta imagen/, 'hover sobre "Sesión uno" → su vista previa');
    assert.doesNotMatch(h.screen(), /otro mensaje/);

    h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');  // clic: abre el chat
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto');
    await h.waitFor(/\[Image #1\] y/, 'texto con la marca de imagen en el chat');
    const m1 = h.find('[Image #1]'); assert.ok(m1);
    h.mouse(35, m1.x + 3, m1.y);
    await h.waitFor(/╭─ \[Image #1\] ─*╮/, 'hover sobre [Image #1] abre un cuadro con la imagen');
    await h.waitFor(/clic: abrir en grande/, 'el cuadro avisa de que un clic la abre en grande');
    await h.waitFor(/▀/, 'la imagen se dibuja con medios bloques (primero el cuadro muestra un marcador mientras se decodifica)');
    assert.match(h.screen(), /FAKE CLAUDE/, 'el cuadro es flotante: el chat sigue visible alrededor');
    assert.match(h.screen(), /aquí va \[Image #1\]/, 'la línea de la marca no se tapa');
    const caja = h.lines().filter((l) => /[╭│╰]/.test(l.slice(37)));
    assert.ok(caja.length >= 3 && caja.length <= 20, 'el cuadro es pequeño (no ocupa todo el panel)');
    h.mouse(35, 3, 5);                                // el cursor sale de la marca
    await h.waitGone(/╭─ \[Image #1\]/, 'el cuadro desaparece al apartar el cursor');
    await h.waitFor(/FAKE CLAUDE/, 'vuelve el chat');

    const m7 = h.find('[Image #7]'); assert.ok(m7);
    h.mouse(35, m7.x + 3, m7.y);                      // una imagen que no está en el historial
    await h.waitFor(/no está en el historial/, 'aviso para una imagen que no existe aún');
    h.write('q');
  } finally { await h.close(); }
});

for (const [mode, wheelUp, wheelDown] of [['mouse', 'WHEEL-UP', 'WHEEL-DOWN'], ['alt', 'ARROW-UP', 'ARROW-DOWN']]) {
  // ConPTY (Windows) no deja pasar los avisos de "captura de ratón" (DECSET 1000) del hijo, así que ese modo solo se prueba en Linux/macOS.
  const skip = opts.skip || (mode === 'mouse' && process.platform === 'win32' && 'ConPTY filtra DECSET 1000');
  test(`rueda del ratón sobre el chat: Claude en modo "${mode}" la recibe`, { ...opts, skip }, async () => {
    const root = tmp('hopdeck-ui-wheel-');
    const fx = makeFixture(root, [alpha()]);
    const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_MODE: mode } });
    try {
      await h.waitFor(/Sesión dos/, 'lista');
      h.write('\x10'); await h.waitFor(/⌕/, 'salto rápido'); h.write('dos'); await h.waitFor(/Sesión dos/, 'resultado'); h.write('\r');
      await h.waitFor(mode === 'alt' ? /ALT SCREEN/ : /FAKE CLAUDE/, 'chat abierto');
      await h.sleep(300);
      h.mouse(64, 70, 10); await h.waitFor(new RegExp(wheelUp), 'rueda arriba llega al chat');
      h.mouse(65, 70, 10); await h.waitFor(new RegExp(wheelDown), 'rueda abajo llega al chat');
      h.write('\x1bOP'); await h.sleep(200);          // F1 y salir
      h.write('c');
    } finally { await h.close(); }
  });
}

test('scroll del historial del chat: la rueda lo recorre y la barra muestra la posición', opts, async () => {
  const root = tmp('hopdeck-ui-scroll-');
  const fx = makeFixture(root, [alpha()]);
  const lines = Array.from({ length: 80 }, (_, i) => `linea-${String(i).padStart(2, '0')}`).join('\\r\\n');
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: lines.replace(/\\r\\n/g, '\r\n') } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    h.write('\x10'); await h.waitFor(/⌕/, 'salto rápido'); h.write('dos'); await h.waitFor(/Sesión dos/, 'resultado'); h.write('\r');
    await h.waitFor(/linea-79/, 'el chat llegó al final');
    for (let i = 0; i < 4; i++) { h.mouse(64, 70, 10); await h.sleep(60); }
    await h.waitFor(/↑ \d+ líneas \(\d+%\)/, 'indicador de posición al hacer scroll');
    h.write('\x1b[F');                                // End: vuelve al final
    await h.waitGone(/↑ \d+ líneas/, 'End vuelve al final');
    h.write('\x1bOP'); await h.sleep(200); h.write('c');
  } finally { await h.close(); }
});

test('primer arranque: pregunta si `claude` debe abrir Hopdeck, recuerda "No" y no toca el perfil', opts, async () => {
  const root = tmp('hopdeck-ui-offer-'); const fx = makeFixture(root, [alpha()]);
  const cfgFile = path.join(root, 'cfg.json');
  // HOPDECK_PROFILES fija un perfil de shell de prueba: así la prueba no depende de si TU perfil ya tiene el atajo instalado
  const env = { HOPDECK_NOPROMPT: '', CI: '', HOPDECK_PROFILES: path.join(root, 'perfil-de-prueba.sh') };
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env });
  try {
    await h.waitFor(/Bienvenido a Hopdeck/, 'bienvenida del primer arranque');
    await h.waitFor(/Enter para empezar/, 'permite leer la bienvenida antes de continuar');
    assert.match(h.screen(), /hopdeck --provider codex/);
    assert.ok(!fs.existsSync(cfgFile), 'no guarda la bienvenida antes de continuar');
    h.write('\r');
    await h.waitFor(/Qué quieres usar con Hopdeck/, 'elección del proveedor');
    h.write('1');
    await h.waitFor(/abrir Hopdeck escribiendo claude/, 'pregunta del primer arranque', 40000);
    assert.match(h.screen(), /\[Enter\] Sí/, 'muestra las opciones');
    assert.match(h.screen(), /copia de seguridad/, 'avisa de la copia de seguridad');
    assert.match(h.screen(), /Hopdeck se abre igualmente/, 'aclara que responder que no no impide abrir Hopdeck');
    h.write('n');
    await h.waitFor(/Sesión dos/, 'después de responder se abre la lista');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    assert.equal(cfg.shortcutAsked, true, 'queda guardado que ya se preguntó');
    assert.equal(cfg.welcomeSeen, true, 'queda guardado que ya se leyó la bienvenida');
    assert.equal(cfg.defaultProvider, 'claude', 'recuerda el proveedor elegido');
    h.write('q');
    // al salir se ve la pantalla normal de la terminal: la pregunta ya no debe seguir escrita (parecía pendiente) y hay un resumen de una línea
    await h.waitFor(/Atajo no instalado/, 'resumen de la respuesta en la pantalla normal', 15000);
    assert.doesNotMatch(h.screen(), /¿Quieres poder abrir|\[Enter\] Sí/, 'la pregunta se borró de la pantalla');
    assert.ok(!fs.existsSync(path.join(root, 'perfil-de-prueba.sh')), 'responder que no no escribe en ningún perfil');
  } finally { await h.close(); }
  const again = launchHub({ root, fx, cwd: fx.cwds.alpha, env });
  try {
    await again.waitFor(/Sesión dos/, 'el siguiente arranque entra directamente al selector');
    assert.doesNotMatch(again.screen(), /Bienvenido a Hopdeck|Enter para empezar|abrir Hopdeck escribiendo|Qué quieres usar/);
  } finally { await again.close(); }
});

function setupFixture(root, id) {
  const fx = makeFixture(root, [alpha()]), home = path.join(root, 'home'); fs.mkdirSync(home);
  const threads = path.join(root, 'threads.json');
  fs.writeFileSync(threads, JSON.stringify([{ id: 'e1', name: 'Sesión uno', cwd: fx.cwds.alpha, updatedAt: Date.now() / 1000, source: 'cli', originator: 'codex_cli_rs' }]));
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  return { root, fx, home, cwd: fx.cwds.alpha, args: ['--provider', id], env: {
    HOPDECK_PROVIDER: id, HOPDECK_NOPROMPT: '', CI: '', CODEX_INSTALL_DIR: '', LOCALAPPDATA: path.join(home, 'local'),
    [pathKey]: path.join(root, 'bin'), HOPDECK_PROFILES: path.join(root, 'profile.sh'), HOPDECK_FAKE_THREADS: threads,
    NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, 'fixtures', 'fake-provider-setup.js')),
    FAKE_SETUP_ROOT: root, FAKE_SETUP_LOG: path.join(root, 'setup.log'),
  } };
}

for (const id of ['claude', 'codex']) test('asistente de instalación: ' + id + ' ausente, instalar, iniciar sesión y abrir un chat', opts, async () => {
  const root = tmp('hopdeck-ui-setup-'), options = setupFixture(root, id);
  const h = launchHub({ ...options, fakeProvider: false });
  try {
    await h.waitFor(/Enter para empezar/, 'bienvenida'); h.write('\r');
    await h.waitFor(/Instalar ahora/, 'ofrece instalar la CLI que falta');
    assert.match(h.screen(), id === 'claude' ? /https:\/\/claude.ai\/install/ : /https:\/\/chatgpt.com\/codex\/install/);
    h.write('\r');
    await h.waitFor(/\[m\].*tarde/, 'ofrece iniciar sesión después de instalar'); h.write('\r');
    await h.waitFor(/abrir Hopdeck escribiendo/, 'atajos después del inicio de sesión'); h.write('n');
    await h.waitFor(/Sesión uno/, 'el proyecto está disponible');
    const events = fs.readFileSync(options.env.FAKE_SETUP_LOG, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.map((e) => e.action), ['install', 'status', 'login']);
    assert.equal(events[0].id, id);
    assert.deepEqual(events[2].args, id === 'claude' ? ['auth', 'login'] : ['login']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'cfg.json'), 'utf8')).providerLoginPending, false);
    const row = h.find('Sesión uno'); h.mouse(0, 5, row.y); h.mouse(0, 5, row.y, 'm');
    await h.waitFor(id === 'claude' ? /FAKE CLAUDE/ : /FAKE CODEX/, 'la instalación continúa hasta el chat');
    h.write('prueba de instalación\r'); await h.waitFor(/eco: prueba de instalación/, 'el chat acepta entrada');
  } finally { await h.close(); }
});

test('asistente de instalación: cancelar no instala y una CLI borrada se puede recuperar desde el proyecto', opts, async () => {
  const root = tmp('hopdeck-ui-recover-'), options = setupFixture(root, 'claude');
  fs.writeFileSync(path.join(root, 'cfg.json'), JSON.stringify({ welcomeSeen: true, shortcutAsked: true }));
  const cancelled = launchHub({ ...options, fakeProvider: false });
  try {
    await cancelled.waitFor(/Instalar ahora/, 'proveedor ausente'); cancelled.write('\x1b');
    await cancelled.waitFor(/cancelada/i, 'confirma la cancelación');
    assert.ok(!fs.existsSync(options.env.FAKE_SETUP_LOG));
  } finally { await cancelled.close(); }
  const h = launchHub(options);
  try {
    await h.waitFor(/Sesión uno/, 'proyecto con CLI disponible');
    fs.unlinkSync(path.join(root, 'bin', process.platform === 'win32' ? 'claude.cmd' : 'claude'));
    const row = h.find('Sesión uno'); h.mouse(0, 5, row.y); h.mouse(0, 5, row.y, 'm');
    await h.waitFor(/Instalar ahora/, 'detecta que la CLI desapareció'); h.write('\r');
    await h.waitFor(/\[m\].*tarde/, 'autenticación tras recuperar la CLI'); h.write('\r');
    await h.waitFor(/FAKE CLAUDE/, 'abre el chat solicitado antes de la recuperación');
  } finally { await h.close(); }
});

test('primer arranque: elegir Codex no repite la bienvenida y bare hopdeck recuerda la elección', opts, async () => {
  const root = tmp('hopdeck-ui-default-'), options = setupFixture(root, 'codex');
  options.args = []; options.env.HOPDECK_PROVIDER = '';
  // Create both CLI shims; the helper defaults to Claude on a bare invocation.
  const prime = launchHub({ ...options, env: { ...options.env, HOPDECK_PROVIDER: 'codex', HOPDECK_NOPROMPT: '1' } });
  await prime.close();
  const cancelled = launchHub(options);
  try {
    await cancelled.waitFor(/Enter para empezar/, 'bienvenida inicial'); cancelled.write('\r');
    await cancelled.waitFor(/Qué quieres usar con Hopdeck/, 'permite cancelar la elección'); cancelled.write('\x1b');
    for (let i = 0; i < 100 && !cancelled.exited; i++) await cancelled.sleep(60);
    assert.equal(cancelled.exited, true);
    assert.ok(!JSON.parse(fs.readFileSync(path.join(root, 'cfg.json'), 'utf8')).defaultProvider);
  } finally { await cancelled.close(); }
  const h = launchHub(options);
  try {
    await h.waitFor(/Qué quieres usar con Hopdeck/, 'elección inicial'); h.write('2');
    await h.waitFor(/abrir Hopdeck escribiendo/, 'continúa en Codex sin repetir la bienvenida'); h.write('n');
    await h.waitFor(/Sesión uno/, 'historial de Codex');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'cfg.json'), 'utf8')).defaultProvider, 'codex');
  } finally { await h.close(); }
  const again = launchHub(options);
  try {
    await again.waitFor(/Sesión uno/, 'recuerda Codex al volver a abrir');
    assert.doesNotMatch(again.screen(), /Qué quieres usar|Enter para empezar|Instalar ahora/);
    const row = again.find('Sesión uno'); again.mouse(0, 5, row.y); again.mouse(0, 5, row.y, 'm');
    await again.waitFor(/FAKE CODEX/, 'abre la CLI elegida');
  } finally { await again.close(); }
});

// ───────────── modo tmux: el ratón de la lista ─────────────
const cp = require('child_process');
const tmuxOk = (() => { try { return cp.spawnSync('tmux', ['-V'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();
test('modo tmux: la rueda mueve la lista y un clic abre la conversación', { ...opts, skip: opts.skip || (process.platform === 'win32' && 'tmux no existe en Windows') || (!tmuxOk && 'tmux no está instalado') }, async () => {
  const root = tmp('hopdeck-ui-tmux-'); const fx = makeFixture(root, [alpha()]);
  // sockets de tmux aislados (no tocan una sesión tuya abierta) y en una ruta corta: en macOS el socket admite ~104 caracteres
  const tmuxDir = fs.mkdtempSync(path.join('/tmp', 'hdt-'));
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { HOPDECK_EMBED: '', HOPDECK_TMUX: '1', TMUX_TMPDIR: tmuxDir } });
  const marked = () => (h.lines().find((l) => l.includes('▌')) || '').slice(0, 40);
  try {
    await h.waitFor(/Sesión dos/, 'la lista en modo tmux', 40000);
    assert.match(marked(), /alpha/, 'al empezar está marcado el proyecto');
    const dos = h.find('Sesión dos'), uno = h.find('Sesión uno');
    h.mouse(65, 6, dos.y);                            // rueda abajo sobre la lista
    for (let i = 0; i < 100 && !/Sesión dos/.test(marked()); i++) await h.sleep(50);
    assert.match(marked(), /Sesión dos/, 'la rueda baja la selección tres filas');
    h.mouse(0, 6, uno.y); h.mouse(0, 6, uno.y, 'm');  // clic en "Sesión uno"
    await h.waitFor(/FAKE CLAUDE/, 'el clic abre la conversación en el panel derecho', 20000);
  } finally {
    cp.spawnSync('tmux', ['-L', 'hopdeck', 'kill-server'], { stdio: 'ignore', env: { ...process.env, TMUX_TMPDIR: tmuxDir } });
    await h.close();
    fs.rmSync(tmuxDir, { recursive: true, force: true });
  }
});

// ───────────── desinstalar: la pregunta en una terminal real ─────────────
test('hopdeck uninstall en una terminal: pregunta, Enter cancela sin tocar nada y "s" desinstala', opts, async () => {
  const ptyMod = require('@lydell/node-pty');
  const root = tmp('hopdeck-ui-un-'); const perfil = path.join(root, 'perfil.sh'), cfg = path.join(root, 'cfg.json'), cache = path.join(root, 'cache.json');
  const crear = () => { fs.writeFileSync(perfil, 'export A=1\n# >>> hopdeck >>>\nclaude() { :; }\n# <<< hopdeck <<<\n'); fs.writeFileSync(cfg, '{"pinned":["/x"]}'); fs.writeFileSync(cache, '{"v":2,"files":{}}'); };
  const env = { ...cleanHopdeckEnv(), HOPDECK_CONFIG: cfg, HOPDECK_CACHE: cache, HOPDECK_PROFILES: perfil, HOPDECK_LANG: 'es', HOPDECK_NOPROMPT: '1', HOPDECK_NO_NPM: '1', COLORTERM: 'truecolor' };
  const strip = (x) => x.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
  const ejecutar = (respuesta) => new Promise((resolve) => {
    const p = ptyMod.spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'hopdeck.js'), 'uninstall'], { name: 'xterm-256color', cols: 110, rows: 30, cwd: root, env });
    let out = '', enviada = false;
    p.onData((d) => { out += d; if (!enviada && /\[s\] Sí, desinstalar/.test(strip(out))) { enviada = true; setTimeout(() => { try { p.write(respuesta); } catch { /* */ } }, 100); } });
    p.onExit(() => resolve(strip(out)));
    setTimeout(() => { try { p.kill(); } catch { /* */ } resolve('TIEMPO AGOTADO\n' + strip(out)); }, 25000);
  });

  crear();
  const cancelado = await ejecutar('\r');                         // Enter = no
  assert.match(cancelado, /¿Desinstalar Hopdeck por completo\?/, 'hace la pregunta');
  assert.match(cancelado, /Se quitará el atajo/, 'explica qué se quita');
  assert.match(cancelado, /Cancelado: no se ha quitado nada/, 'Enter cancela');
  assert.ok(fs.readFileSync(perfil, 'utf8').includes('>>> hopdeck >>>') && fs.existsSync(cfg) && fs.existsSync(cache), 'y no toca nada');

  const hecho = await ejecutar('s');                              // s = sí
  assert.match(hecho, /Atajo quitado/); assert.match(hecho, /Preferencias y caché borradas/); assert.match(hecho, /Hopdeck se ha desinstalado/);
  assert.ok(!fs.readFileSync(perfil, 'utf8').includes('>>> hopdeck >>>'), 'quita el atajo');
  assert.ok(fs.readFileSync(perfil, 'utf8').startsWith('export A=1'), 'sin tocar el resto del perfil');
  assert.ok(!fs.existsSync(cfg) && !fs.existsSync(cache), 'y borra las preferencias y la caché');
});

// ───────────── clic en [Image #N]: abrir la imagen en grande ─────────────
test('clic en [Image #N] abre la imagen en el visor; arrastrar o hacer clic en otro texto no abre nada', opts, async () => {
  const root = tmp('hopdeck-ui-click-'); const log = path.join(root, 'abiertos.log');
  const png = makePNG(16, 8, (x, y) => [x * 15, y * 30, 200, 255]).toString('base64');
  const fx = makeFixture(root, [alpha({ first: '[Image #1] mira esta imagen', image: png })]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: 'aquí va [Image #1] y fin', HOPDECK_OPEN_LOG: log } });
  const abiertos = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    await h.waitFor(/aquí va \[Image #1\]/, 'chat con la marca', 20000);
    const m = h.find('[Image #1]', 40);
    const dentro = (dx) => m.x + dx;

    // una selección arrastrada sobre la marca copia texto, no abre la imagen
    h.mouse(0, dentro(0), m.y); h.mouse(32, dentro(6), m.y); h.mouse(0, dentro(6), m.y, 'm');
    await h.sleep(700); assert.equal(abiertos().length, 0, 'arrastrar no abre nada');
    // un clic en texto que no es una marca tampoco
    const otro = h.find('FAKE CLAUDE'); h.mouse(0, otro.x + 2, otro.y); h.mouse(0, otro.x + 2, otro.y, 'm');
    await h.sleep(700); assert.equal(abiertos().length, 0, 'clic en otro texto no abre nada');

    // un clic sobre la marca abre la imagen, a su tamaño real
    h.mouse(0, dentro(3), m.y); h.mouse(0, dentro(3), m.y, 'm');
    for (let i = 0; i < 100 && !abiertos().length; i++) await h.sleep(50);
    assert.equal(abiertos().length, 1, 'el clic sobre [Image #1] abre la imagen');
    const f = abiertos()[0];
    assert.match(f, /imagen-1\.png$/, 'con extensión de imagen');
    assert.ok(fs.existsSync(f) && fs.readFileSync(f).subarray(1, 4).toString() === 'PNG', 'es la imagen original, no una vista reducida');
    await h.waitFor(/\[Image #1\] abierta en el visor/, 'aviso en la barra');
  } finally { await h.close(); }
});

for (const provider of ['claude', 'codex']) test(`enlaces en ${provider}: clic abre la URL completa y arrastrar solo selecciona`, opts, async () => {
  const root = tmp('hopdeck-ui-links-'), log = path.join(root, 'opened.log');
  const fx = makeFixture(root, [alpha()]), threads = path.join(root, 'threads.json');
  fs.writeFileSync(threads, JSON.stringify([{ id: 'link-session', name: 'Sesión uno', preview: 'links', cwd: fx.cwds.alpha, updatedAt: 1700000000, source: 'cli', originator: 'codex_cli_rs' }]));
  const first = 'https://example.com/?a=1&b=2#section', wrapped = 'https://example.com/' + 'long-path/'.repeat(12) + '?tail=ok';
  const hidden = 'https://github.com/fabriciodev26/hopdeck/compare/main...codex/provider-setup?expand=1';
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { HOPDECK_PROVIDER: provider, HOPDECK_FAKE_THREADS: threads, HOPDECK_OPEN_LOG: log,
    FAKE_PRINT: `visita ${first}\r\n${wrapped}\r\nfile:///tmp/example javascript:alert(1)\r\n\x1b]8;;${hidden}\x1b\\\x1b[4mRevisar los cambios y crear el PR\x1b[24m\x1b]8;;\x1b\\` }, args: ['--provider', provider] });
  const opened = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  try {
    await h.waitFor(/alpha/, 'project list');
    h.write('\x10'); await h.waitFor(/⌕/, 'quick switch'); h.write('uno'); await h.waitFor(/Sesión uno/, 'match'); h.write('\r');
    await h.waitFor(/file:\/\/\/tmp\/example/, 'URLs in the chat');
    const url = h.find('https://example.com/?', 35); assert.ok(url);
    h.mouse(0, url.x + 5, url.y); h.mouse(32, url.x + 10, url.y); h.mouse(32, url.x + 5, url.y); h.mouse(0, url.x + 5, url.y, 'm');
    await h.waitFor(/copiar/, 'drag keeps a selection'); assert.equal(opened().length, 0, 'dragging back to the start is not a click');
    const unsafe = h.find('file:///tmp/example', 35); assert.ok(unsafe);
    h.mouse(0, unsafe.x + 5, unsafe.y); h.mouse(0, unsafe.x + 5, unsafe.y, 'm');
    const script = h.find('javascript:alert', 35); assert.ok(script);
    h.mouse(0, script.x + 5, script.y); h.mouse(0, script.x + 5, script.y, 'm');
    h.mouse(0, url.x + 5, url.y); h.mouse(0, url.x + 5, url.y, 'm');
    await h.waitFor(/Enlace abierto/, 'first URL opens'); assert.deepEqual(opened(), [first]);
    const tail = h.find('?tail=', 35); assert.ok(tail);
    h.mouse(0, tail.x + 2, tail.y); h.mouse(0, tail.x + 2, tail.y, 'm');
    for (let i = 0; i < 100 && opened().length < 2; i++) await h.sleep(50);
    assert.deepEqual(opened(), [first, wrapped], 'wrapped URL opens once with its query intact');
    const label = h.find('Revisar los cambios', 35); assert.ok(label);
    h.mouse(0, label.x + 2, label.y); h.mouse(32, label.x + 7, label.y); h.mouse(0, label.x + 7, label.y, 'm');
    await h.waitFor(/copiar/, 'dragging a labelled link still selects text');
    assert.deepEqual(opened(), [first, wrapped]);
    h.mouse(0, label.x + 2, label.y); h.mouse(0, label.x + 2, label.y, 'm');
    for (let i = 0; i < 100 && opened().length < 3; i++) await h.sleep(50);
    assert.deepEqual(opened(), [first, wrapped, hidden], 'clicking a label opens its OSC 8 destination');
  } finally { await h.close(); }
});

// ───────────── imágenes reales (Sixel) en el hover ─────────────
const sixelFixture = () => {
  const root = tmp('hopdeck-ui-sixel-');
  const png = makePNG(80, 40, (x, y) => [x * 3, y * 6, 120, 255]).toString('base64');
  const fx = makeFixture(root, [alpha({ first: '[Image #1] mira esta imagen', image: png })]);
  const lineas = ['M [Image #1] marca', 'a'.repeat(70), 'b'.repeat(70), 'c'.repeat(70), 'd'.repeat(70), 'e'.repeat(70), 'f'.repeat(70)].join('\r\n');
  return { root, fx, lineas, log: path.join(root, 'sixel.log') };
};
const leerSixel = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const abrirChatConImagen = async (h) => {
  await h.waitFor(/Sesión dos/, 'lista');
  const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
  await h.waitFor(/M \[Image #1\] marca/, 'chat con la marca', 20000);
  return h.find('[Image #1]', 37);
};

test('Sixel: la imagen se dibuja justo en el hueco del cuadro, tapa el texto de debajo y al quitar el cursor el chat se repinta', opts, async () => {
  const { root, fx, lineas, log } = sixelFixture();
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { HOPDECK_SIXEL: '1', HOPDECK_SIXEL_LOG: log, FAKE_PRINT: lineas } });
  try {
    const m = await abrirChatConImagen(h);
    await h.waitFor(/a{70}/, 'el texto completo del chat');
    assert.equal(leerSixel(log).length, 0, 'sin cursor sobre la marca no se dibuja nada');

    h.mouse(35, m.x + 2, m.y);
    await h.waitFor(/╭─ \[Image #1\]/, 'el cuadro del hover');
    for (let i = 0; i < 100 && !leerSixel(log).length; i++) await h.sleep(50);
    const dibujos = leerSixel(log); assert.equal(dibujos.length, 1, 'la imagen se dibuja una sola vez');
    const { row, col, data } = dibujos[0];
    const [, , , W, H] = data.match(/^\x1bP[0-9;]*q"(\d+);(\d+);(\d+);(\d+)/);
    assert.deepEqual([+W, +H], [240, 120], 'una imagen de 80×40 se amplía hasta 24×6 celdas de 10×20 píxeles');

    await h.waitFor(/╭─ \[Image #1\] ─{8,}╮/, 'el cuadro con el ancho de la imagen (ya no el aviso de carga)');
    const borde = h.find('╭─ [Image #1]'); const ancho = h.lines()[borde.y - 1].slice(borde.x - 1).match(/^╭[^╮]*╮/)[0].length - 2;
    assert.equal(ancho, +W / 10, 'el cuadro tiene exactamente el ancho de la imagen en celdas');
    assert.equal(row, borde.y + 1, 'la imagen empieza en la fila justo debajo del borde superior');
    assert.equal(col, borde.x + 1, 'y en la columna justo después del borde izquierdo');
    assert.doesNotMatch(h.screen(), /a{70}/, 'el hueco tapa el texto del chat que había debajo');
    assert.doesNotMatch(h.screen(), /▀/, 'sin imagen de bloques: es la imagen real');

    h.mouse(35, 3, 5);                                 // el cursor sale de la marca
    await h.waitGone(/╭─ \[Image #1\]/, 'el cuadro desaparece');
    await h.waitFor(/a{70}/, 'el texto del chat vuelve a pintarse donde estaba la imagen');
    await h.waitFor(/f{70}/, 'y también el de más abajo');
    assert.equal(leerSixel(log).length, 1, 'y no se dibuja nada más');
  } finally { await h.close(); }
});

test('Sixel: se activa si el terminal contesta que lo admite, y HOPDECK_SIXEL=0 lo apaga', opts, async () => {
  for (const apagado of [false, true]) {
    const { root, fx, lineas, log } = sixelFixture();
    const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { HOPDECK_SIXEL_LOG: log, FAKE_PRINT: lineas, ...(apagado ? { HOPDECK_SIXEL: '0' } : {}) } });
    try {
      await h.waitFor(/Sesión dos/, 'lista');
      h.write('\x1b[?62;4;22c\x1b[6;20;10t');          // lo que contestaría Windows Terminal: "admito Sixel" y "una celda mide 10×20"
      await h.sleep(300);
      assert.doesNotMatch(h.screen(), /62;4;22c|6;20;10t/, 'la respuesta del terminal no llega a la pantalla como si fueran teclas');
      const m = await abrirChatConImagen(h);
      h.mouse(35, m.x + 2, m.y);
      await h.waitFor(/╭─ \[Image #1\]/, 'el cuadro del hover');
      await h.sleep(600);
      if (apagado) { assert.equal(leerSixel(log).length, 0, 'con HOPDECK_SIXEL=0 no hay Sixel aunque el terminal lo admita'); assert.match(h.screen(), /▀/, 'se usa la vista de bloques'); }
      else { assert.equal(leerSixel(log).length, 1, 'tras la respuesta del terminal se usa la imagen real'); assert.doesNotMatch(h.screen(), /▀/); }
    } finally { await h.close(); }
  }
});

// ───────────── panel de git (F8) ─────────────
const cpUi = require('child_process');
const gitUi = (() => { try { return cpUi.spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();
test('panel de git: F8 lo abre con la rama, los cambios y los cambios de rama; F8 lo cierra', { ...opts, skip: opts.skip || (!gitUi && 'git no instalado') }, async () => {
  const root = tmp('hopdeck-ui-git-');
  const fx = makeFixture(root, [alpha()]);
  const repo = fx.cwds.alpha, nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const genv = { ...process.env, GIT_CONFIG_GLOBAL: nul, GIT_CONFIG_SYSTEM: nul };
  const g = (...a) => cpUi.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a], { cwd: repo, env: genv, stdio: 'ignore' });
  g('init', '-q'); g('commit', '-q', '--allow-empty', '-m', 'uno'); g('checkout', '-q', '-b', 'rama-de-prueba');
  fs.writeFileSync(path.join(repo, 'cambiado.txt'), 'x');
  const h = launchHub({ root, fx, cwd: repo, cols: 160, rows: 30, env: { FAKE_PRINT: 'hola desde el chat' } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    await h.waitFor(/hola desde el chat/, 'chat', 20000);
    assert.doesNotMatch(h.screen(), /Ramas recientes/, 'sin pulsar nada no hay tercer panel');
    h.write('\x1b[19~');                               // F8
    await h.waitFor(/Ramas recientes/, 'el panel de git', 20000);
    await h.waitFor(/1 cambio sin guardar/, 'cambios sin guardar');
    const s = h.screen();
    assert.match(s, /⎇ rama-de-prueba/, 'rama actual'); assert.match(s, /cambiado\.txt/, 'archivo cambiado');
    assert.match(s, /main → rama-de-prueba/, 'el cambio de rama aparece en la actividad'); assert.match(s, /\+ rama-de-prueba/, 'y la rama creada'); assert.doesNotMatch(s, /desde HEAD/, 'sin el «desde HEAD», que no aporta nada');
    assert.match(s, /hola desde el chat/, 'el chat sigue a la izquierda del panel');
    h.write('\x1b[19~');                               // F8 otra vez
    await h.waitGone(/Ramas recientes/, 'el panel se cierra');
    assert.match(h.screen(), /hola desde el chat/);
    h.write('\x1bOP'); await h.sleep(300);                // F1: foco en la lista
    h.write('b');                                      // la letra `b` hace lo mismo que F8 (en macOS F8 suele necesitar Fn)
    await h.waitFor(/Ramas recientes/, 'la tecla b abre el panel');
  } finally { await h.close(); }
});

// ───────────── tema claro/oscuro en caliente (t / F9) ─────────────
test('tema: t y F9 cambian entre claro y oscuro sin reiniciar, repintan todo y lo recuerdan', opts, async () => {
  const root = tmp('hopdeck-ui-theme-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: 'hola desde el chat' } });
  const color = (needle) => { // color de primer plano (RGB) del texto `needle` en pantalla
    const pos = h.find(needle); assert.ok(pos, 'hay texto: ' + needle);
    const b = h.term.buffer.active, cell = b.getLine(b.viewportY + pos.y - 1).getCell(pos.x - 1);
    return cell.isFgRGB() ? cell.getFgColor().toString(16).padStart(6, '0') : 'paleta-' + cell.getFgColor();
  };
  const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'cfg.json'), 'utf8')).theme; } catch { return undefined; } };
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    assert.equal(color('Sesión dos'), 'e8e6e3', 'empieza en oscuro (texto claro)');
    h.write('t');                                        // desde la lista
    await h.waitFor(/Tema claro/, 'aviso del cambio');
    await h.sleep(200);
    assert.equal(color('Sesión dos'), '26262c', 'el texto de la lista pasa a los colores del tema claro');
    assert.equal(saved(), 'light', 'queda guardado');
    h.write('\x1b[20~');                                // F9, funciona igual
    await h.waitFor(/Tema oscuro/, 'aviso al volver');
    await h.sleep(200);
    assert.equal(color('Sesión dos'), 'e8e6e3', 'vuelve al oscuro');
    assert.equal(saved(), 'dark');
    // con un chat abierto también se repinta todo (la lista, el cuadro de abajo y el chat siguen visibles)
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    await h.waitFor(/hola desde el chat/, 'chat');
    h.write('\x1b[20~');                                // F9 con el foco en el chat
    await h.waitFor(/Tema claro/, 'aviso con el chat abierto');
    assert.match(h.screen(), /hola desde el chat/, 'el chat sigue ahí');
  } finally { await h.close(); }
});

// ───────────── estadísticas en la fila del título ─────────────
test('estadísticas: la fila del título muestra MSGS │ TOK │ TOOLS │ modelo, en la vista previa y en el chat, y quita campos si no caben', opts, async () => {
  const root = tmp('hopdeck-ui-stats-');
  const fx = makeFixture(root, [{ name: 'alpha', sessions: [
    { id: 'e1', first: 'primer mensaje', ai: 'Sesión uno', assistant: 'hecho', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 2000000 }, model: 'claude-opus-4-5-20251101', tools: 2, ageH: 1 },
    { id: 'e2', first: 'otro mensaje', ai: 'Sesión dos', ageH: 2 },
  ] }]);
  const arriba = (h) => h.lines()[0].slice(37);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 130 });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(35, 5, uno.y);                             // pasar el cursor: vista previa
    await h.waitFor(/MSGS 2/, 'estadísticas en la vista previa', 8000);
    assert.match(arriba(h), /MSGS 2 │ TOK 2M │ TOOLS 2 │ opus/, 'en este orden y separados');
    assert.match(arriba(h), /alpha › Sesión uno/, 'junto al título de siempre');
    h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');                                      // abrir el chat
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto');
    assert.match(arriba(h), /MSGS 2 │ TOK 2M │ TOOLS 2 │ opus/, 'también con el chat abierto');
    const dos = h.find('Sesión dos'); h.write('\x1bOP'); await h.sleep(200); h.mouse(0, 5, dos.y); h.mouse(0, 5, dos.y, 'm');
    await h.waitFor(/Sesión dos/, 'otra conversación');
    await h.sleep(500);
    assert.match(arriba(h), /MSGS 1(?!\d)/, 'una conversación sin respuestas de Claude: solo mensajes, sin TOK ni modelo');
    assert.doesNotMatch(arriba(h), /TOK|TOOLS|opus/);
  } finally { await h.close(); }
  const estrecho = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 80 });
  try {
    await estrecho.waitFor(/Sesión dos/, 'lista en un terminal estrecho');
    const uno = estrecho.find('Sesión uno'); estrecho.mouse(35, 5, uno.y);
    await estrecho.waitFor(/MSGS 2/, 'estadísticas', 8000);
    assert.match(estrecho.lines()[0].slice(37), /alpha › Sesión uno/, 'el título sigue');
    assert.doesNotMatch(estrecho.lines()[0], /TOOLS/, 'los campos menos importantes se quitan primero');
  } finally { await estrecho.close(); }
});

test('estadísticas: con un modelo de precio conocido la fila del título añade COST ≈ entre TOK y TOOLS, y ≥ si falta algún mensaje por valorar', opts, async () => {
  const root = tmp('hopdeck-ui-cost-');
  const fx = makeFixture(root, [{ name: 'alpha', sessions: [
    // (1200×4 + 300×20 + 2 000 000×4×0,05) / 1e6 = 0,41 $ con Opus 5.5
    { id: 'e1', first: 'primer mensaje', ai: 'Sesión uno', assistant: 'hecho', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 2000000 }, model: 'claude-opus-5-5', tools: 2, ageH: 1 },
    { id: 'e2', first: 'otro mensaje', ai: 'Sesión dos', assistant: 'hecho', usage: { input_tokens: 10, output_tokens: 10 }, model: 'claude-opus-4-5-20251101', ageH: 2 },
  ] }]);
  const arriba = (h) => h.lines()[0].slice(37);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 140 });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(35, 5, uno.y);
    await h.waitFor(/COST/, 'coste en la vista previa', 8000);
    assert.match(arriba(h), /MSGS 2 │ TOK 2M │ COST ≈\$0\.41 │ TOOLS 2 │ opus/, 'entre los tokens y las herramientas');
    const dos = h.find('Sesión dos'); h.mouse(35, 5, dos.y);
    await h.waitFor(/MSGS 2.*TOK 20/, 'otra conversación', 8000);
    assert.doesNotMatch(arriba(h), /COST/, 'un modelo sin precio conocido no inventa un coste');
  } finally { await h.close(); }
});

test('estadísticas: 5H y 7D salen junto a COST si la línea de estado de Claude Code guardó los límites hace poco, y no salen si el dato es viejo', opts, async () => {
  const root = tmp('hopdeck-ui-limits-');
  const fx = makeFixture(root, [{ name: 'alpha', sessions: [
    { id: 'e1', first: 'primer mensaje', ai: 'Sesión uno', assistant: 'hecho', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 2000000 }, model: 'claude-opus-5-5', tools: 2, ageH: 1 },
    { id: 'e2', first: 'otro mensaje', ai: 'Sesión dos', ageH: 2 },
  ] }]);
  const now = Math.floor(Date.now() / 1000), limits = path.join(root, 'limits.json');
  const write = (t) => fs.writeFileSync(limits, JSON.stringify({ v: 1, t, five_hour: { used_percentage: 23.4, resets_at: now + 3600 }, seven_day: { used_percentage: 91, resets_at: now + 86400 } }));
  const arriba = (h) => h.lines()[0].slice(37);
  write(now);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 160, env: { HOPDECK_LIMITS: limits } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    h.mouse(35, 5, h.find('Sesión uno').y);
    await h.waitFor(/COST/, 'estadísticas', 8000);
    assert.match(arriba(h), /MSGS 2 │ TOK 2M │ COST ≈\$0\.41 │ 5H 23% │ 7D 91% │ TOOLS 2 │ opus/, 'tras el coste y antes de las herramientas');
  } finally { await h.close(); }
  write(now - 3600); // el último aviso de la línea de estado es de hace una hora: ninguna sesión lo está renovando
  const viejo = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 160, env: { HOPDECK_LIMITS: limits } });
  try {
    await viejo.waitFor(/Sesión dos/, 'lista con datos viejos');
    viejo.mouse(35, 5, viejo.find('Sesión uno').y);
    await viejo.waitFor(/COST/, 'estadísticas', 8000);
    assert.doesNotMatch(arriba(viejo), /5H|7D/, 'un dato viejo no se muestra');
    assert.match(arriba(viejo), /COST ≈\$0\.41 │ TOOLS 2/, 'el resto sigue igual');
  } finally { await viejo.close(); }
});

// ───────────── barra inferior ─────────────
test('barra inferior: [tecla] descripción, cambia con el foco y resume proyectos y chats a la derecha', opts, async () => {
  const root = tmp('hopdeck-ui-barra-');
  const fx = makeFixture(root, [alpha(), { name: 'beta', sessions: [{ id: 'b1', first: 'hola beta', ai: 'Cosa beta', ageH: 3 }] }]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, cols: 130 });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const barra = () => h.lines().at(-1);
    await h.waitFor(/\[q\] salir/, 'barra inferior');
    assert.match(barra(), /\[\/\] buscar\s+\[n\] nueva\s+\[Ctrl\+P\] saltar/, 'con el foco en la lista: sus teclas de letra');
    assert.match(barra(), /\[q\] salir/);
    assert.match(barra(), /2 proyectos · 3 chats\s*$/, 'resumen a la derecha');
    assert.doesNotMatch(barra(), /\[F1\]/);
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto');
    await h.waitFor(/\[F1\] lista/, 'con el foco en el chat: solo las teclas F, porque las letras son de Claude');
    assert.match(barra(), /\[F3\] copiar texto\s+\[F4\] ocultar lista\s+\[F5\] saltar\s+\[F8\] git\s+\[F9\] tema/);
    assert.match(barra(), /● 1\s+2 proyectos · 3 chats\s*$/, 'y cuántos chats hay abiertos');
    assert.doesNotMatch(barra(), /\[q\]/);
  } finally { await h.close(); }
});

// ───────────── teclas al pie: sin repetir ─────────────
test('teclas al pie: la fila de la lista solo dice lo propio de la fila marcada, sin repetir la barra de abajo', opts, async () => {
  const root = tmp('hopdeck-ui-sinrepetir-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const pie = () => h.lines()[h.lines().length - 2].slice(0, 36);       // la última fila de la lista, encima de la barra global
    const barra = () => h.lines()[h.lines().length - 1];
    await h.waitFor(/\[\/\] buscar/, 'la barra de abajo con las teclas entre corchetes');
    assert.match(barra(), /\[n\] nueva/); assert.match(barra(), /\[\?\] ayuda/);
    assert.match(pie(), /⏎ desplegar/, 'sobre un proyecto: qué hace ⏎'); assert.match(pie(), /p fijar/); assert.match(pie(), /x ocultar/);
    h.write('j'); h.write('j');                                           // baja hasta una conversación
    await h.waitFor(/⏎ reanudar  R renombrar/, 'sobre una conversación: reanudar (la pantalla de inicio también dice «⏎ reanudar», por eso se espera a la fila de la lista)');
    assert.match(pie(), /R renombrar/); assert.match(pie(), /a archivar/);
    for (const repetida of [/\bn nueva/, /\/ buscar/, /\? ayuda/, /\bq salir/]) assert.doesNotMatch(pie(), repetida, 'no repite lo de la barra de abajo: ' + repetida);
  } finally { await h.close(); }
});

// ───────────── mascota ─────────────
test('mascota: sale en la pantalla de inicio, sobre el texto, y se quita si el terminal es pequeño', opts, async () => {
  const root = tmp('hopdeck-ui-mascota-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, rows: 40 });
  try {
    await h.waitFor(/Elige una conversación/, 'pantalla de inicio');
    const derecha = () => h.lines().map((l) => l.slice(38)).join('\n'); // el panel derecho
    const bloques = (derecha().match(/[▀▄]/g) || []).length;
    assert.ok(bloques > 100, `se dibuja la mascota (${bloques} medios bloques)`);
    const ls = h.lines(), yTexto = ls.findIndex((l) => l.includes('Elige una conversación')), yArte = ls.findIndex((l, i) => i > 1 && /[▀▄]/.test(l.slice(38)));
    assert.ok(yArte > 0 && yArte < yTexto, 'la mascota está encima del texto');
    assert.match(h.screen(), /Usa ↑↓ y ⏎ en el panel izquierdo/, 'y el texto sigue entero');
  } finally { await h.close(); }
  const chico = launchHub({ root, fx, cwd: fx.cwds.alpha, rows: 14 });
  try {
    await chico.waitFor(/Elige una conversación/, 'pantalla de inicio en un terminal bajo');
    assert.equal((chico.lines().map((l) => l.slice(38)).join('').match(/[▀▄]/g) || []).length, 0, 'sin sitio para la mascota, solo el texto de siempre');
  } finally { await chico.close(); }
});

// ───────────── seleccionar texto del chat ─────────────
const muchas = Array.from({ length: 80 }, (_, i) => 'linea ' + String(i + 1).padStart(2, '0')).join('\r\n'); // más de lo que cabe en pantalla
const copiado = (log) => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// espera a que haya `n` copias en el registro (el aviso «Copiado» solo dura 3 s en pantalla: con la máquina cargada se podía perder)
const esperarCopias = async (h, log, n) => { const t0 = Date.now(); while (Date.now() - t0 < 10000) { if (copiado(log).length >= n) return; await h.sleep(60); } assert.fail('no se copió nada al pedirlo'); };
// Espera a que el chat termine de escribir (la línea «linea 80» con el prompt «>» justo debajo) y devuelve la fila de «linea 80».
// Si se busca antes, la fila cambia de sitio al aparecer el prompt: se selecciona la fila del prompt, que no tiene texto, y no hay nada que copiar.
const lineaListo = async (h) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    const ls = h.lines(), i = ls.findIndex((l) => l.includes('linea 80'));
    if (i >= 0 && /│>/.test(ls[i + 1] || '')) return i + 1; // fila (desde 1) de «linea 80»
    await h.sleep(60);
  }
  assert.fail('el chat no terminó de escribir las líneas');
};

test('seleccionar en el chat no copia solo: se copia con Ctrl+C o con el clic derecho', opts, async () => {
  const root = tmp('hopdeck-ui-sel-'); const log = path.join(root, 'copiado.log');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: muchas, HOPDECK_COPY_LOG: log } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    const y = await lineaListo(h);                           // chat con mucho texto, ya escrito entero
    const arrastrar = async () => { h.mouse(0, 39, y); h.mouse(32, 45, y); h.mouse(32, 50, y); h.mouse(0, 50, y, 'm'); await h.sleep(400); };
    await arrastrar();
    assert.deepEqual(copiado(log), [], 'al soltar la selección no se copia nada');
    await h.waitFor(/Ctrl\+C o clic derecho/, 'avisa de cómo copiar');
    h.write('\x03');
    await esperarCopias(h, log, 1);                          // Ctrl+C copia lo seleccionado
    assert.equal(copiado(log).length, 1);
    assert.match(copiado(log)[0], /inea 80/, 'lo marcado (de la 2.ª letra en adelante, donde se pulsó)');
    await arrastrar();                                       // otra selección: ahora con el clic derecho
    assert.equal(copiado(log).length, 1, 'tampoco se copió sola esta vez');
    h.mouse(2, 48, y); h.mouse(2, 48, y, 'm');
    await h.sleep(500); assert.equal(copiado(log).length, 2, 'el clic derecho copia');
    await arrastrar();
    h.write('\x1b[99;9u'); // Command+C reenviado por el terminal (CSI u)
    if (process.platform === 'darwin') {
      await esperarCopias(h, log, 3);
      assert.equal(copiado(log)[2], copiado(log)[0], 'Command+C copia el mismo texto en macOS');
      await h.waitFor(/Copiado/, 'confirma la copia con Command+C');
    } else {
      await h.sleep(300);
      assert.equal(copiado(log).length, 2, 'Command+C no se convierte en copiar en Windows/Linux');
    }
  } finally { await h.close(); }
});

test('seleccionar en el chat: arrastrar contra el borde desplaza el chat y la selección sigue (se puede marcar más de una pantalla)', opts, async () => {
  const root = tmp('hopdeck-ui-selscroll-'); const log = path.join(root, 'copiado.log');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: muchas, HOPDECK_COPY_LOG: log } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    const y = await lineaListo(h);                           // chat con mucho texto, ya escrito entero
    assert.doesNotMatch(h.screen(), /linea 40/, 'al principio solo se ve el final');
    h.mouse(0, 80, y);                                       // empieza abajo, pasado el final de la línea (así entra entera)...
    h.mouse(32, 50, y - 3);
    h.mouse(32, 50, 1);                                      // ...y arrastra por encima del chat, y se queda quieto ahí
    await h.waitFor(/linea 3\d/, 'el chat se desplaza solo hacia arriba', 6000);
    h.mouse(0, 50, 1, 'm');
    await h.sleep(300);
    h.write('\x03');
    await esperarCopias(h, log, 1);                          // copia la selección
    const t = copiado(log)[0];
    assert.match(t, /linea 80/, 'incluye lo que se veía al empezar');
    assert.match(t, /linea 50/, 'y lo que estaba fuera de la pantalla');
    assert.ok(t.split('\n').length > 30, 'más líneas de las que caben en pantalla');
  } finally { await h.close(); }
});

// ───────────── indicador «trabajando» (el spinner de la lista) ─────────────
const SPIN = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const listaIzq = (h) => h.lines().map((l) => l.slice(0, 36)).join('\n'); // la lista ocupa las primeras columnas

test('indicador de trabajo: un chat que solo repinta (sin «esc to interrupt») no aparece como trabajando', opts, async () => {
  const root = tmp('hopdeck-ui-noise-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_NOISE: '1' } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm'); // abre el chat
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto');
    h.write('\x1bOP'); await h.sleep(2500);                                          // F1: foco en la lista; el chat escribe cada 300 ms
    for (let i = 0; i < 6; i++) { assert.doesNotMatch(listaIzq(h), SPIN, 'sin spinner en la lista'); await h.sleep(250); }
    assert.match(listaIzq(h), /●/, 'solo la marca de chat abierto');
  } finally { await h.close(); }
});

test('indicador de trabajo: mientras el chat muestra «esc to interrupt» sale el spinner, y al terminar vuelve la marca', opts, async () => {
  const root = tmp('hopdeck-ui-busy-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_BUSY: '1' } });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const uno = h.find('Sesión uno'); h.mouse(0, 5, uno.y); h.mouse(0, 5, uno.y, 'm');
    await h.waitFor(/FAKE CLAUDE/, 'chat abierto');
    h.write('HOPDECK_TEST_START_BUSY\r');
    await h.waitFor(/esc to interrupt/, 'el chat empieza a generar');
    h.write('\x1bOP');
    await h.waitFor(/\[Ctrl\+P\] saltar/, 'F1 termina de cambiar el foco a la lista');
    let visto = false; const t0 = Date.now();
    while (Date.now() - t0 < 3500 && !visto) { visto = SPIN.test(listaIzq(h)); if (!visto) await h.sleep(100); }
    assert.ok(visto, 'el spinner aparece mientras trabaja');
    h.write('\x1bOQ');
    await h.waitFor(/\[F1\] lista/, 'F2 termina de cambiar el foco al chat antes de enviar la orden');
    h.write('HOPDECK_TEST_STOP_BUSY\r');
    await h.waitFor(/listo/, 'termina de generar', 8000);
    const t1 = Date.now(); let aun = true;
    while (Date.now() - t1 < 5000 && aun) { aun = SPIN.test(listaIzq(h)); if (aun) await h.sleep(100); }
    assert.ok(!aun, 'el spinner se apaga al terminar');
  } finally { await h.close(); }
});

// ───────────── búsqueda dentro del contenido (Tab) ─────────────
test('búsqueda en el contenido: si ningún título coincide, se busca sola dentro de las conversaciones (y Tab la fuerza)', opts, async () => {
  const root = tmp('hopdeck-ui-deep-');
  const fx = makeFixture(root, [{ name: 'alpha', sessions: [
    { id: 'e1', first: 'primer mensaje', ai: 'Sesión uno', assistant: 'Usé la zanahoria-mágica para resolverlo', ageH: 1 },
    { id: 'e2', first: 'otro mensaje', ai: 'Sesión dos', assistant: 'Nada especial aquí', ageH: 2 },
  ] }]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    h.write('/'); await h.sleep(150);
    h.write('zanahoria');                             // ningún título lo contiene: sin pedirlo, se busca en el contenido
    await h.waitFor(/1 resultado/, 'dice cuántos hay: la conversación que menciona la palabra aparece sola', 15000);
    await h.waitFor(/en el contenido/, 'y que se buscó dentro del contenido');
    assert.match(h.lines().slice(2, 12).join('\n'), /Sesión uno/);
    assert.doesNotMatch(h.lines().slice(2, 12).join('\n'), /Sesión dos/, 'y la que no la menciona, no');
    assert.match(h.lines().slice(2, 12).join('\n'), /⌕/, 'marcada con ⌕: coincide dentro del texto, no en el título');
    h.write('\x1b');
    await h.waitGone(/⌕ zanahoria/, 'Esc limpia la búsqueda antes del siguiente atajo');
    // con coincidencias en los títulos no se rastrea el contenido; Tab sí lo pide
    h.write('/'); await h.sleep(150); h.write('sesion');
    await h.waitFor(/2 resultados/, '«sesion» (sin tilde) encuentra «Sesión uno» y «Sesión dos»');
    h.write('\t');
    await h.waitFor(/◉ contenido/, 'Tab activa la búsqueda en el contenido');
  } finally { await h.close(); }
});

test('búsqueda: palabras en cualquier orden, sin importar acentos; ⏎ abre el primer resultado; sin resultados se explica', opts, async () => {
  const root = tmp('hopdeck-ui-find-');
  const fx = makeFixture(root, [alpha(), { name: 'beta', sessions: [{ id: 'b1', first: 'hola beta', ai: 'Cosa beta', ageH: 3 }] }]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    assert.match(h.lines()[0], /⌕ \/ buscar/, 'el aviso de cómo buscar está siempre arriba a la derecha');
    h.write('/'); await h.sleep(150);
    h.write('dos sesion');                            // al revés y sin tilde
    await h.waitFor(/1 resultado/, 'encuentra «Sesión dos»');
    assert.doesNotMatch(h.screen(), /Sesión uno/);
    h.write('\r');                                    // ⏎ abre la conversación marcada, sin un segundo ⏎
    await h.waitFor(/FAKE CLAUDE/, 'el chat se abre directamente');
    h.write('\x1bOP'); await h.sleep(200);            // F1: vuelve a la lista
    h.write('\x1b'); await h.sleep(150);              // esc: limpia el filtro
    h.write('/'); await h.sleep(150);
    h.write('qqqqzzzz');
    await h.waitFor(/Sin resultados para «qqqqzzzz»/, 'si no hay nada, se dice');
    await h.waitFor(/en el contenido/, 'y se rastreó el contenido sin pedirlo');
  } finally { await h.close(); }
});

test('búsqueda: un clic en la fila de arriba de la lista empieza a buscar', opts, async () => {
  const root = tmp('hopdeck-ui-findclick-');
  const fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    h.mouse(0, 8, 1); h.mouse(0, 8, 1, 'm');          // clic en el título de la lista
    await h.waitFor(/⌕ ▏/, 'caja de búsqueda abierta, con el cursor');
    h.write('uno');
    await h.waitFor(/1 resultado/, 'se escribe directamente');
  } finally { await h.close(); }
});

test('F1 split across writes returns focus to the list while the chat streams', opts, async () => {
  const root = tmp('hopdeck-ui-split-f1-'), fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_STREAM: '1', FAKE_MODE: 'mouse' } });
  try {
    await h.waitFor(/Sesión uno/, 'lista de proyectos');
    h.write('n');
    await h.waitFor(/stream \d+/, 'salida continua del chat');
    await h.waitFor(/\[F1\] lista/, 'foco en el chat');
    h.write('\x1b'); await h.sleep(5); h.write('OP');
    await h.waitFor(/\[Ctrl\+P\] saltar/, 'F1 devuelve el foco a la lista');
    h.write('\x1bOQHOPDECK_TEST_STOP_STREAM\rprobe\r');
    await h.waitFor(/eco: probe/, 'el chat recibe texto al volver con F2');
    assert.doesNotMatch(h.screen(), /eco: .*OP/);
  } finally { await h.close(); }
});

test('full screen ignores Alt+x and handles a lone Esc', opts, async () => {
  const root = tmp('hopdeck-ui-alt-'), fx = makeFixture(root, [alpha()]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { HOPDECK_NOEMBED: '1', HOPDECK_NOTMUX: '1' } });
  try {
    await h.waitFor(/Sesión uno/, 'lista a pantalla completa');
    h.write('\x1bx/');
    await h.waitFor(/│ \/ .*Tab/, 'Alt+x mantiene abierta la lista y / activa la búsqueda');
    h.write('alpha');
    await h.waitFor(/│ \/ alpha/, 'búsqueda activa');
    h.write('\x1b');
    await h.waitGone(/│ \/ alpha/, 'Esc sale de la búsqueda');
    assert.equal(h.exited, false);
  } finally { await h.close(); }
});

test('SIGHUP restores the terminal, removes image exports, and exits with 129', { ...opts, skip: opts.skip || process.platform === 'win32' }, async () => {
  const root = tmp('hopdeck-ui-hup-'), log = path.join(root, 'opened.log');
  const png = makePNG(4, 2, () => [255, 0, 0, 255]).toString('base64');
  const fx = makeFixture(root, [alpha({ first: '[Image #1] mira esta imagen', image: png })]);
  const h = launchHub({ root, fx, cwd: fx.cwds.alpha, env: { FAKE_PRINT: 'aquí va [Image #1]', HOPDECK_OPEN_LOG: log } });
  let exit, out = '';
  h.p.onExit((event) => { exit = event; });
  h.p.onData((data) => { out += data; });
  try {
    await h.waitFor(/Sesión dos/, 'lista');
    const one = h.find('Sesión uno'); h.mouse(0, 5, one.y); h.mouse(0, 5, one.y, 'm');
    await h.waitFor(/aquí va \[Image #1\]/, 'chat');
    const marker = h.find('[Image #1]', 40);
    h.mouse(0, marker.x + 3, marker.y); h.mouse(0, marker.x + 3, marker.y, 'm');
    await h.waitFor(/\[Image #1\] abierta en el visor/, 'exportación');
    const exported = path.dirname(fs.readFileSync(log, 'utf8').trim());
    assert.ok(fs.existsSync(exported));
    out = '';
    process.kill(h.p.pid, 'SIGHUP');
    for (let i = 0; i < 100 && (!exit || !out.includes('\x1b[?1049l')); i++) await h.sleep(50);
    assert.equal(exit?.exitCode, 129);
    for (const mode of [1000, 1002, 1003, 1006, 1004, 1049]) assert.ok(out.includes(`\x1b[?${mode}l`), `reset mode ${mode}`);
    assert.ok(out.includes('\x1b[?25h'));
    assert.ok(!fs.existsSync(exported));
  } finally { await h.close(); }
});

test('Claude warm startup paints the cached list and keeps the selected session across reload', opts, async () => {
  const root = tmp('hopdeck-ui-warm-'), fx = makeFixture(root, [alpha()]);
  const cwd = fx.cwds.alpha, cache = path.join(root, 'cache.json'), config = path.join(root, 'cfg.json');
  const profile = path.join(root, 'profile.jsonl');
  const seed = launchHub({ root, fx, cwd });
  try {
    await seed.waitFor(/Sesión dos/, 'cold list');
    assert.ok(fs.existsSync(cache));
  } finally { await seed.close(); seed.term.dispose(); }
  fs.writeFileSync(config, JSON.stringify({ welcomeSeen: true, last: { open: 'alpha', e: { t: 's', pk: 'alpha', sid: 'e2' } } }));
  const h = launchHub({ root, fx, cwd, env: { HOPDECK_PROFILE: profile, HOPDECK_RELOAD_MS: '500' } });
  try {
    await h.waitFor(/▌ +Sesión dos/, 'cached list with restored selection');
    const log = fs.readFileSync(profile, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(log.findIndex((r) => r.ev === 'firstListRender') < log.findIndex((r) => r.ev === 'scanStart'));
    makeFixture(root, [{ name: 'alpha', sessions: [{ id: 'insert', first: 'shown after reload', ai: 'Sesión nueva', ageH: 0.5 }] }]);
    await h.waitFor(/Sesión nueva/, 'new session after reload');
    assert.match(h.screen(), /▌ +Sesión dos/);
  } finally { await h.close(); h.term.dispose(); }
});
