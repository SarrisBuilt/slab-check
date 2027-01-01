// What the tests need from the system they run on, and stand-ins for agy, claude and codex: small Node programs written into a temp folder.
// No real CLI, account or network is involved.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const WINDOWS = process.platform === 'win32';
/** Can links to files be made here? Windows leaves that to some users only. */
export const LINKS = !WINDOWS || (() => { const dir = mkdtempSync(path.join(tmpdir(), 'slab-link-')); try { symlinkSync(process.execPath, path.join(dir, 'x')); return true; } catch { return false; } finally { rmSync(dir, { recursive: true, force: true }); } })();
/** For limits on time: starting a program takes longer elsewhere, on the machines that test this most of all. */
export const SLOW = process.platform === 'linux' ? 1 : 5;
/** The mode of a file that only we can read. Windows has no such bits, and always says this. */
export const PRIVATE = WINDOWS ? 0o666 : 0o600;
/** The variables a program needs to start at all here. */
export const systemEnv = () => (WINDOWS ? { Path: process.env.Path, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } : { PATH: process.env.PATH });

const later = [];
process.on('exit', () => { for (const dir of later) try { rmSync(dir, { recursive: true, force: true }); } catch { /* still in use; it is the system's own temporary folder */ } });
/** By its real name: on macOS and Windows the temporary folder usually goes by another one. */
export function tempDir(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'slab-test-')));
  if (WINDOWS) later.push(dir); else t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })); // Windows removes nothing that is still open
  return dir;
}
/** When Windows made a process, as .NET reads it: the other way to the number that the job objects go by. */
export const startOf = (pid) => execFileSync(`${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', `[Diagnostics.Process]::GetProcessById(${Number(pid)}).StartTime.ToFileTimeUtc()`], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', windowsHide: true }).trim();
/** Does it still run? One that is over and only waits to be counted (Linux) does not. */
export function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  return process.platform !== 'linux' || !/^State:\s+Z/m.test((() => { try { return readFileSync(`/proc/${pid}/status`, 'utf8'); } catch { return 'State: Z'; } })());
}
/** What npm writes on Windows for a Node program, word for word (cmd-shim 8). script: where that is, seen from the .cmd file. */
export const npmShim = (script) => ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, ''].join('\r\n');

/** Runs inside the stand-in. It writes down how it was called, then plays its part as `play` (set by the test) says. */
const HEAD = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), here = __dirname, args = process.argv.slice(2);
const play = JSON.parse(fs.readFileSync(path.join(here, 'play.json'), 'utf8'));
const note = (o) => fs.appendFileSync(path.join(here, 'log.jsonl'), JSON.stringify(o) + '\\n');
const say = (o) => process.stdout.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\\n');
const files = {}; for (const f of fs.readdirSync('.', { recursive: true, withFileTypes: true })) if (f.isFile() && !f.name.startsWith('.owner.json')) { const p = path.join(f.parentPath, f.name); files[path.relative('.', p).replaceAll('\\\\', '/')] = { text: fs.readFileSync(p, 'latin1'), mode: fs.statSync(p).mode & 0o777 }; }
const stay = () => setInterval(() => {}, 1000);
let stdin = ''; process.stdin.setEncoding('utf8');
const about = { args, env: process.env, cwd: process.cwd(), files };
if (args.includes('--help') || args[0] === 'features') { note({ ...about, probe: true }); process.stdout.write(args[0] === 'features' ? play.features : play.help); process.exitCode = play.helpExit || 0; }
else if (['auth', 'login'].includes(args[0])) {
  note({ ...about, check: true }); const out = typeof play.auth === 'string' ? play.auth : JSON.stringify(play.auth, null, 2);
  (args[0] === 'login' ? process.stderr : process.stdout).write(out + '\\n'); process.exitCode = play.authExit || 0;
} else `;
const ONE_SHOT = `
process.stdin.on('data', (d) => { stdin += d; }).on('end', () => {
  note({ ...about, stdin });
  process.stderr.write(play.stderr || ''); (play.lines || []).forEach(say); if (play.stay) stay(); else process.exitCode = play.exit || 0;
});`;
const AGY = `
if (args[0] === 'usage') { note({ ...about, check: true }); say(play.usage); process.exitCode = play.usageExit || 0; } else {
  note({ ...about, acp: true });
  const reply = (id, result) => say({ jsonrpc: '2.0', id, result }), update = (u) => say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-1', update: u } });
  let asked;
  const answer = () => { for (const [messageId, text] of play.chunks) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }); reply(asked, { stopReason: play.stopReason || 'end_turn' }); };
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line); note({ got: m });
    if (m.method === 'initialize') reply(m.id, { protocolVersion: 1 });
    if (m.method === 'session/new') reply(m.id, { sessionId: 's-1', models: { availableModels: play.models }, _meta: { antigravity: { tier: { id: play.tier } } } });
    if (m.method === 'session/set_model') reply(m.id, {});
    if (m.method === 'session/prompt') { asked = m.id;
      if (play.hook) { // run the way agy does: from the folder its hooks.json is in, on Windows with whatever quotes Node puts in
        const [{ matcher, hooks: [hook] }] = JSON.parse(files['.agents/hooks.json'].text)['slab-check-gate'].PreToolUse, [shell, flag] = process.platform === 'win32' ? [process.env.SystemRoot + '\\\\System32\\\\cmd.exe', '/c'] : ['/bin/sh', '-c'];
        const said = require('node:child_process').spawnSync(shell, [flag, hook.command], { cwd: '.agents', input: play.hook, encoding: 'utf8', windowsHide: true }); note({ hook: [matcher, said.status, said.stdout] });
      }
      if (play.exit) return process.stderr.write(play.stderr, () => process.exit(play.exit));
      if (play.tool) { update(play.tool); if (play.stay) return; }
      if (play.permission) say({ jsonrpc: '2.0', id: 'ask-1', method: 'session/request_permission', params: { toolCall: { name: 'run_command' }, options: play.permission.options } }); else answer(); }
    if (m.id === 'ask-1' && m.result) answer();
  });
}`;

/** The options in the help of each program, laid out like the real ones. */
export const HELP = {
  agy: 'Usage: agy acp [flags]\n\nFlags:\n  --agent                           Agent for the ACP session\n  --include-default-customizations  Include default customizations (default true)\n',
  claude: `Usage: claude [options]\n\nOptions:\n  --allowedTools, --allowed-tools <tools...>  Tools to allow\n${['--effort <level>', '--tools <tools...>', '--setting-sources <sources>', '--safe-mode', '--strict-mcp-config', '--mcp-config <configs...>', '--permission-mode <mode>', '--permission-prompts <target>', '--json-schema <schema>', '--no-session-persistence', '--disable-slash-commands'].map((o) => `  ${o.padEnd(38)}What it does, see\n${' '.repeat(40)}--other-option for more\n`).join('')}`,
  codex: `Usage: codex exec [OPTIONS] [PROMPT]\n\nOptions:\n${['    --disable <FEATURE>', '-s, --sandbox <SANDBOX_MODE>', '    --skip-git-repo-check', '    --ephemeral', '    --ignore-user-config', '    --ignore-rules', '    --output-schema <FILE>', '    --json'].map((o) => `  ${o}\n          What it does\n\n`).join('')}`,
};
/** A token with this text as its payload, and as its header if that is given too. */
export const jwt = (payload, header = '{"alg":"RS256","typ":"JWT"}') => `${[header, payload].map((s) => Buffer.from(s).toString('base64url')).join('.')}.c2lnbmF0dXJl`;
/** Writes the file codex keeps its sign-in in. o changes what is in it. */
export function codexSignIn(home, o = {}, mode = 0o600) {
  const token = jwt(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 5 * 86_400 })), file = path.join(home, 'auth.json');
  rmSync(file, { force: true }); writeFileSync(file, typeof o === 'string' ? o : JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { access_token: token, refresh_token: 'pretend' }, last_refresh: new Date().toISOString(), ...o })); chmodSync(file, mode); return file;
}
/** An account no browser may ever hear about. */
export const EMAIL = 'someone@example.com';
/** { bin, play(o), log(), ... }: play changes what the next run does, log lists what was seen so far: probes() its options, checks() its account, runs() the rest, got() what agy was told. */
export function stub(dir, name, first = {}) {
  const at = (f) => path.join(dir, f), bin = at(WINDOWS ? `${name}.cmd` : name), text = HEAD + (name === 'agy' ? AGY : ONE_SHOT); let now = { help: HELP[name], ...SIGNED_IN[name] };
  if (WINDOWS) { writeFileSync(at(`${name}.cjs`), text); writeFileSync(bin, npmShim(`${name}.cjs`)); } else writeFileSync(bin, text, { mode: 0o755 }); // the way a real one gets there: a script that starts itself, or npm's .cmd file next to a script
  const play = (o) => { now = { ...now, ...o }; writeFileSync(at('play.new'), JSON.stringify(now)); renameSync(at('play.new'), at('play.json')); }; play(first);
  const log = () => (existsSync(at('log.jsonl')) ? readFileSync(at('log.jsonl'), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : []);
  return { bin, play, log, probes: () => log().filter((l) => l.probe), checks: () => log().filter((l) => l.check), runs: () => log().filter((l) => l.args && !l.probe && !l.check), got: () => log().filter((l) => l.got).map((l) => l.got),
    /** How many questions about a card it was sent. */
    asked: () => log().filter((l) => l.stdin !== undefined || l.got?.method === 'session/prompt').length };
}
export const usage = (...left) => ({ status: 'SUCCESS', command: { data: { groups: [{ name: 'Gemini Models', buckets: left.map((remaining_fraction) => ({ window: 'weekly', remaining_fraction })) }, { name: 'Third-Party Models' }] } } });
/** A program that is signed in to a subscription. */
const SIGNED_IN = {
  agy: { usage: usage(0.9, 0.5), tier: 'ws-gemini-teams-premium-tier', models: [{ name: 'Gemini Helium (High)', modelId: 'gemini-helium-high' }, { name: 'Gemini Neon (Medium)', modelId: 'gemini-neon-medium' }, { name: 'Other Maker', modelId: 'other-1' }, { name: 'Gemini Orchestrator (High)', modelId: 'gemini-orchestrator-high' }] },
  claude: { auth: { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: EMAIL } },
  codex: { auth: 'Logged in using ChatGPT', features: ['apps', 'hooks', 'plugins', 'shell_tool', 'view_image'].map((f) => `${f.padEnd(40)} stable             true\n`).join('') },
};
/** What a well-behaved run looks like, for each program. */
export const PLAY = {
  agy: (a) => ({ chunks: [['m1', 'Looking at the card.'], ['m2', '```json\n'], ['m2', `${JSON.stringify(a)}\n\`\`\``], ['m3', ' ']] }),
  claude: (a) => ({ lines: [{ type: 'system', subtype: 'init' }, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput', input: a }] } }, { type: 'result', subtype: 'success', is_error: false, result: '', structured_output: a }] }),
  codex: (a) => ({ lines: [{ type: 'thread.started' }, { type: 'item.completed', item: { type: 'reasoning', text: 'hm' } }, { type: 'item.completed', item: { type: 'agent_message', text: 'Working on it.' } }, { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(a) } }, { type: 'turn.completed' }] }),
};
export const jobDirs = (dataDir) => { try { return readdirSync(path.join(dataDir, 'tmp')); } catch { return []; } };
