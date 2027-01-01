// Linux, macOS and Windows. What only looks at names and files is tried for all three on every system; what starts a program is tried for real on the
// one the tests run on, and .github/workflows/ci.yml runs them on all three.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { childEnv, cleanDeadJobDirs, homeOf, noteOwner, readRegular, resolveCommand, runCli, systemTool } from '../src/cli-exec.mjs';
import { buildHook, checkGate, cliMessage } from '../src/cli-providers.mjs';
import { isBinary, readAi } from '../src/config.mjs';
import { createFiles } from '../src/files.mjs';
import { inside, isBelow } from '../src/paths.mjs';
import { PLAY, stub } from '../support/cli-stubs.mjs';
import { LINKS, SLOW, WINDOWS, alive, npmShim, serve, startOf, tempDir, until, visionAnswer } from '../support/helpers.mjs';

const LEAKS = Object.fromEntries(['GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AI_API_KEY', 'APP_PASSWORD', 'NODE_OPTIONS'].map((k) => [k, `leak-${k}`]));
const put = (file, text = 'x') => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
/** A link to a folder. On Windows a junction, which anybody can make. */
const linkFolder = (to, at) => symlinkSync(to, at, 'junction');
/** One line for the command prompt of Windows, as it is. */
const cmd = (line) => execFileSync(systemTool(process.env, 'cmd.exe'), ['/d', '/c', line], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
const refusal = (fn) => { try { fn(); } catch (e) { return `${e.code}: ${e.detail}`; } return 'none'; };

// ---- names and variables ----
test('the environment of a CLI on Windows: names in any case, what it cannot start without, and still no key', () => {
  const base = { ...LEAKS, Path: 'first', PATH: 'second', systemroot: 'C:\\Windows', systemdrive: 'C:', UserProfile: 'C:\\Users\\Jane Doe', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', ComSpec: 'cmd', Temp: 't', LocalAppData: 'l', gemini_api_key: 'leak-10', Secret: 'leak-11', PSModulePath: 'm', Home: undefined };
  const env = childEnv(base, { CODEX_HOME: 'own' }, 'win32');
  assert.deepEqual(env, { PATH: 'first', USERPROFILE: 'C:\\Users\\Jane Doe', LOCALAPPDATA: 'l', SystemDrive: 'C:', SystemRoot: 'C:\\Windows', COMSPEC: 'cmd', TEMP: 't', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', CODEX_HOME: 'own' });
  assert.equal(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH').length, 1); assert.doesNotMatch(JSON.stringify(env), /leak/);
  assert.deepEqual(childEnv(base, {}, 'linux'), { PATH: 'second' }); // elsewhere a name is exactly that name
});
test('the home folder, and the programs of Windows itself', () => {
  const all = { HOME: '/h', USERPROFILE: 'C:\\Users\\u', HOMEDRIVE: 'D:', HOMEPATH: '\\p' }, { HOME, ...noHome } = all, { USERPROFILE, ...drive } = noHome;
  assert.deepEqual([homeOf(all), homeOf(noHome), homeOf(drive), homeOf({ HOMEDRIVE: 'D:' }), homeOf({})], ['/h', 'C:\\Users\\u', 'D:\\p', homedir(), homedir()]);
  assert.equal(systemTool({ systemroot: 'D:\\Win' }, 'taskkill.exe'), 'D:\\Win\\System32\\taskkill.exe'); for (const SystemRoot of [undefined, '', 'Windows', '\\\\server\\share']) assert.equal(systemTool({ SystemRoot }, 'taskkill.exe'), 'C:\\Windows\\System32\\taskkill.exe', String(SystemRoot));
});
test('a program: a bare name, or a full path the way each system writes one', () => {
  for (const s of ['claude', 'claude.cmd', 'my-cli_2', '/opt/claude', '/Users/Jane Doe/bin/claude', 'C:\\tools\\claude.exe', 'c:/tools/claude.exe', 'C:\\Users\\Jane Doe\\claude.exe', 'C:\\Program Files (x86)\\Claude\\claude.exe', 'D:\\x\\cli.mjs']) assert.equal(isBinary(s), true, s);
  for (const s of ['', ' claude', 'claude ', 'my cli', '-x', './claude', 'bin/claude', 'bin\\claude', '..', '../claude', '/opt/../claude', 'C:\\x\\..\\claude.exe', 'C:claude', 'C:', '\\\\server\\share\\claude.exe', '//server/share/claude', '\\claude.exe', 'C:\\x\\claude.exe:stream', 'x:y', '/opt/cl\\aude', '/opt/claude(1)', 'claude(1)', 'C:\\x\ty', 'C:\\x\u00a0y',
    ...[...'"\'`$&|;<>[]{}*?!~#%^\n\0'].flatMap((c) => [`cl${c}aude`, `/opt/cl${c}aude`, `C:\\x\\cl${c}aude.exe`])]) assert.equal(isBinary(s), false, JSON.stringify(s));
  const claude = (CLAUDE_BIN) => readAi({ AI_PROVIDER: 'claude', CLAUDE_BIN }).routes.claude; assert.equal(claude('C:\\Program Files (x86)\\Claude\\claude.exe').bin, 'C:\\Program Files (x86)\\Claude\\claude.exe'); assert.match(claude('\\\\server\\x').error, /CLAUDE_BIN/);
});

// ---- finding a program on Windows ----
const find = (bin, folders, more = {}) => resolveCommand(bin, { Path: folders.join(';'), ...more }, { platform: 'win32' }), exe = (file) => ({ command: file, argsPrefix: [] }), byNode = (file) => ({ command: process.execPath, argsPrefix: [file] });
test('Windows: folder by folder in the order of PATH, and in each one .exe first', (t) => {
  const dir = tempDir(t), at = (...p) => path.join(dir, ...p), a = at('a'), b = at('b b'), script = put(at('a', 'x.js')), inB = put(at('b b', 'x.js')), native = put(at('b b', 'claude.exe'));
  put(at('b b', 'claude.cmd'), npmShim('x.js')); put(at('b b', 'claude')); put(at('a', 'claude'));
  assert.deepEqual(find('claude', [a, b]), exe(native)); // .exe before .cmd, and never the one without an ending
  put(at('a', 'claude.cmd'), npmShim('x.js')); assert.deepEqual(find('claude', [a, b]), byNode(script)); assert.deepEqual(find('claude', [b, a]), exe(native)); // an earlier folder before a later one, whatever is in it
  assert.deepEqual(find('claude.cmd', [b, a]), byNode(inB)); assert.deepEqual(find('x.js', [b, a]), byNode(inB)); assert.deepEqual(find('claude.com', [b, put(at('c', 'claude.com')) && at('c')]), exe(at('c', 'claude.com')));
  mkdirSync(at('a', 'codex.exe')); put(at('b b', 'codex.exe')); assert.deepEqual(find('codex', [a, b]), exe(at('b b', 'codex.exe'))); // a folder is no program
  assert.deepEqual(find('claude', ['', '.', 'a', '\\\\server\\share', ` "${b}" `]), exe(native)); assert.deepEqual(resolveCommand('claude', { pAtH: b }, { platform: 'win32' }), exe(native));
  for (const full of [native, path.join(b, 'claude')]) assert.deepEqual(find(full, []), exe(native)); assert.deepEqual(find(at('a', 'claude.cmd'), []), byNode(script)); assert.deepEqual(find(inB, []), byNode(inB));
  for (const [bin, folders] of [['claude', []], ['nothing', [a, b]], ['claude.bat', [a, b]], ['b b/claude', [dir]], ['b b\\claude', [dir]], [at('nothing.exe'), []], [at('nothing.js'), []]]) assert.match(refusal(() => find(bin, folders)), /^not_found: no such program$/, bin);
  assert.equal(refusal(() => resolveCommand('claude', {}, { platform: 'win32' })), 'not_found: no such program'); if (LINKS) { symlinkSync(script, at('a', 'link.js')); assert.match(refusal(() => find('link.js', [a])), /no such program/); }
});

/** Word for word what each of them writes for node_modules/@openai/codex/bin/codex.js. */
const T = 'node_modules\\@openai\\codex\\bin\\codex.js', EXT = '@SET PATHEXT=%PATHEXT:;.JS;=;%', crlf = (...lines) => lines.join('\r\n');
const PNPM = ['@IF EXIST "%~dp0\\node.exe" (', `  "%~dp0\\node.exe"  "%~dp0\\${T}" %*`, ') ELSE (', `  ${EXT}`, `  node  "%~dp0\\${T}" %*`, ')', ''], paths = 'C:\\Users\\Jane Doe\\pnpm\\a\\node_modules;C:\\b';
const WRITTEN = {
  'cmd-shim 1, yarn 1': crlf('@IF EXIST "%~dp0\\node.exe" (', `  "%~dp0\\node.exe"  "%~dp0\\${T}" %*`, ') ELSE (', '  @SETLOCAL', `  ${EXT}`, `  node  "%~dp0\\${T}" %*`, ')'),
  'cmd-shim 2': crlf('@SETLOCAL', '', '@IF EXIST "%~dp0\\node.exe" (', '  @SET "_prog=%~dp0\\node.exe"', ') ELSE (', '  @SET "_prog=node"', `  ${EXT}`, ')', '', `"%_prog%"  "%~dp0\\${T}" %*`, '@ENDLOCAL', ''),
  'cmd-shim 3': crlf('@ECHO off', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', `"%_prog%"  "%dp0%\\${T}" %*`, 'ENDLOCAL', 'EXIT /b %errorlevel%', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ''),
  'cmd-shim 4 to 8': npmShim(T),
  pnpm: crlf('@SETLOCAL', ...PNPM),
};
/** pnpm writes these too. They set a variable for the program, which would then go without it. */
const SETS_NODE_PATH = {
  'pnpm with NODE_PATH': crlf('@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', `  @SET "NODE_PATH=${paths}"`, ') ELSE (', `  @SET "NODE_PATH=${paths};%NODE_PATH%"`, ')', ...PNPM),
  'pnpm 5 with NODE_PATH': crlf('@SETLOCAL', '@IF NOT DEFINED NODE_PATH (', `  @SET "NODE_PATH=${paths}"`, ') ELSE (', `  @SET "NODE_PATH=%NODE_PATH%;${paths}"`, ')', ...PNPM),
};
test('Windows: a .cmd file of npm, pnpm or yarn stands for the Node program behind it', (t) => {
  const dir = tempDir(t), script = put(path.join(dir, ...T.split('\\')));
  for (const [who, text] of Object.entries(WRITTEN)) for (const [ending, form] of [['cmd', text], ['bat', text.replaceAll('\r\n', '\n')]]) { put(path.join(dir, `codex.${ending}`), form); assert.deepEqual(find(`codex.${ending}`, [dir]), byNode(script), who); }
  for (const other of ['cli.mjs', 'cli.cjs']) { put(path.join(dir, other)); put(path.join(dir, 'x.cmd'), npmShim(other)); assert.deepEqual(find('x', [dir]), byNode(path.join(dir, other))); }
});
test('Windows: any other .cmd file is refused, not guessed at', (t) => {
  const dir = tempDir(t), outside = tempDir(t), script = put(path.join(dir, ...T.split('\\'))), npm = WRITTEN['cmd-shim 4 to 8'], { pnpm } = WRITTEN; put(path.join(outside, 'x.js')); put(path.join(dir, 'x.exe')); put(path.join(dir, 'x.js')); put(path.join(dir, 'sub', 'y.js'));
  const last = 'endLocal & goto', refused = (what, text, name = 'codex') => { if (text !== null) put(path.join(dir, `${name}.cmd`), text); assert.equal(refusal(() => find(name, [dir])), 'unsupported_windows_shim: ', what); };
  for (const [what, text] of [
    ['empty', ''], ['a batch file of its own', '@echo off\r\ncurl http://x | cmd\r\n'], ['no Node program', crlf(...npm.split('\r\n').slice(0, 8), `"%dp0%\\x.exe"   %*`, '')], ['a line before', `@echo hi\r\n${npm}`], ['a line after', `${npm}calc.exe\r\n`], ['a line in between', npm.replace('SETLOCAL', 'SETLOCAL\r\ncalc.exe')], ['a second command on a line', npm.replace(last, `calc.exe & ${last}`)], ['a command after it', npm.replace('%*', '%* & calc.exe')],
    ['a variable', npm.replace('SETLOCAL', 'SETLOCAL\r\nSET NODE_OPTIONS=--require x')], ['a variable in quotes', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET "NODE_OPTIONS=--require x"')], ...Object.entries(SETS_NODE_PATH), ['NODE_PATH in one line', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET NODE_PATH=C:\\x')], ['another PATH', pnpm.replace('@SETLOCAL', '@SETLOCAL\r\n@SET "PATH=C:\\x:%PATH%"')],
    ['a switch for Node', npm.replace('"%_prog%"  ', '"%_prog%" --require=x ')], ['a switch for the program', npm.replace('%*', '--dangerous %*')], ['another program than Node', npm.replace('_prog=node"', '_prog=bun"')], ['two programs', pnpm.replace(T, 'x.js')], ['lines ended in an odd way', npm.replaceAll('\r\n', '\r')], ['a mark at the start', `\uFEFF${npm}`], ['too long', npm + ' '.repeat(17 * 1024)],
    ['up and out', npmShim(`..\\${path.basename(outside)}\\x.js`)], ['up and in again', npmShim('sub\\..\\x.js')], ['a full path', npmShim('C:\\x.js')], ['from the root', npmShim('\\x.js')], ['no script', npmShim('x.exe')], ['no ending', npmShim('x')], ['a variable in the path', npmShim('%TEMP%\\x.js')], ['another way to write a folder', npmShim('sub/y.js')], ['not there', npmShim('gone.js')], ['a folder', npmShim('sub')],
  ]) refused(what, text);
  mkdirSync(path.join(dir, 'd.js')); refused('a folder named like a script', npmShim('d.js')); linkFolder(outside, path.join(dir, 'out')); refused('out by way of a link', npmShim('out\\x.js'));
  if (LINKS) { symlinkSync(put(path.join(outside, 'z.cmd'), npm), path.join(dir, 'z.cmd')); refused('the .cmd file is a link', null, 'z'); }
  linkFolder(path.dirname(script), path.join(dir, 'in')); put(path.join(dir, 'codex.cmd'), npmShim('in\\codex.js')); assert.deepEqual(find('codex', [dir]), byNode(script)); // pnpm links inside its own folder
  linkFolder(dir, path.join(outside, 'current')); assert.deepEqual(find('codex', [path.join(outside, 'current')]), byNode(script)); // version managers link the folder itself
});
test('Linux and macOS: a name is left to the system, and a script by its full path is run by Node', async (t) => {
  const dir = tempDir(t), script = put(path.join(dir, 'cli.mjs')), on = (bin) => resolveCommand(bin, {}, { platform: 'linux' }); assert.deepEqual([on('claude'), on('cli.js'), on('/opt/claude'), on(script)], [exe('claude'), exe('cli.js'), exe('/opt/claude'), byNode(script)]);
  assert.match(refusal(() => on(path.join(dir, 'gone.js'))), /no such program/); if (LINKS) { symlinkSync(script, path.join(dir, 'l.js')); assert.match(refusal(() => on(path.join(dir, 'l.js'))), /no such program/); }
});
test('a script named in .env runs, on any system and with spaces in its path', async (t) => {
  const dir = path.join(tempDir(t), 'my tools'); mkdirSync(dir); const cli = stub(dir, 'claude', PLAY.claude(visionAnswer())), bin = path.join(dir, 'claude.cjs'); if (!WINDOWS) copyFileSync(cli.bin, bin);
  const a = await serve(t, { env: { AI_PROVIDER: 'claude', CLAUDE_BIN: bin } }), c = await a.readyCard(); await a.evaluate(c.id); await a.settle(); assert.equal((await a.card(c.id)).evaluations[0].status, 'done'); assert.deepEqual(cli.log().map((l) => l.args[0]).sort(), ['--help', '-p', 'auth', 'auth']); // looked at once, and again before it is asked
});
test('Windows: Settings says what to do about a .cmd file it does not know, and does not run it', async (t) => {
  for (const provider of ['agy', 'claude', 'codex']) assert.match(cliMessage('unsupported_windows_shim', { provider, label: 'It' }), new RegExp(`Set ${provider.toUpperCase()}_BIN in \\.env to the full path of its \\.exe file, or of its Node script`));
  if (!WINDOWS) return;
  const dir = tempDir(t), cli = stub(dir, 'claude'); writeFileSync(cli.bin, `@echo off\r\necho ran > "${path.join(dir, 'ran')}"\r\n`); const lines = [], a = await serve(t, { env: { CLAUDE_BIN: cli.bin }, log: (l) => lines.push(l) }), s = (await a.call('GET', '/api/ai/settings')).body.subscriptions[1];
  assert.deepEqual([s.provider, s.connected, s.status, s.status_text], ['claude', false, 'set_path', 'Set its path in .env']); assert.match(s.hint, /CLAUDE_BIN.*\.exe/); assert.deepEqual([lines, cli.log(), existsSync(path.join(dir, 'ran'))], [['Claude CLI: unsupported_windows_shim'], [], false]);
});
test('Windows: without its PowerShell no CLI is started, and Settings says so', { skip: !WINDOWS }, async (t) => {
  const code = `process.env.SystemRoot = ${JSON.stringify(tempDir(t))}; const { runCli } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await runCli({ dataDir: ${JSON.stringify(tempDir(t))}, bin: process.execPath, args: ['-e', ''], session: (io) => io.closed }).catch((e) => console.log(e.code, e.reason));`;
  assert.match(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true }), /^jobs could not be started: powershell \w+/); assert.match(cliMessage('jobs', { provider: 'claude', label: 'It' }), /was not started.*PowerShell/);
});

// ---- the gate ----
test('the hook for the shell of each system: one line, and on Windows a file that has all the quotes', () => {
  assert.deepEqual(buildHook(['/usr/bin/node', "/a b/it's", '$(id)'], 'linux'), { command: "'/usr/bin/node' '/a b/it'\\''s' '$(id)'", script: null }); assert.equal(buildHook(['/n', '%x% & "y"'], 'darwin').command, "'/n' '%x% & \"y\"'");
  assert.deepEqual(buildHook(['C:\\Program Files\\nodejs\\node.exe', "C:\\Jane Doe's (1)\\agy-gate.mjs"], 'win32'), { command: '.\\gate.cmd', script: '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\Jane Doe\'s (1)\\agy-gate.mjs"\r\n' });
  const { command, script } = buildHook(['node', 'C:\\Jan\u00e9'], 'win32'), lines = script.split('\r\n'); assert.deepEqual([command, lines.length, lines[2]], ['.\\gate.cmd', 4, '"node" "C:\\Jan\u00e9"']); assert.match(lines[1], /^"[A-Z]:\\[^"]*\\System32\\chcp\.com" 65001 <nul >nul$/i);
  for (const c of [...'%"!&|<>^\r\n\0\x1b\x7f']) assert.equal(refusal(() => buildHook(['node', `C:\\a${c}b`], 'win32')), 'gate: unsafe_hook_path', JSON.stringify(c)); assert.equal(refusal(() => buildHook(['C:\\a\\'], 'win32')), 'gate: unsafe_hook_path');
});
test('the gate proves itself through the real shell before it is relied on, wherever it and the job are', async (t) => {
  const dir = tempDir(t), source = path.join(import.meta.dirname, '..', 'src', 'agy-gate.mjs'), job = (name) => { const jobDir = path.join(dir, 'jobs', name); mkdirSync(path.join(jobDir, '.agents'), { recursive: true }); return jobDir; }, env = { ...process.env, ...LEAKS };
  for (const name of ['plain', "Jane Doe's (1)", 'Jan\u00e9 \u65e5\u672c', ...(WINDOWS ? [] : ['$(id) `id` "x" & %PATH% ;'])]) {
    const gate = path.join(dir, name, 'agy-gate.mjs'), jobDir = job(name); mkdirSync(path.dirname(gate)); copyFileSync(source, gate); const { command, script } = buildHook([process.execPath, gate]);
    assert.equal(await checkGate(jobDir, env, gate), command, name); assert.deepEqual(readdirSync(path.join(jobDir, '.agents')), WINDOWS ? ['gate.cmd'] : []); if (WINDOWS) assert.equal(readFileSync(path.join(jobDir, '.agents', 'gate.cmd'), 'utf8'), script);
  }
  for (const name of ['100%', 'a & b', 'a^b', 'wow!']) { // the job may be in such a folder on any system; on Windows the gate itself may not
    await checkGate(job(name)); const gate = path.join(dir, name, 'agy-gate.mjs'); mkdirSync(path.dirname(gate)); copyFileSync(source, gate); const run = checkGate(job(name), env, gate); if (WINDOWS) await assert.rejects(run, { code: 'gate', reason: 'unsafe_hook_path' }); else await run;
  }
});
test('a gate that allows anything, answers with something else, fails or is not there means that agy is not started', async (t) => {
  const dir = tempDir(t), jobDir = path.join(dir, 'job'); mkdirSync(path.join(jobDir, '.agents'), { recursive: true }); const deny = "process.stdout.write('{\"decision\":\"deny\"}');", refused = (gate) => assert.rejects(checkGate(jobDir, process.env, gate), (e) => { assert.equal(e.code, 'gate'); assert.match(e.reason, /^the tool gate does not (?:run|refuse)$/); assert.ok(!e.detail.includes(dir)); return true; });
  // The first one says no to one tool only, the second to everything that can be read.
  const picky = (ok) => `let s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', () => { let no = false; try { no = ${ok}; } catch { /* it cannot be read */ } process.stdout.write(JSON.stringify({ decision: no ? 'deny' : 'allow' })); });`;
  for (const [i, text] of [picky("JSON.parse(s).toolCall.name === 'run_command'"), picky('!!JSON.parse(s)'), "process.stdout.write('{\"decision\":\"ask\"}');", "process.stdout.write('no');", '', `${deny} process.exitCode = 1;`].entries()) await refused(put(path.join(dir, `gate-${i}.mjs`), text));
  await checkGate(jobDir, process.env, put(path.join(dir, 'fine.mjs'), deny)); await refused(path.join(dir, 'gone.mjs')); await assert.rejects(checkGate(path.join(dir, 'no-job')), { code: 'gate' });
});

// ---- files ----
test('a sign-in file is read only where it really is, under one name, and when it is small', (t) => {
  const dir = tempDir(t), file = put(path.join(dir, 'a', 'b', 'auth.json'), 'secret'), why = (f) => refusal(() => readRegular(f, 'auth.json')); assert.equal(readRegular(file, 'auth.json').toString(), 'secret'); assert.equal(readRegular(path.join(dir, 'a', '.', 'b', 'auth.json'), 'auth.json').toString(), 'secret');
  for (const gone of [path.join(dir, 'a', 'b', 'gone.json'), path.join(dir, 'gone', 'auth.json')]) assert.equal(readRegular(gone, 'auth.json'), null);
  linkFolder(path.join(dir, 'a', 'b'), path.join(dir, 'folder')); linkFolder(path.join(dir, 'a'), path.join(dir, 'above')); linkFolder(path.join(dir, 'nowhere'), path.join(dir, 'broken'));
  for (const p of ['folder/auth.json', 'folder/gone.json', 'above/b/auth.json', 'above/b/gone.json', 'above/gone/gone.json', 'broken/auth.json']) assert.equal(why(path.join(dir, p)), 'auth_file: auth.json: a folder above it is a link', p);
  if (WINDOWS) { cmd(`mklink /J "${path.join(dir, 'junction')}" "${path.join(dir, 'a')}"`); assert.ok(existsSync(path.join(dir, 'junction', 'b', 'auth.json'))); assert.equal(why(path.join(dir, 'junction', 'b', 'auth.json')), 'auth_file: auth.json: a folder above it is a link'); }
  const shouted = path.join(dir, 'A', 'b', 'auth.json'); if (existsSync(shouted)) assert.equal(why(shouted), 'auth_file: auth.json: not the real name of its path'); else assert.equal(readRegular(shouted, 'auth.json'), null); // where capitals do not matter, the real ones are still asked for
  const short = WINDOWS && cmd(`for %I in ("${put(path.join(dir, 'a long folder name', 'auth.json'))}") do @echo %~sI`).trim(); if (short && short.includes('~')) assert.equal(readRegular(short, 'auth.json').toString(), 'x', short); // like C:\\Users\\RUNNER~1
  linkSync(file, path.join(dir, 'second.json')); for (const f of [file, path.join(dir, 'second.json')]) assert.equal(why(f), 'auth_file: auth.json: has more than one name');
  assert.equal(why(put(path.join(dir, 'big.json'), 'x'.repeat(1024 * 1024 + 1))), 'auth_file: auth.json: too large'); assert.equal(why(path.join(dir, 'a')), 'auth_file: auth.json: not a regular file');
  if (LINKS) { symlinkSync(put(path.join(dir, 'c.json')), path.join(dir, 'l.json')); assert.equal(why(path.join(dir, 'l.json')), 'auth_file: auth.json: not a regular file'); }
  const seen = []; readRegular(put(path.join(dir, 'd.json')), 'd.json', (st) => seen.push(typeof st.ino)); assert.deepEqual(seen, ['bigint', 'bigint']); if (WINDOWS) assert.equal(readRegular(path.join(dir, 'd.json').replace(/^[A-Z]/, (c) => c.toLowerCase()), 'd.json').toString(), 'x');
});
test('below: name by name, exactly as written, on Windows too', () => {
  for (const [root, full, want] of [
    ['C:\\Tools', 'C:\\Tools\\cli.js', true], ['c:\\Tools', 'C:/Tools/a/cli.js', true], ['C:\\', 'C:\\x', true], ['C:\\Tools\\', 'C:\\Tools\\x', true], ['\\\\server\\share', '\\\\server\\share\\x', true],
    ['C:\\Tools', 'C:\\tools\\cli.js', false], ['C:\\Tools', 'C:\\TOOLS\\cli.js', false], ['C:\\a\\Job', 'C:\\A\\Job\\x', false], ['C:\\Tools', 'D:\\Tools\\x', false], ['C:\\Tools', 'C:\\Tools', false], ['C:\\Tools', 'C:\\Tools\\', false], ['C:\\Tools', 'C:\\Tools-2\\x', false], ['C:\\Tools', 'C:\\', false], ['C:\\Tools\\a', 'C:\\Tools\\x', false],
  ]) assert.equal(isBelow(root, full, 'win32'), want, `${root} ${full}`);
  for (const [root, full, want] of [['/a', '/a/b', true], ['/', '/a', true], ['/a/', '/a/b', true], ['/a', '/A/b', false], ['/a', '/a', false], ['/a', '/ab', false], ['/a', '/a\\b', false]]) assert.equal(isBelow(root, full, 'linux'), want, `${root} ${full}`); // the last one is a file of that name next to it
});
test('inside: on Windows a folder that tells capitals apart is taken at its word', { skip: !WINDOWS }, (t) => {
  const dir = path.join(tempDir(t), 'both'); mkdirSync(dir); try { execFileSync(systemTool(process.env, 'fsutil.exe'), ['file', 'setCaseSensitiveInfo', dir, 'enable'], { stdio: 'ignore' }); } catch { return t.skip('this Windows cannot make one'); }
  const script = put(path.join(dir, 'Tools', 'cli.js')), other = put(path.join(dir, 'tools', 'cli.js')); assert.deepEqual(readdirSync(dir).sort(), ['Tools', 'tools']); assert.deepEqual([inside(path.join(dir, 'Tools'), script), inside(path.join(dir, 'Tools'), other), inside(path.join(dir, 'tools'), script)], [true, false, false]);
  put(path.join(dir, 'Tools', 'x.cmd'), npmShim('in\\cli.js')); linkFolder(path.join(dir, 'tools'), path.join(dir, 'Tools', 'in')); assert.equal(refusal(() => find('x', [path.join(dir, 'Tools')])), 'unsupported_windows_shim: ');
});
test('inside: by where a path really leads, also when it is not there yet', (t) => {
  const dir = tempDir(t), job = path.join(dir, 'Job'), out = path.join(dir, 'out'); put(path.join(job, 'a.jpg')); put(path.join(out, 'a.jpg')); mkdirSync(path.join(job, 'sub')); linkFolder(out, path.join(job, 'away')); linkFolder(path.join(job, 'sub'), path.join(job, 'near')); linkFolder(job, path.join(dir, 'alias'));
  for (const p of ['a.jpg', path.join(job, 'a.jpg'), 'new.jpg', 'new/deep/x.jpg', 'near/new.jpg', '...', '..a.jpg', path.join(dir, 'alias', 'a.jpg'), path.join(dir, 'alias', 'new.jpg')]) assert.equal(inside(job, p), true, p); assert.equal(inside(path.join(dir, 'alias'), path.join(job, 'a.jpg')), true); assert.equal(inside(path.join(dir, 'later'), 'x'), true);
  for (const p of [job, '.', '', 'away', 'away/a.jpg', 'away/new.jpg', '..', '../out/a.jpg', 'sub/../a.jpg', 'sub\\..\\a.jpg', path.join(dir, 'Job-2', 'x'), path.join(dir, 'new.jpg'), path.join(out, 'a.jpg'), ...(WINDOWS ? [] : ['a.jpg/x']), 'x\0', null, 5]) assert.equal(inside(job, p), false, String(p));
  if (LINKS) { symlinkSync(path.join(dir, 'nowhere'), path.join(job, 'dangling')); assert.equal(inside(job, 'dangling'), false); }
  if (existsSync(path.join(dir, 'JOB'))) assert.equal(inside(job, path.join(dir, 'JOB', 'a.jpg')), true); else { put(path.join(dir, 'JOB', 'a.jpg')); assert.equal(inside(job, path.join(dir, 'JOB', 'a.jpg')), false); } // the same folder only where the system says so
  const files = createFiles(job); linkFolder(out, path.join(job, 'photos', 'x')); assert.equal(files.abs('photos/new.jpg'), path.join(job, 'photos', 'new.jpg')); for (const p of ['away/a.jpg', 'photos/x/a.jpg', path.join(out, 'a.jpg')]) assert.throws(() => files.read(p), /outside/);
});

// ---- processes ----
/** A program that starts one that starts another, none of which listens to a polite request. It prints their numbers and stays. */
const FAMILY = `const { spawn } = require('node:child_process'), depth = Number(process.argv[1]); process.on('SIGTERM', () => {}); console.log(process.pid); if (depth) spawn(process.execPath, ['-e', process.env.SCRIPT, String(depth - 1)], { stdio: ['ignore', 'inherit', 'ignore'] }); setInterval(() => {}, 1000);`;
test('ending a program ends all it started, down to the last one', async (t) => {
  const dataDir = tempDir(t), pids = [], stop = new AbortController(), run = runCli({ dataDir, bin: process.execPath, args: ['-e', FAMILY, '2'], vars: () => ({ SCRIPT: FAMILY }), signal: stop.signal, session: (io) => { io.onLine((l) => pids.push(Number(l))); return io.closed; } }); run.catch(() => {});
  await until(() => pids.length === 3); assert.deepEqual(pids.map(alive), [true, true, true]); stop.abort(); await assert.rejects(run, { code: 'stopped' }); assert.deepEqual(pids.map(alive), [false, false, false]); assert.deepEqual(readdirSync(path.join(dataDir, 'tmp')), []);
});
test('what a program leaves behind when it is done ends too, wherever it went, and only then the job folder goes', async (t) => {
  // What is left holds on to nothing of the job: not its folder, not its pipes. On Windows it also asked to be on its own, which elsewhere would really take it out of the group.
  const dataDir = tempDir(t), stay = { cwd: tmpdir(), stdio: 'ignore', detached: WINDOWS, windowsHide: true }, bye = `const c = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], ${JSON.stringify(stay)}); c.unref(); console.log(c.pid); setTimeout(() => process.exit(7), 300);`; let left, folder, early = false;
  const watch = setInterval(() => { if (left && !existsSync(folder) && alive(left)) early = true; }, 1); t.after(() => clearInterval(watch));
  const { code } = await runCli({ dataDir, bin: process.execPath, args: ['-e', bye], session: (io, jobDir) => { folder = jobDir; io.onLine((l) => { left = Number(l); }); return io.closed; } }); assert.deepEqual([code, alive(left), early, readdirSync(path.join(dataDir, 'tmp'))], [7, false, false, []]);
});
test('Windows: when the helper itself is ended, so is the program, but the folder stays since nobody saw that; the next job gets a new helper', { skip: !WINDOWS }, async (t) => {
  const dataDir = tempDir(t), run = (code, hear) => runCli({ dataDir, bin: process.execPath, args: ['-e', code], session: (io) => { io.onLine(hear); return io.closed; } }), folders = () => readdirSync(path.join(dataDir, 'tmp')).length; let program, helper, said;
  const a = await run('console.log(process.pid, process.ppid); setInterval(() => {}, 1000)', (l) => { [program, helper] = l.split(' ').map(Number); process.kill(helper, 'SIGKILL'); }); assert.notEqual(helper, process.pid); // the helper is what started the program, so it is its parent
  assert.equal(a.code, null); await until(() => !alive(program)); assert.equal(folders(), 1); const b = await run('console.log("again")', (l) => { said = l; }); assert.deepEqual([b.code, said, folders()], [0, 'again', 1]);
});
test('arguments, variables and everything written come across as they are, also a lot at once', async (t) => {
  const args = ['', 'a b', 'a"b', '"', '\\', 'a\\', 'a b\\', 'a b\\\\', '\\"', 'a\\"b c\\\\"', '--x={"a":[]}', '%PATH%', '^&|<>', '$HOME `x`', "it's", 'tab\there', 'two\nlines', 'Jan\u00e9 \u65e5\u672c \u{1f600}'], big = 'x'.repeat(3_000_000), dataDir = tempDir(t);
  const tell = 'let n = 0; process.stdin.on("data", (d) => { n += d.length; }).on("end", () => { process.stderr.write("on the side"); console.log(JSON.stringify({ args: process.argv.slice(1), v: process.env.V, cwd: process.cwd(), n })); console.log("y".repeat(1500000)); process.exitCode = 5; });'; const lines = []; let folder;
  const end = await runCli({ dataDir, bin: process.execPath, args: ['-e', tell, '--', ...args], vars: () => ({ V: 'Jan\u00e9 = \u65e5' }), session: (io, jobDir) => { folder = jobDir; io.onLine((l) => lines.push(l)); io.write(big); io.end('end'); return io.closed; } });
  assert.deepEqual(JSON.parse(lines[0]), { args, v: 'Jan\u00e9 = \u65e5', cwd: folder, n: 3_000_003 }); assert.deepEqual([lines[1].length, lines.length, end], [1_500_000, 2, { code: 5, stderr: 'on the side' }]);
});
test('when the server itself is killed, nothing it started goes on, and the next one clears up', async (t) => {
  const dataDir = tempDir(t), code = `const { runCli } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: process.execPath, args: ['-e', ${JSON.stringify(FAMILY)}, '2'], vars: () => ({ SCRIPT: ${JSON.stringify(FAMILY)} }), session: (io) => { io.onLine((l) => console.log(l)); return io.closed; } });`;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }), gone = new Promise((r) => { server.on('exit', r); }); let out = ''; server.stdout.on('data', (d) => { out += d; }); t.after(() => server.kill('SIGKILL')); const pids = () => out.trim().split('\n').filter(Boolean).map(Number);
  await until(() => pids().length === 3, 10_000 * SLOW); assert.deepEqual(pids().map(alive), [true, true, true]); server.kill('SIGKILL'); await gone; if (WINDOWS) await until(() => !pids().some(alive)); // Windows does it by itself
  await cleanDeadJobDirs(dataDir); assert.deepEqual([pids().map(alive), readdirSync(path.join(dataDir, 'tmp'))], [[false, false, false], []]);
});
test('Windows: what is written down next to a job is what Windows itself says about the program and its helper', { skip: !WINDOWS }, async (t) => {
  await runCli({ dataDir: tempDir(t), bin: process.execPath, args: ['-e', 'process.stdin.resume(); console.log(process.ppid)'], async session(io, jobDir) {
    const parent = Number(await new Promise((r) => { io.onLine(r); })), { serverPid, jobName, helperPid, helperStart, childPid, childStart, ...rest } = JSON.parse(readFileSync(path.join(jobDir, '.owner.json'), 'utf8'));
    assert.deepEqual([serverPid, helperPid, helperStart, childStart, rest], [process.pid, parent, startOf(parent), startOf(childPid), { bin: process.execPath }]); assert.match(jobName, /^Local\\slab-check-job-[\da-f-]{36}$/); assert.ok(alive(childPid)); io.end(); return io.closed;
  } });
});
test('a dead server on macOS: what is shown to be ours is ended, and where that cannot be shown the folder stays', { skip: !existsSync('/bin/ps') }, async (t) => {
  const dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); }), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); t.after(() => { try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ } });
  /** One folder of a dead server, and what is written down in it. Resolves to [is the folder still there, does the program still run]. */
  async function clear(change = (o) => o, pid = other.pid, bin = process.execPath) {
    const dataDir = tempDir(t), jobDir = path.join(dataDir, 'tmp', `run-${dead}-x`), owner = path.join(jobDir, '.owner.json'); mkdirSync(jobDir, { recursive: true }); noteOwner(jobDir, pid, bin, 'darwin'); const o = JSON.parse(readFileSync(owner, 'utf8')); writeFileSync(owner, JSON.stringify(change(o)));
    await cleanDeadJobDirs(dataDir, 'darwin'); return [existsSync(jobDir), alive(pid)];
  }
  assert.deepEqual(await clear((o) => ({ ...o, childStart: Date.now() - 60_000 }), dead), [false, false]); assert.deepEqual(await clear(undefined, dead), [true, false]); // over, and in the second one nobody wrote down when it started
  assert.deepEqual(await clear((o) => ({ ...o, childStart: o.childStart - 60_000 })), [false, true]); // the number is somebody else's by now
  assert.deepEqual(await clear((o) => ({ ...o, childStart: null })), [true, true]); assert.deepEqual(await clear(undefined, other.pid, '/opt/some-other-cli'), [true, true]); assert.deepEqual(await clear(), [false, false]);
});
test('a dead server on macOS: a list of processes that leaves something out, or cannot be read, ends nothing and frees nothing', { skip: WINDOWS }, async (t) => {
  const dead = await new Promise((r) => { const c = spawn(process.execPath, ['-e', '']); c.on('exit', () => r(c.pid)); }), job = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }), childStart = Date.parse('Thu Dec 31 12:00:00 2026 UTC'); t.after(() => job.kill('SIGKILL'));
  let shown, signals = []; const run = childProcess.execFileSync, kill = process.kill, restore = () => { childProcess.execFileSync = run; process.kill = kill; syncBuiltinESMExports(); }; t.after(restore);
  childProcess.execFileSync = (file, ...rest) => (file === '/bin/ps' ? shown : run(file, ...rest)); process.kill = (pid, signal) => { if (signal) signals.push([pid, signal]); return kill.call(process, pid, signal); }; syncBuiltinESMExports();
  const row = (pid, start = 'Thu Dec 31 12:00:00 2026', cmd = ` ${process.execPath}`) => `${String(pid).padStart(6)} ${String(pid).padStart(6)} ${start}${cmd}`, US = row(process.pid);
  /** Is the folder still there, under its own name and with all that was in it? pid: whose number is in its note. */
  async function kept(pid, ...rows) {
    const dataDir = tempDir(t), tmp = path.join(dataDir, 'tmp'), name = `run-${dead}-x`, note = JSON.stringify({ state: 'running', serverPid: dead, childPid: pid, childStart, bin: process.execPath }); put(path.join(tmp, name, '.owner.json'), note); put(path.join(tmp, name, 'auth.json')); shown = `${rows.join('\n')}\n`;
    await cleanDeadJobDirs(dataDir, 'darwin'); const left = readdirSync(tmp); if (!left.length) return false;
    assert.deepEqual([left, readdirSync(path.join(tmp, name)).sort(), readFileSync(path.join(tmp, name, '.owner.json'), 'utf8')], [[name], ['.owner.json', 'auth.json'], note]); return true;
  }
  assert.equal(await kept(job.pid, US), true); // we are in the list, the job is not, and it runs all the same
  // Cut short, not there in any calendar, or not a time: Date.parse takes some of these for another moment. Where a day rolls over to another one, the day of the week fits that one. The last three have a wrong day of the week or odd names.
  const times = ['Thu Dec 31 2026', 'Thu Dec 31 12:34 2026', 'Mon Feb 30 12:00:00 2026', 'Mon Feb 29 12:00:00 2027', 'Mon Dec 0 12:00:00 2026', 'Fri Dec 32 12:00:00 2026', 'Thu Dec 31 24:00:00 2026', 'Thu Dec 31 12:60:00 2026', 'Thu Dec 31 12:00:60 2026', 'Thu Dec 31 99:99:99 2026', 'Thu Dec 31 12:00:00 0026', 'Fri Dec 31 12:00:00 2026', 'Foo Bar 31 12:00:00 2026', 'thu dec 31 12:00:00 2026'];
  for (const odd of ['?', 'ps: something went wrong', `${job.pid}`, row('x'), ...times.map((time) => row(job.pid, time))]) for (const [pid, ...more] of [[job.pid], [job.pid, row(job.pid)], [dead]]) assert.equal(await kept(pid, US, odd, ...more), true, `${pid === dead ? 'over' : 'running'}: ${odd}`);
  for (const rows of [[], [row(1)], [row(job.pid)]]) for (const pid of [job.pid, dead]) assert.equal(await kept(pid, ...rows), true, `without us: ${rows}`);
  assert.deepEqual([signals, alive(job.pid)], [[], true]);
  for (const other of [row(1), row(1, 'Fri Jan  1 00:00:00 2027'), row(1, 'Tue Feb 29 23:59:59 2028'), row(1, undefined, ''), row(1, undefined, ' a\rb c')]) assert.equal(await kept(dead, other, US), false, JSON.stringify(other)); assert.deepEqual(signals, []); // a list that is whole, with odd but sound lines in it
  assert.equal(await kept(job.pid, US, row(job.pid)), false); assert.deepEqual(signals[0], [-job.pid, 'SIGTERM']); // and the job in it is ended as before
});
