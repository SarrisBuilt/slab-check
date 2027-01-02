import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVision } from '../src/ai.mjs';
import { CliError, childEnv, cleanDeadJobDirs, killGroup, noteBox, noteUnused, runCli } from '../src/cli-exec.mjs';
import { createCli, forgetLooks } from '../src/cli-providers.mjs';
import { defaultModel, readAi } from '../src/config.mjs';
import { openDb } from '../src/db.mjs';
import { SCHEMA, SYSTEM, forAnthropic } from '../src/prompts.mjs';
import { EMAIL, HELP, PLAY, codexSignIn, jobDirs, jwt, stub, usage } from '../support/cli-stubs.mjs';
import { LINKS, PRIVATE, SLOW, WINDOWS, alive, systemEnv, tempDir, until, visionAnswer } from '../support/helpers.mjs';

const PHOTOS = [{ id: 'id-front', slot: 'front', label: '', mime: 'image/jpeg', data: 'RlJPTlQ=' }, { id: 'id-side', slot: 'edge_side', label: 'Top\nedge', mime: 'image/png', data: 'U0lERQ==' }];
const LABELS = ['Photo id-front | Slot: front | Label: none', 'Photo id-side | Slot: edge_side | Label: Top edge'];
const CARD = { title: 'Test card', category: '', set_name: '', card_year: '', is_foil: false };
const SECRETS = Object.fromEntries(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_API_KEY', 'CODEX_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'APP_PASSWORD', 'XDG_SECRET_KEY'].map((k) => [k, `not-real-${k}`]));
const failure = async (p) => { try { await p; } catch (e) { return e; } throw new Error('it did not fail'); };

/** One question straight to a program, past the routes: whatever they once saw, a run has to check everything again by itself. */
function setup(t, provider, play = {}, env = {}, more = {}) {
  const home = tempDir(t), dataDir = tempDir(t), cli = stub(tempDir(t), provider, { ...PLAY[provider](visionAnswer()), ...play }), db = openDb(':memory:'); t.after(() => db.close()); codexSignIn(home);
  const base = { ...systemEnv(), HOME: home, LANG: 'C', TERM: 'dumb', XDG_CONFIG_HOME: home, CODEX_HOME: home, ...SECRETS };
  const ai = readAi({ ...SECRETS, AI_PROVIDER: provider, [`${provider.toUpperCase()}_BIN`]: cli.bin, ...env }), config = ai.routes[provider]; assert.equal(ai.state, 'ready', ai.error);
  const program = createCli({ ai: config, dataDir, env: base }), vision = createVision({ routes: { config: () => config, ask: (_, q) => program.ask(q) }, db, secrets: ai.secrets, monthlyBudgetUsd: 0.0001, fetchImpl: () => { throw new Error('no HTTP here'); }, ...more });
  const inspect = ({ model = defaultModel(config), effort = null, ...o } = {}) => vision.inspect({ route: { mode: 'subscription', provider, model, effort }, evaluationId: 'e1', card: CARD, centering: { mode: 'unmeasured' }, photos: PHOTOS, ...o });
  return { cli, vision, inspect, program, home, base, dataDir, spend: () => db.get('SELECT count(*) n FROM spend_events').n, clean: () => assert.deepEqual(jobDirs(dataDir), []) };
}
const ANSWERED = 'A clean card.';
/** It failed with this code, no question ever reached the program, and nothing about the account is in what is said or logged. */
async function unsent(a, code, words) {
  const e = await failure(a.inspect()); assert.equal(e.code, code, `${e.code}: ${e.detail}`); if (words) assert.match(e.message, words); assert.ok(!`${e.message} ${e.detail}`.includes(EMAIL) && !/not-real|pretend/.test(`${e.message} ${e.detail}`)); assert.equal(a.cli.asked(), 0, 'nothing may be sent'); a.clean(); return e;
}
const checkEnv = (env, provider) => { assert.deepEqual(Object.keys(env).map((k) => k.toUpperCase()).filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort(), ['HOME', 'LANG', 'PATH', 'TERM', 'XDG_CONFIG_HOME', ...(provider === 'codex' ? ['CODEX_HOME'] : []), ...(WINDOWS ? ['SYSTEMROOT', 'TEMP', 'TMP', ...(provider === 'agy' && env.USERPROFILE ? ['USERPROFILE'] : [])] : [])].sort()); assert.doesNotMatch(JSON.stringify(env), /not-real/); };

// ---- the supervisor ----
const node = (dataDir, code, o = {}) => runCli({ dataDir, bin: process.execPath, prepare: () => ['-e', code], session: async (io) => { const lines = []; io.onLine((l) => lines.push(l)); io.end('in'); const { code: exit, stderr } = await io.closed; return { lines, exit, stderr }; }, ...o });
/** Starts something that ignores a polite request to stop and keeps our stderr open, says its number, and waits. */
const FAMILY = "const c = require('child_process').spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)\"], { stdio: ['ignore', 'pipe', 'inherit'] }); c.stdout.once('data', () => console.log(c.pid));";

test('only the listed variables reach a program', () => {
  const base = { ...SECRETS, HOME: 'h', PATH: 'p', LOGNAME: 'l', TMPDIR: 't', XDG_STATE_HOME: 's', XDG_RUNTIME_DIR: 'r', CODEX_HOME: 'c', NODE_OPTIONS: 'n' };
  for (const system of ['linux', 'darwin']) assert.deepEqual(childEnv(base, {}, system), { HOME: 'h', PATH: 'p', LOGNAME: 'l', TMPDIR: 't', XDG_STATE_HOME: 's' }); assert.deepEqual(childEnv({ HOME: 'h', CODEX_HOME: 'c' }, { CODEX_HOME: 'ours' }), { HOME: 'h', CODEX_HOME: 'ours' });
});
test('a run has a private folder, whole lines, the end of stderr, and leaves nothing behind', async (t) => {
  const dataDir = tempDir(t); let seen;
  const code = "process.stdout.write('one\\ntw'); setTimeout(() => { process.stdout.write('o\\nlast'); process.stderr.write('x'.repeat(20000) + 'END'); process.exitCode = 3; }, 30)";
  const out = await node(dataDir, '', { prepare: (dir) => { seen = { dir, mode: statSync(dir).mode & 0o777 }; return ['-e', code]; } });
  assert.deepEqual([out.lines, out.exit, out.stderr.length], [['one', 'two', 'last'], 3, 8192]); assert.match(out.stderr, /END$/); if (!WINDOWS) assert.equal(seen.mode, 0o700); assert.match(path.relative(dataDir, seen.dir), new RegExp(`^tmp[\\\\/]run-${process.pid}-[0-9a-f-]{36}$`)); assert.deepEqual(jobDirs(dataDir), []);
});
test('a step before the run shares its folder, its variables and its end, and a relative data folder works', async (t) => {
  const dataDir = tempDir(t), say = (what) => ['-e', `console.log(process.cwd(), process.env.X, ${JSON.stringify(what)})`], session = async (io) => { const lines = []; io.onLine((l) => lines.push(l)); io.end(); await io.closed; return lines; }; let first, folder;
  const o = { dataDir: path.relative(process.cwd(), dataDir), session, vars: (dir) => ({ X: path.join(dir, 'x') }), prepare: async (dir, step) => { folder = dir; first = await step({ args: say('one') }); assert.ok(existsSync(dir)); return say('two'); } };
  assert.deepEqual([await node(dataDir, '', o), first], ['two', 'one'].map((what) => [`${folder} ${path.join(folder, 'x')} ${what}`])); assert.deepEqual(jobDirs(dataDir), []);
  const e = await failure(node(dataDir, '', { ...o, prepare: (dir, step) => step({ args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 300 }) })); assert.equal(e.code, 'timeout'); assert.deepEqual(jobDirs(dataDir), []);
});
test('our own exit ends what is running, and leaves its folder for the next start', async (t) => {
  const dataDir = tempDir(t), cli = stub(tempDir(t), 'claude', { stay: true, lines: [] }), exec = new URL('../src/cli-exec.mjs', import.meta.url).href;
  const server = spawn(process.execPath, ['--input-type=module', '-e', `import { runCli } from ${JSON.stringify(exec)}; process.on('SIGTERM', () => process.exit(0)); await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: ${JSON.stringify(cli.bin)}, prepare: () => ['x'], session: (io) => { io.end('in'); return io.closed; } });`], { stdio: 'ignore' }), gone = new Promise((r) => { server.on('exit', r); });
  await until(() => cli.runs().length); const { childPid } = JSON.parse(readFileSync(path.join(dataDir, 'tmp', jobDirs(dataDir)[0], '.owner.json'), 'utf8')); server.kill('SIGTERM'); await gone; await until(() => !alive(childPid));
  assert.equal(jobDirs(dataDir).length, 1); await cleanDeadJobDirs(dataDir); assert.deepEqual(jobDirs(dataDir), []);
});
test('our own exit never removes the folder of a program that was not seen to end, nor its note', { skip: WINDOWS }, async (t) => {
  // The system refuses every signal, as it does for a program that runs as somebody else. Once the server ends in the middle of a run, once after it gave up on ending the program.
  await Promise.all(['during', 'after'].map(async (when) => {
    const dataDir = tempDir(t), cli = stub(tempDir(t), 'claude', { stay: true, lines: [] }), exec = new URL('../src/cli-exec.mjs', import.meta.url).href;
    const code = `import { writeFileSync } from 'node:fs'; import path from 'node:path'; import { runCli } from ${JSON.stringify(exec)}; const kill = process.kill.bind(process), stop = new AbortController(); let tried = 0; process.kill = (pid, signal) => { if (!signal) return kill(pid, signal); tried++; throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); };
      process.on('exit', () => console.log(tried)); process.stdin.once('data', () => { if (${when === 'during'}) process.exit(0); stop.abort(); });
      await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: ${JSON.stringify(cli.bin)}, signal: stop.signal, prepare: (dir) => { writeFileSync(path.join(dir, 'auth.json'), 'x'); return ['x']; }, session: (io) => { io.end('in'); return io.closed; } }).catch((e) => console.log(e.code)); process.exit(0);`;
    const server = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'inherit'] }), over = new Promise((r) => { server.on('close', r); }); let out = ''; server.stdout.on('data', (d) => { out += d; }); t.after(() => server.kill('SIGKILL'));
    await until(() => cli.runs().length); const [name] = jobDirs(dataDir), dir = path.join(dataDir, 'tmp', name), note = readFileSync(path.join(dir, '.owner.json'), 'utf8'), { state, childPid } = JSON.parse(note); t.after(() => { try { process.kill(childPid, 'SIGKILL'); } catch { /* gone, as it should be */ } });
    server.stdin.write('go'); assert.equal(await over, 0); assert.match(out, when === 'during' ? /^1\n$/ : /^stopped\n3\n$/, when); // asked, forced, and forced once more on the way out
    assert.deepEqual([state, alive(childPid), jobDirs(dataDir), readFileSync(path.join(dir, '.owner.json'), 'utf8'), readFileSync(path.join(dir, 'auth.json'), 'utf8')], ['running', true, [name], note, 'x'], when);
    await cleanDeadJobDirs(dataDir); assert.deepEqual([alive(childPid), jobDirs(dataDir)], [false, []], when); // the next server may signal it, and only then the folder goes
  }));
});
test('too much output ends the run at once, while it is still being written', async (t) => {
  const dataDir = tempDir(t), started = Date.now(), e = await failure(node(dataDir, "process.on('SIGTERM', () => {}); const go = () => { while (process.stdout.write('x'.repeat(65536))); process.stdout.once('drain', go); }; go()"));
  assert.equal(e.code, 'too_large'); assert.ok(Date.now() - started < 2500 * SLOW, 'no grace period for this one'); assert.deepEqual(jobDirs(dataDir), []);
});
test('a timeout, a stop and an ordinary end all take the whole family of processes along before the folder goes', async (t) => {
  for (const how of ['timeout', 'stopped', 'ends']) {
    const dataDir = tempDir(t), stop = new AbortController(); let pid, open;
    const run = node(dataDir, `${FAMILY} c.stdout.once('data', () => { ${how === 'ends' ? 'process.exitCode = 0; c.unref(); c.stdout.destroy();' : ''} }); ${how === 'ends' ? '' : 'setInterval(() => {}, 1000);'}`, { timeoutMs: (how === 'timeout' ? 700 : 20_000) * SLOW, signal: stop.signal, session: async (io) => { io.onLine((l) => { pid = Number(l); open = jobDirs(dataDir).length; if (how === 'stopped') stop.abort(); }); return (await io.closed).code; } });
    if (how === 'ends') assert.equal(await run, 0); else assert.equal((await failure(run)).code, how);
    assert.ok(pid > 0, how); assert.equal(open, 1); assert.equal(alive(pid), false, `${how}: ${pid} is still there`); assert.deepEqual(jobDirs(dataDir), []);
  }
  assert.equal(await killGroup(process.pid), true); // not a group of ours: nothing is sent
});
test('a program that is not there, or a run stopped before it starts', async (t) => {
  const dataDir = tempDir(t), e = await failure(node(dataDir, '', { bin: path.join(dataDir, 'missing') })); assert.ok(e instanceof CliError); assert.equal(e.code, 'not_found'); assert.deepEqual(jobDirs(dataDir), []);
  let prepared = false; assert.equal((await failure(node(dataDir, '', { signal: AbortSignal.abort(), prepare: () => { prepared = true; return []; } }))).code, 'stopped'); assert.equal(prepared, false);
  assert.equal((await failure(node(dataDir, '', { prepare: () => { throw new CliError('gate'); } }))).code, 'gate'); assert.deepEqual(jobDirs(dataDir), []);
});
test('left-over folders of dead servers go, those of living ones stay', async (t) => {
  const dataDir = tempDir(t), other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true }); t.after(() => other.kill('SIGKILL')); const dead = spawnSync(process.execPath, ['-e', '']).pid;
  await cleanDeadJobDirs(dataDir); // no folder yet
  const keep = [`run-${process.pid}-a`, `run-${other.pid}-b`, ...(WINDOWS ? [] : ['run-1-g']),'run-0-c', 'run-x-d', 'something-else'], all = [...keep, `run-${dead}-e`, `run-${dead}-f`]; for (const d of all) { mkdirSync(path.join(dataDir, 'tmp', d), { recursive: true }); writeFileSync(path.join(dataDir, 'tmp', d, 'f'), ''); }
  for (const d of all) { const dir = path.join(dataDir, 'tmp', d); if (WINDOWS) noteBox(dir, null); else noteUnused(dir); } // every folder has a note, and without one it stays
  await cleanDeadJobDirs(dataDir); assert.deepEqual(jobDirs(dataDir).sort(), keep.sort());
});
const LINUX = existsSync('/proc/self/stat'), startOf = (pid) => readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19];
test('what a killed server left running is ended by the next one, before its folder goes', { skip: !LINUX }, async (t) => {
  const dataDir = tempDir(t), cli = stub(tempDir(t), 'claude', { stay: true, lines: [] }), exec = new URL('../src/cli-exec.mjs', import.meta.url).href;
  const server = spawn(process.execPath, ['--input-type=module', '-e', `import { runCli } from ${JSON.stringify(exec)}; await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: ${JSON.stringify(cli.bin)}, prepare: () => ['x'], session: (io) => { io.end('in'); return io.closed; } });`], { stdio: 'ignore' }), gone = new Promise((r) => { server.on('exit', r); });
  await until(() => cli.log().length); const [name] = jobDirs(dataDir), file = path.join(dataDir, 'tmp', name, '.owner.json'), owner = JSON.parse(readFileSync(file, 'utf8')); t.after(() => { try { process.kill(owner.childPid, 'SIGKILL'); } catch { /* as it should be */ } });
  assert.deepEqual([owner.serverPid, owner.bin, owner.childStart, statSync(file).mode & 0o777], [server.pid, cli.bin, startOf(owner.childPid), 0o600]); assert.ok(owner.cmd.includes(cli.bin));
  await cleanDeadJobDirs(dataDir); assert.ok(alive(owner.childPid) && existsSync(file), 'its server is still running');
  server.kill('SIGKILL'); await gone; assert.ok(alive(owner.childPid), 'nobody was left to stop it');
  await cleanDeadJobDirs(dataDir); assert.equal(alive(owner.childPid), false); assert.deepEqual(jobDirs(dataDir), []);
});
test('what outlives both the server and its program is ended before the folder goes, and only when it is shown to be ours', { skip: !LINUX }, async (t) => {
  const exec = new URL('../src/cli-exec.mjs', import.meta.url).href;
  // how the last one of the group can be told: by its folder, by the program it runs, not at all, or it is older than the program
  for (const [how, ours] of [['folder', true], ['program', true], ['stranger', false], ['older', false]]) {
    const dataDir = tempDir(t), dir = tempDir(t), tmp = path.join(dataDir, 'tmp'), bin = path.join(dir, 'tool'), member = path.join(dir, 'member.cjs'), up = path.join(dir, 'up'), end = path.join(dir, 'end');
    // Asked to stop, it takes its time, and then writes down how many job folders are still there.
    writeFileSync(member, `const fs = require('node:fs'); process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync(${JSON.stringify(end)}, String(fs.readdirSync(${JSON.stringify(tmp)}).length)); process.exit(); }, 200)); setInterval(() => {}, 1000); fs.writeFileSync(${JSON.stringify(`${up}.new`)}, String(process.pid)); fs.renameSync(${JSON.stringify(`${up}.new`)}, ${JSON.stringify(up)});`);
    writeFileSync(bin, `#!${process.execPath}\nrequire('node:fs').mkdirSync('sub'); require('node:child_process').spawn(process.execPath, [${JSON.stringify(member)}${how === 'program' ? ', __filename' : ''}], { cwd: ${['folder', 'older'].includes(how) ? "'sub'" : "'/'"}, stdio: 'ignore' }); setInterval(() => {}, 1000);`, { mode: 0o755 });
    const server = spawn(process.execPath, ['--input-type=module', '-e', `import { runCli } from ${JSON.stringify(exec)}; await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: ${JSON.stringify(bin)}, prepare: () => [], session: (io) => io.closed });`], { stdio: 'ignore' }), gone = new Promise((r) => { server.on('exit', r); }); t.after(() => server.kill('SIGKILL'));
    await until(() => existsSync(up)); const pid = Number(readFileSync(up, 'utf8')); t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch { /* as it should be */ } });
    const file = path.join(tmp, jobDirs(dataDir)[0], '.owner.json'), owner = JSON.parse(readFileSync(file, 'utf8'));
    server.kill('SIGKILL'); await gone; process.kill(owner.childPid, 'SIGKILL'); await until(() => !alive(owner.childPid));
    assert.ok(alive(pid) && process.kill(-owner.childPid, 0), `${how}: only the last one is left, in the group of the program`);
    await until(() => !existsSync(`/proc/${owner.childPid}`)); // counted as well: until then its number still says when it started
    if (how === 'older') writeFileSync(file,JSON.stringify({ ...owner, childStart: String(Number(startOf(pid)) + 1) }));
    const kept = jobDirs(dataDir); await cleanDeadJobDirs(dataDir); assert.deepEqual(jobDirs(dataDir), ours ? [] : kept, how); // what is left may still need it
    if (ours) { assert.equal(alive(pid), false, how); assert.equal(readFileSync(end, 'utf8'), '1', `${how}: the folder was still there when it ended`); }
    else { await new Promise((r) => setTimeout(r, 400)); assert.ok(alive(pid) && !existsSync(end), `${how}: not signalled`); }
  }
});
test('a process that only has the number of an old one is never signalled', { skip: !LINUX }, async (t) => {
  const dataDir = tempDir(t), dead = spawnSync(process.execPath, ['-e', '']).pid, run = (detached) => { const p = spawn(process.execPath, ['-e', "for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => process.exit(9)); console.log('up'); setInterval(() => {}, 1000)"], { detached, stdio: ['ignore', 'pipe', 'ignore'] }); t.after(() => p.kill('SIGKILL')); return new Promise((r) => { p.stdout.once('data', () => r(p)); }); };
  const other = await run(true), member = await run(false), childPid = other.pid, childStart = startOf(childPid), node = path.basename(process.execPath);
  const notes = [{ childPid, childStart: String(Number(childStart) - 1), bin: node }, { childPid, childStart: null, bin: node }, { childPid, bin: node }, { childPid, childStart, bin: '/opt/some-cli' }, { childPid, childStart, bin: '' }, { childPid: member.pid, childStart: startOf(member.pid), bin: node }, ...[0, 1, -1, -childPid, String(childPid), null].map((pid) => ({ childPid: pid, childStart, bin: node })), null, 'x'];
  notes.push({ state: 'running', childPid: dead, childStart, bin: node }); const free = [0, notes.length - 1]; // the number is somebody else's by now, or nobody's
  for (const [i, o] of [...notes, undefined].entries()) { const d = path.join(dataDir, 'tmp', `run-${dead}-${i}`); mkdirSync(d, { recursive: true }); if (o !== undefined) writeFileSync(path.join(d, '.owner.json'), o === 'x' ? '{"childPid":' : JSON.stringify(o)); }
  await cleanDeadJobDirs(dataDir); await new Promise((r) => setTimeout(r, 100)); assert.deepEqual([other, member].map((p) => [p.exitCode, p.signalCode, alive(p.pid)]), [[null, null, true], [null, null, true]]);
  assert.deepEqual(jobDirs(dataDir).sort(), [...notes, undefined].map((_, i) => i).filter((i) => !free.includes(i)).map((i) => `run-${dead}-${i}`).sort()); // where the note does not say enough, the folder stays
});
test('a server that dies before it wrote down what it started: the folder stays, and nobody is signalled', { skip: WINDOWS }, async (t) => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid, other = spawn(process.execPath, ['-e', "for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(s, () => process.exit(9)); console.log('up'); setInterval(() => {}, 1000)"], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }); t.after(() => other.kill('SIGKILL')); await new Promise((r) => { other.stdout.once('data', r); });
  const bin = process.execPath, child = { childPid: other.pid, childStart: LINUX ? startOf(other.pid) : 1, bin }, notes = {
    missing: undefined, empty: '', cut: '{"state":"running","chil', nothing: 'null', list: '[]', number: '5', text: '"unused"', object: '{}', launching: { state: 'launching', serverPid: dead, bin }, launchingChild: { state: 'launching', serverPid: dead, ...child }, odd: { state: 'done', ...child }, unusedChild: { state: 'unused', ...child },
    noChild: { state: 'running', childStart: child.childStart, bin }, textChild: { state: 'running', ...child, childPid: String(other.pid) }, noStart: { state: 'running', childPid: other.pid, bin }, nullStart: { state: 'running', ...child, childStart: null }, badStart: { state: 'running', ...child, childStart: 'x' }, noBin: { state: 'running', ...child, bin: undefined }, goneNoStart: { state: 'running', childPid: dead, childStart: null, bin },
  };
  for (const system of ['linux', 'darwin']) {
    const dataDir = tempDir(t), put = (name, note) => { const d = path.join(dataDir, 'tmp', `run-${dead}-${name}`); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'auth.json'), 'x'); if (note !== undefined) writeFileSync(path.join(d, '.owner.json'), typeof note === 'string' ? note : JSON.stringify(note)); };
    for (const [name, note] of Object.entries(notes)) put(name, note); put('unused', { state: 'unused', serverPid: dead }); put('missing.old', undefined); // nothing was started in the first of these two, and the second was shown to be free before
    for (let i = 0; i < 2; i++) { await cleanDeadJobDirs(dataDir, system); assert.deepEqual(jobDirs(dataDir).map((n) => n.replace(`run-${dead}-`, '')).sort(), Object.keys(notes).sort(), system); }
    for (const name of Object.keys(notes)) assert.ok(existsSync(path.join(dataDir, 'tmp', `run-${dead}-${name}`, 'auth.json')), `${system} ${name}`);
  }
  await new Promise((r) => setTimeout(r, 100)); assert.deepEqual([other.exitCode, other.signalCode, alive(other.pid)], [null, null, true]);
});
test('the note of a run says at every moment what there can be to end, also when the server is killed right after a program was made', { skip: WINDOWS }, async (t) => {
  const dataDir = tempDir(t), read = (dir) => JSON.parse(readFileSync(path.join(dir, '.owner.json'), 'utf8')), notes = [], stay = ['-e', 'console.log("up"); setInterval(() => {}, 1000)'];
  await node(dataDir, '', { prepare: (dir) => { notes.push(read(dir), readdirSync(dir)); return ['-e', '']; }, session: (io, dir) => { notes.push(read(dir), statSync(path.join(dir, '.owner.json')).mode & 0o777, readdirSync(dir)); io.end(); return io.closed; } });
  const { childPid, childStart, cmd, ...running } = notes[2]; assert.deepEqual([notes[0], notes[1], running, ...notes.slice(3)], [{ state: 'unused', serverPid: process.pid }, ['.owner.json'], { state: 'running', serverPid: process.pid, bin: process.execPath }, 0o600, ['.owner.json']]); assert.ok(childPid > 1 && childStart);
  // The real thing: a server that gets no further than the start itself.
  const told = path.join(tempDir(t), 'pid'), code = `import cp from 'node:child_process'; import { writeFileSync } from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const real = cp.spawn; cp.spawn = (...a) => { const c = real(...a); writeFileSync(${JSON.stringify(told)}, String(c.pid)); process.kill(process.pid, 'SIGKILL'); return c; }; syncBuiltinESMExports();
    const { runCli } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await runCli({ dataDir: ${JSON.stringify(dataDir)}, bin: process.execPath, args: ${JSON.stringify(stay)}, session: (io) => io.closed });`;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }); assert.equal(await new Promise((r) => { server.on('exit', (_, signal) => r(signal)); }), 'SIGKILL'); const pid = Number(readFileSync(told, 'utf8')); t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } });
  const [name] = jobDirs(dataDir), dir = path.join(dataDir, 'tmp', name); assert.deepEqual(read(dir), { state: 'launching', serverPid: server.pid, bin: process.execPath }); for (const system of ['linux', 'darwin']) await cleanDeadJobDirs(dataDir, system); assert.deepEqual([jobDirs(dataDir), alive(pid)], [[name], true]);
});

// ---- claude ----
test('claude: the exact arguments, pictures in one message, no key, no spend', async (t) => {
  const a = setup(t, 'claude'), out = await a.inspect(), [run, ...more] = a.cli.runs(); assert.equal(out.summary, 'A clean card.'); assert.equal(more.length, 0);
  assert.deepEqual(run.args, ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--json-schema', JSON.stringify(forAnthropic(SCHEMA)), '--system-prompt', run.args[9], '--tools', '', '--setting-sources', '', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', 'sonnet']);
  assert.ok(run.args[9].startsWith(`${SYSTEM}\n`)); assert.match(run.args[9].slice(SYSTEM.length), /^\n[^\n]*one exception[^\n]*StructuredOutput\.$/); // its answer goes in through that tool
  assert.match(run.stdin, /^[^\n]+\n$/); const { type, message } = JSON.parse(run.stdin); assert.deepEqual([type, message.role], ['user', 'user']); assert.match(message.content[0].text, /Test card/);
  assert.deepEqual(message.content.slice(1), [{ type: 'text', text: LABELS[0] }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'RlJPTlQ=' } }, { type: 'text', text: LABELS[1] }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'U0lERQ==' } }]);
  for (const l of a.cli.log()) checkEnv(l.env, 'claude'); assert.deepEqual([a.cli.probes().map((l) => l.args), a.cli.checks().map((l) => l.args)], [[['--help']], [['auth', 'status']]]); assert.equal(a.spend(), 0); a.clean();
});
test('claude: the answer from its three places, and what is not an answer', async (t) => {
  const answer = visionAnswer(), call = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput', input: answer }] } }, result = (o) => ({ type: 'result', subtype: 'success', is_error: false, result: '', ...o }), a = setup(t, 'claude');
  for (const lines of [['not json', 'null', result({ structured_output: answer })], [call, result()], [result({ result: `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` })]]) { a.cli.play({ lines }); assert.equal((await a.inspect()).summary, 'A clean card.'); }
  for (const [play, code] of [[{ lines: [result({ is_error: true, result: 'Not logged in. Please run /login' })], exit: 1 }, 'auth'], [{ lines: [call, result({ is_error: true, result: "You've hit your weekly limit" })], exit: 0 }, 'quota'], [{ lines: [call] }, 'crashed'], [{ lines: [], exit: 2, stderr: 'boom' }, 'crashed'], [{ lines: [result()], exit: 0 }, 'no_answer'], [{ lines: [result({ structured_output: { nope: 1 } })] }, 'bad_output']]) { a.cli.play({ exit: 0, stderr: '', ...play }); assert.equal((await failure(a.inspect())).code, code, JSON.stringify(play)); }
  a.clean();
});

// ---- codex ----
test('codex: the exact arguments, photo files of its own, the last message, no key, no spend', async (t) => {
  const a = setup(t, 'codex'), out = await a.inspect(), [run] = a.cli.runs(), at = (f) => path.join(run.cwd, f); assert.equal(out.summary, 'A clean card.');
  assert.deepEqual(run.args, ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'image_generation', '--disable', 'multi_agent', '--disable', 'hooks', '--disable', 'plugins', '--disable', 'view_image', '--sandbox', 'read-only', '-c', 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0', '-C', run.cwd, '-m', 'gpt-6-astra', '--json', '--output-schema', at('schema.json'), '-i', at('photo-1.jpg'), '-i', at('photo-2.png'), '-']);
  delete run.files['codex-home/auth.json']; assert.deepEqual(run.files, { 'schema.json': { text: JSON.stringify(SCHEMA), mode: PRIVATE }, 'photo-1.jpg': { text: 'FRONT', mode: PRIVATE }, 'photo-2.png': { text: 'SIDE', mode: PRIVATE } }); assert.ok(run.cwd.startsWith(path.join(a.dataDir, 'tmp', `run-${process.pid}-`)) && !existsSync(run.cwd));
  assert.ok(run.stdin.startsWith(`${SYSTEM}\n\nInspect this card.`)); assert.ok(run.stdin.endsWith(`${LABELS[0]} | File: photo-1.jpg\n${LABELS[1]} | File: photo-2.png`)); for (const l of a.cli.log()) checkEnv(l.env, 'codex'); assert.deepEqual(a.cli.checks().map((l) => l.args), [['login', 'status']]); assert.equal(a.spend(), 0); a.clean();
});
test('codex: a notice is not a tool, a failed turn is not an answer', async (t) => {
  const a = setup(t, 'codex'), good = PLAY.codex(visionAnswer()).lines; a.cli.play({ lines: [{ type: 'error', message: 'Reconnecting... 2/5' }, { type: 'item.completed', item: { type: 'error', message: 'Falling back from WebSockets to HTTPS transport.' } }, ...good] }); assert.equal((await a.inspect()).summary, 'A clean card.');
  for (const [message, code] of [['unexpected status 401 Unauthorized', 'auth'], ["You've hit your usage limit.", 'quota'], ["The 'x' model is not supported when using this account", 'model'], ['stream closed', 'crashed']]) { a.cli.play({ lines: [{ type: 'turn.failed', error: { message } }], exit: 1 }); const e = await failure(a.inspect()); assert.equal(e.code, code, message); assert.doesNotMatch(e.message, /401|stream closed/); assert.ok(e.detail.includes(message)); }
  a.cli.play({ lines: [{ type: 'turn.completed' }], exit: 0 }); assert.equal((await failure(a.inspect())).code, 'no_answer'); a.clean();
});
test('codex: a message counts only when its turn was completed, whatever the exit code says', async (t) => {
  const a = setup(t, 'codex'), done = PLAY.codex(visionAnswer()).lines, cut = done.slice(0, -1), failed = { type: 'turn.failed', error: { message: "You've hit your usage limit." } };
  for (const [lines, code] of [[[...cut, failed], 'quota'], [[...done, failed], 'quota'], [[...cut, failed, { type: 'turn.completed' }], 'quota'], [cut, 'crashed'], [[...cut, { type: 'error', message: 'stream closed' }], 'crashed'], [[...cut, '{"type":"turn.comp'], 'crashed'], [[], 'crashed']]) { a.cli.play({ lines, exit: 0 }); assert.equal((await failure(a.inspect())).code, code, JSON.stringify(lines.at(-1))); }
  a.clean();
});

// ---- agy ----
const asked = (a) => a.cli.got();
test('agy: the whole conversation, pictures inline, the gate in place, no key, no spend', async (t) => {
  const a = setup(t, 'agy', { hook: '{"toolCall":{"name":"read_file"}}' }), out = await a.inspect(), log = a.cli.log(), [run] = a.cli.runs(), got = asked(a); assert.equal(out.summary, 'A clean card.');
  assert.deepEqual(a.cli.checks().map((l) => l.args), [['usage', '--json']]); assert.deepEqual(run.args, ['acp', '--include-default-customizations=false']); assert.deepEqual(got.map((m) => m.method), ['initialize', 'session/new', 'session/set_model', 'session/prompt']); assert.ok(got.every((m) => m.jsonrpc === '2.0'));
  assert.deepEqual(got[1].params, { cwd: run.cwd, mcpServers: [] }); assert.deepEqual(got[2].params, { sessionId: 's-1', modelId: 'gemini-helium-high' }); const [text, ...rest] = got[3].params.prompt;
  assert.ok(text.text.startsWith(`${SYSTEM}\n\nInspect this card.`)); assert.ok(text.text.includes(JSON.stringify(SCHEMA))); assert.deepEqual(rest, [{ type: 'text', text: LABELS[0] }, { type: 'image', mimeType: 'image/jpeg', data: 'RlJPTlQ=' }, { type: 'text', text: LABELS[1] }, { type: 'image', mimeType: 'image/png', data: 'U0lERQ==' }]);
  const [matcher, status, said] = log.find((l) => l.hook).hook; assert.deepEqual([matcher, status, JSON.parse(said)], ['.*', 0, { decision: 'deny', reason: 'Tools are disabled in Slab Check.' }]); // the stand-in ran it the way agy does, through a shell
  for (const l of log.filter((l) => l.args)) checkEnv(l.env, 'agy'); assert.equal(a.spend(), 0); a.clean();
});
test('the gate says no to anything, also to nothing at all', () => {
  const gate = fileURLToPath(new URL('../src/agy-gate.mjs', import.meta.url)); for (const input of ['', 'not json', '{}', 'x'.repeat(300_000)]) { const r = spawnSync(process.execPath, [gate], { input, encoding: 'utf8' }); assert.deepEqual([r.status, JSON.parse(r.stdout).decision], [0, 'deny']); }
});
test('agy: a question for permission is always answered with no, in the words that were offered', async (t) => {
  const yes = { optionId: 'yes-1', kind: 'allow_once' }, always = { optionId: 'deny', kind: 'allow_always' }, no = { optionId: 'no-42', kind: 'reject_once' }, never = { optionId: 'never-7', kind: 'reject_always' }, picked = (optionId) => ({ outcome: 'selected', optionId }), off = { outcome: 'cancelled' };
  for (const [options, outcome] of [[[yes, no], picked('no-42')], [[yes, never], picked('never-7')], [[never, yes, no], picked('no-42')], [[yes, always], off], [[{ optionId: 'deny' }, null], off], [[], off], [undefined, off], ['deny', off]]) { const a = setup(t, 'agy', { permission: { options } }); assert.equal((await a.inspect()).summary, 'A clean card.'); assert.deepEqual(asked(a).at(-1), { jsonrpc: '2.0', id: 'ask-1', result: { outcome } }, JSON.stringify(options)); }
});
test('agy: the quota is read before every run, and anything unclear means no', async (t) => {
  const started = (a) => a.cli.runs().length > 0, a = setup(t, 'agy', { usage: usage(0.9, 0.031) }); await a.inspect(); assert.ok(started(a));
  for (const [play, code] of [[{ usage: usage(0.9, 0.03) }, 'quota'], [{ usage: usage(0) }, 'quota'], [{ usage: 'no json' }, 'quota_unknown'], [{ usage: usage() }, 'quota_unknown'], [{ usage: usage(null) }, 'quota_unknown'], [{ usage: usage(7) }, 'quota_unknown'], [{ usage: { command: { data: { groups: [] } } } }, 'quota_unknown'], [{ usageExit: 1 }, 'quota_unknown']]) { const b = setup(t, 'agy', play); assert.equal((await failure(b.inspect())).code, code, JSON.stringify(play)); assert.equal(started(b), false); b.clean(); }
  // Without a reserve the last of the plan may be used, but there still has to be one.
  const none = { AGY_QUOTA_RESERVE: '0' }, last = setup(t, 'agy', { usage: usage(0) }, none); await last.inspect(); assert.equal(last.cli.checks().length, 1);
  for (const play of [{ usage: 'no json' }, { usage: usage() }, { usageExit: 1 }, { usage: { command: { data: { groups: [{ name: 'Third-Party Models', buckets: [{ remaining_fraction: 1 }] }] } } } }]) { const b = setup(t, 'agy', play, none); await unsent(b, 'quota_unknown'); assert.equal(started(b), false); }
  const more = setup(t, 'agy', {}, { AGY_QUOTA_RESERVE: '0.6' }); assert.equal((await failure(more.inspect())).code, 'quota');
  // Two at once with room for one: the first holds back its share until it is done, then there is room again.
  const two = setup(t, 'agy', { usage: usage(0.035) }), ends = await Promise.allSettled([two.inspect(), two.inspect()]); assert.deepEqual(ends.map((r) => r.reason?.code ?? 'ok'), ['ok', 'quota']); await two.inspect();
});
test('agy: the plan and the model have to be the ones asked for', async (t) => {
  for (const AGY_REQUIRE_TIER of ['ws-gemini-teams-premium-tier', 'PREMIUM']) await setup(t, 'agy', {}, { AGY_REQUIRE_TIER }).inspect(); await setup(t, 'agy', {}, { AI_MODEL: 'gemini-helium-high' }).inspect();
  for (const [play, env, code] of [[{}, { AGY_REQUIRE_TIER: 'other' }, 'tier'], [{ tier: undefined }, { AGY_REQUIRE_TIER: 'premium' }, 'auth_unknown'], [{}, { AI_MODEL: 'missing' }, 'model'], [{}, { AI_MODEL: 'Other Maker' }, 'model'], [{ models: undefined }, {}, 'model']]) { const a = setup(t, 'agy', play, env); assert.equal((await failure(a.inspect())).code, code); assert.ok(!asked(a).some((m) => m.method === 'session/prompt')); a.clean(); }
});
test('agy: only a plan that is known to be a subscription will do, whatever .env asks for', async (t) => {
  for (const tier of ['', ' ', 7, null]) await unsent(setup(t, 'agy', { tier }), 'auth_unknown', /did not confirm which account/);
  for (const tier of ['ws-paygo-standard-tier', 'api-key-tier', 'vertex', 'something-new', 'ws-gemini-teams-premium-tier-paygo', 'paygo-pro', 'ws-gemini-teams-premium-tier\nx']) await unsent(setup(t, 'agy', { tier }), 'auth_plan', /does not know as a subscription.*nothing was sent/);
  for (const tier of ['ws-gemini-teams-premium-tier', 'gemini-team-standard-tier', 'free-tier', 'g1-pro-tier', 'google-ai-ultra', 'teams-premium']) await setup(t, 'agy', { tier }).inspect();
});
test('agy: its own settings may not name another provider', async (t) => {
  const with_ = (text, link) => { const a = setup(t, 'agy'), dir = path.join(a.home, '.gemini', 'antigravity-cli'), file = path.join(dir, 'settings.json'); mkdirSync(dir, { recursive: true }); writeFileSync(link ? `${file}.real` : file, text); if (link) symlinkSync(`${file}.real`, file); return a; };
  for (const text of ['{"permissions":{"v2Migrated":true}}', '{"modelProvider":""}', '{"modelProvider":null}']) assert.equal((await with_(text).inspect()).summary, ANSWERED);
  for (const a of [with_('{"modelProvider":"gemini"}'), with_('{"modelProvider":"vertex"}'), with_('{"modelProvider":{"a":1}}'), with_('not json'), with_(''), with_('null'), with_('[]'), ...(LINKS ? [with_('{}', true)] : [])]) { await unsent(a, 'auth_settings', /could be billed to an API account\. Nothing was sent.*modelProvider/); assert.equal(a.cli.checks().length + a.cli.runs().length, 0); }
  const dir = setup(t, 'agy'); mkdirSync(path.join(dir.home, '.gemini', 'antigravity-cli', 'settings.json'), { recursive: true }); await unsent(dir, 'auth_settings');
});
test('agy: a model that runs several agents is refused, whatever the list calls it', async (t) => {
  for (const [name, modelId] of [['Gemini Orchestrator (High)', 'gemini-9'], ['Gemini Plain', 'gemini-orchestrator-high'], ['GEMINI ORCHESTRATOR', 'gemini-x']]) for (const model of [name, modelId]) { const a = setup(t, 'agy', { models: [{ name, modelId }] }), e = await failure(a.inspect({ model })); assert.equal(e.code, 'model', model); assert.ok(!asked(a).some((m) => ['session/set_model', 'session/prompt'].includes(m.method))); a.clean(); }
});
test('the prompt itself says to use no tools, before anything else', () => {
  assert.equal(SYSTEM.split('Rules:\n')[1].split('\n')[0], '- Use no tools, commands, scripts, or file reads. Every photo is already attached directly to this message. Inspect them visually and reply immediately with one JSON object and nothing else.');
});
test('a picked model reaches the program, and the error when it is not offered repeats only a name that is the app\'s own', async (t) => {
  const agy = setup(t, 'agy', { models: [{ name: 'Gemini Helium (High)', modelId: 'gemini-helium-high' }, { name: 'Gemini Neon (Medium)', modelId: 'gemini-neon-medium' }] }); await agy.inspect({ model: 'Gemini Neon (Medium)' }); assert.equal(asked(agy).find((m) => m.method === 'session/set_model').params.modelId, 'gemini-neon-medium');
  assert.match((await failure(agy.inspect({ model: 'Gemini Carbon (Medium)' }))).message, /does not offer the chosen model on/); const none = setup(t, 'agy', { models: [{ name: 'Gemini Neon (Medium)', modelId: 'gemini-neon-medium' }] }); assert.match((await failure(none.inspect({ model: 'Gemini Helium (High)' }))).message, /the model "Gemini Helium \(High\)"/);
  for (const [who, flag, model] of [['claude', '--model', 'opus'], ['codex', '-m', 'gpt-5.6-luna']]) { const a = setup(t, who); await a.inspect({ model }); const [{ args }] = a.cli.runs(); assert.equal(args[args.indexOf(flag) + 1], model); }
});
test('agy: the answer is found whichever message it is in, and a bad end goes by the last one', async (t) => {
  const json = JSON.stringify(visionAnswer()), fence = `\`\`\`json\n${json}\n\`\`\``;
  for (const chunks of [[['m1', json], ['m2', 'Let me know if you need more.']], [['m1', 'Looking {closely}.'], ['m2', json], ['m3', 'I filled in {pillars}. {']], [['m1', 'First {'], ['m2', fence.slice(0, 40)], ['m2', fence.slice(40)], ['m3', 'Done.']]]) { const a = setup(t, 'agy', { chunks }); assert.equal((await a.inspect()).summary, ANSWERED, JSON.stringify(chunks)); a.clean(); }
  const none = setup(t, 'agy', { chunks: [['m1', 'I cannot'], ['m2', 'do that.']] }); assert.equal((await failure(none.inspect())).code, 'bad_output');
  for (const [chunks, code] of [[[['m1', json], ['m2', 'RESOURCE_EXHAUSTED']], 'quota'], [[['m1', '{"note":"quota"}'], ['m2', 'Stopping here.']], 'crashed']]) { const a = setup(t, 'agy', { chunks, stopReason: 'refusal' }); assert.equal((await failure(a.inspect())).code, code); a.clean(); }
});
test('agy: an end without an answer says why', async (t) => {
  for (const [play, code] of [[{ exit: 1, stderr: 'RESOURCE_EXHAUSTED' }, 'quota'], [{ exit: 1, stderr: 'not signed in' }, 'auth'], [{ exit: 1, stderr: 'boom ya29.not-a-real-token' }, 'crashed'], [{ stopReason: 'refusal' }, 'crashed'], [{ chunks: [] }, 'no_answer']]) { const a = setup(t, 'agy', play), e = await failure(a.inspect()); assert.equal(e.code, code, JSON.stringify(play)); assert.doesNotMatch(`${e.message} ${e.detail}`, /ya29/); a.clean(); }
});

// ---- all three ----
test('a tool that starts ends the run at once, whoever starts it', async (t) => {
  const claude = (type, name) => ({ stay: true, lines: [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }, { type, name }] } }] }), codex = (type, item) => ({ stay: true, lines: [{ type, item: { type: item } }] }), agy = (sessionUpdate, status) => ({ stay: true, tool: { sessionUpdate, status, name: 'run_command' } });
  for (const [who, play] of [['claude', claude('tool_use', 'Bash')], ['claude', claude('server_tool_use', 'web_search')], ['codex', codex('item.started', 'command_execution')], ['codex', codex('item.completed', 'mcp_tool_call')], ['codex', codex('item.started', 'something_new')], ['agy', agy('tool_call', 'in_progress')], ['agy', agy('tool_call_update', 'completed')], ['agy', agy('tool_call_update', 'something_new')]]) {
    const a = setup(t, who, play), started = Date.now(), e = await failure(a.inspect()); assert.deepEqual([e.code, e.status], ['policy', 502], JSON.stringify(play)); assert.ok(Date.now() - started < 2500 * SLOW); a.clean();
  }
  for (const status of ['pending', 'failed']) await setup(t, 'agy', { tool: { sessionUpdate: 'tool_call', status, name: 'run_command' } }).inspect(); // asked for, or refused: it never ran
});
test('a timeout, a stop, a missing program and a flood have plain words, and leave no folder', async (t) => {
  for (const who of ['agy', 'claude', 'codex']) {
    const hangs = who === 'agy' ? { stay: true, tool: { sessionUpdate: 'plan' } } : { stay: true, lines: [] }, slow = setup(t, who, hangs, { AGY_QUOTA_RESERVE: '0' }, { timeoutMs: 600 }), e = await failure(slow.inspect()); assert.deepEqual([e.code, e.status], ['timeout', 504]); slow.clean();
    const a = setup(t, who, hangs), stop = new AbortController(), run = failure(a.inspect({ signal: stop.signal })); await until(() => a.cli.runs().length); stop.abort('Deleted.'); assert.equal((await run).code, 'stopped'); a.clean();
    const none = setup(t, who, {}, { [`${who.toUpperCase()}_BIN`]: '/nowhere/tool' }), missing = await failure(none.inspect()); assert.equal(missing.code, 'not_found'); assert.match(missing.message, new RegExp(`${who.toUpperCase()}_BIN`)); assert.doesNotMatch(missing.message, /nowhere/); none.clean();
    const flood = 'x'.repeat(2 * 1024 * 1024 + 1), big = setup(t, who, who === 'agy' ? { chunks: [['m', flood]] } : { lines: [flood], stay: true }); assert.equal((await failure(big.inspect())).code, 'too_large'); big.clean();
  }
});

// ---- nothing is sent unless it is a subscription ----
test('claude: signed out, an API account, or an unclear answer', async (t) => {
  const plan = { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: EMAIL }, no = (play, code) => unsent(setup(t, 'claude', play), code);
  await no({ auth: { loggedIn: false, authMethod: 'none' }, authExit: 1 }, 'auth');
  for (const o of [{ authMethod: 'apiKey' }, { authMethod: 'third_party' }, { authMethod: undefined }, { subscriptionType: '' }, { subscriptionType: null }, { subscriptionType: true }]) await no({ auth: { ...plan, ...o } }, 'auth_api');
  for (const o of [{ auth: `Logged in as ${EMAIL}` }, { auth: '' }, { auth: 'null' }, { auth: { ...plan, loggedIn: 'true' } }, { authExit: 1 }]) await no(o, 'auth_unknown');
});
test('codex: signed out, an API key, or an unclear answer', async (t) => {
  for (const [play, code] of [[{ auth: 'Not logged in', authExit: 1 }, 'auth'], [{ auth: 'Logged in using an API key - not-real-***' }, 'auth_api'], [{ auth: 'Logged in' }, 'auth_unknown'], [{ auth: '' }, 'auth_unknown'], [{ authExit: 1 }, 'auth_unknown']]) await unsent(setup(t, 'codex', play), code);
});
/** Changes the sign-in file in the user's own codex home, and expects that nothing is sent. codex itself is not even asked who it is. */
async function refusedFile(t, change, code) { const a = setup(t, 'codex'); change(path.join(a.home, 'auth.json'), a.home); await unsent(a, code); assert.equal(a.cli.checks().length, 0); }
test('codex: a sign-in file that is a link, open to others, missing or for an API key is refused', async (t) => {
  const elsewhere = codexSignIn(tempDir(t));
  if (LINKS) { await refusedFile(t, (file) => { rmSync(file); symlinkSync(elsewhere, file); }, 'auth_file'); await refusedFile(t, (file) => { renameSync(file, `${file}.real`); symlinkSync(`${file}.real`, file); }, 'auth_file'); }
  const linked = setup(t, 'codex'); linked.base.CODEX_HOME = path.join(tempDir(t), 'codex'); symlinkSync(linked.home, linked.base.CODEX_HOME, 'junction'); await unsent(linked, 'auth_file', /neither it nor a folder above it may be a link/); assert.equal(linked.cli.checks().length, 0);
  if (!WINDOWS) for (const mode of [0o644, 0o640, 0o604, 0o620]) await refusedFile(t, (file) => chmodSync(file, mode), 'auth_file');
  await refusedFile(t, (file) => rmSync(file), 'auth_none'); await refusedFile(t, (file) => { rmSync(file); mkdirSync(file, { mode: 0o700 }); }, 'auth_file');
  for (const bad of ['', 'not json', `"${'x'.repeat(1024 * 1024)}"`]) await refusedFile(t, (_, home) => codexSignIn(home, bad), 'auth_file');
  for (const o of [{ auth_mode: 'apikey' }, { auth_mode: 'apikey', OPENAI_API_KEY: 'pretend' }, { OPENAI_API_KEY: 'pretend' }]) await refusedFile(t, (_, home) => codexSignIn(home, o), 'auth_api');
  for (const o of [{ auth_mode: undefined }, { auth_mode: 'ChatGPT' }, { auth_mode: 'other' }, 'null', '[]']) await refusedFile(t, (_, home) => codexSignIn(home, o), 'auth_unknown');
});
test('codex: a sign-in that does not say it outlasts the job is refused, however fresh the file looks', async (t) => {
  const holds = (access_token) => ({ tokens: { access_token } }), at = (minutes) => holds(jwt(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + minutes * 60 }))), late = Math.floor(Date.now() / 1000) + 864_000, good = `{"exp":${late}}`, whole = jwt(good), [h, p, s] = whole.split('.');
  const unclear = [{ tokens: undefined }, { tokens: null }, { tokens: 'x' }, { tokens: [] }, { tokens: {} }, ...[null, 7, {}, '', 'x', '..', `x.${late}`].map(holds), ...['', 'not json', '{"exp":', 'null', '[]', `[${good}]`, '7', '"x"', '{}'].map((payload) => holds(jwt(payload))),
    ...['null', 'true', `"${late}"`, `[${late}]`, '{}', '1e999', '-1e999', '1e308', '0', '-1'].map((exp) => holds(jwt(`{"exp":${exp}}`))),
    // From here on the date is good, and what holds it is no token.
    ...['', 'not json', 'null', '[]', '[{}]', '7', '"x"', 'true'].map((header) => holds(jwt(good, header))),
    ...[`${h}.${p}`, `${whole}.${s}`, `..${s}`, `.${p}.${s}`, `${h}.${p}.`, `${h}..${s}`, `${h}.${p.slice(0, 5)}!${p.slice(5)}.${s}`, `!${h}.${p}.${s}`, `${h}.${p}=!garbage.${s}`, `${h}.${p}=.${s}`, `${h}.${p}.${s}=`, ` ${whole}`, `${whole}\n`, `${h}.${p}\n.${s}`].map(holds)];
  // Characters that change nothing in what comes out: a last one with bits to spare, one letter further.
  const spare = [good, `${good} `, `${good}  `].map((x) => jwt(x).split('.')[1]).find((x) => x.length % 4 === 2), odd = spare.slice(0, -1) + String.fromCharCode(spare.charCodeAt(spare.length - 1) + 1); assert.deepEqual(Buffer.from(odd, 'base64url'), Buffer.from(spare, 'base64url')); unclear.push(holds(`${h}.${odd}.${s}`));
  // A run may take 3 minutes and 10 more have to be left after that. More effort gets more time, so it needs more.
  const soon = [[at(-1)], [at(1)], [at(12.9)], [at(21.9), 'max']];
  const all = [...unclear.map((o) => [o]), ...soon]; for (let i = 0; i < all.length; i += 8) await Promise.all(all.slice(i, i + 8).map(async ([o, effort]) => { const a = setup(t, 'codex'); codexSignIn(a.home, o); assert.equal((await failure(a.inspect({ effort }))).code, 'auth_old', JSON.stringify(o)); assert.equal(a.cli.checks().length + a.cli.runs().length, 0); }));
  for (const [o, effort] of [[at(14)], [at(23), 'max'], [{ ...at(60), OPENAI_API_KEY: '', last_refresh: '2020-01-01T00:00:00Z' }]]) { const a = setup(t, 'codex'); codexSignIn(a.home, o); assert.equal((await a.inspect({ effort })).summary, ANSWERED); a.clean(); }
});
test('codex: works in a home with nothing in it but a copy of the sign-in, the same one from the check to the answer', async (t) => {
  const a = setup(t, 'codex'), original = readFileSync(path.join(a.home, 'auth.json'), 'utf8'); for (const f of ['AGENTS.md', 'config.toml', 'hooks.json']) writeFileSync(path.join(a.home, f), 'user-own-rules');
  const run = a.inspect(); await until(() => a.cli.checks().length); codexSignIn(a.home, { auth_mode: 'apikey', OPENAI_API_KEY: 'swapped' }); assert.equal((await run).summary, ANSWERED);
  const [check] = a.cli.checks(), [exec] = a.cli.runs(); assert.equal(check.cwd, exec.cwd);
  for (const l of [check, exec]) { assert.equal(l.env.CODEX_HOME, path.join(l.cwd, 'codex-home')); assert.deepEqual(Object.keys(l.files).filter((f) => f.startsWith('codex-home')), ['codex-home/auth.json']); assert.deepEqual(l.files['codex-home/auth.json'], { text: original, mode: PRIVATE }); assert.ok(!/user-own-rules|swapped/.test(JSON.stringify(l))); }
  assert.equal((await failure(a.inspect())).code, 'auth_api'); assert.equal(a.cli.asked(), 1); // and the next question sees the change
  for (const p of a.cli.probes()) assert.equal(p.env.CODEX_HOME, p.cwd); // the look at its options does not touch the user's home either
  const other = setup(t, 'codex'); delete other.base.CODEX_HOME; mkdirSync(path.join(other.home, '.codex')); renameSync(path.join(other.home, 'auth.json'), path.join(other.home, '.codex', 'auth.json')); assert.equal((await other.inspect()).summary, ANSWERED); // where it is without CODEX_HOME
});

// ---- the options that shut it in ----
const WANTED = { agy: ['--include-default-customizations'], claude: ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--permission-prompts', '--json-schema', '--no-session-persistence', '--disable-slash-commands', '--effort'], codex: ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema', '--skip-git-repo-check', '--json'] };
test('a program that lacks one of the options is never asked anything, and is looked at again after an update', async (t) => {
  await Promise.all(Object.entries(WANTED).flatMap(([who, options]) => options.map(async (option) => {
    const help = HELP[who].replace(new RegExp(`${option}(?![\\w-])`), `${option}-gone`), a = setup(t, who, { help: `${help}${' '.repeat(40)}${option} is only mentioned here\n` }); assert.notEqual(help, HELP[who], option);
    const e = await unsent(a, 'options', /does not offer every option.*nothing was sent.*Update it/); assert.ok(e.detail.includes(`missing: ${option}`), option); assert.equal(a.cli.checks().length + a.cli.runs().length, 0);
    a.cli.play({ help: HELP[who] }); assert.equal((await a.inspect()).summary, ANSWERED); a.clean();
  })));
  for (const who of Object.keys(WANTED)) for (const play of [{ help: '' }, { helpExit: 1 }]) await unsent(setup(t, who, play), 'options'); await unsent(setup(t, 'codex', { features: '' }), 'options');
  const old = setup(t, 'codex', { features: 'shell_tool  stable  true\nhooks  stable  true\n' }); await old.inspect(); const { args } = old.cli.runs()[0]; assert.ok(args.includes('hooks') && !args.includes('plugins') && !args.includes('view_image')); // naming one it does not know would stop it
});
test('the look at the options happens once per program, the look at the account every time', async (t) => {
  for (const who of Object.keys(WANTED)) { const a = setup(t, who), n = who === 'codex' ? 2 : 1; await Promise.all([a.inspect(), a.inspect()]); await a.inspect(); assert.deepEqual([a.cli.probes().length, a.cli.checks().length], [n, 3], who); forgetLooks(); await a.inspect(); assert.equal(a.cli.probes().length, 2 * n); }
});

// ---- effort ----
test('the effort goes out in the words of each program, and not at all when there is none to send', async (t) => {
  const after = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  for (const [model, effort] of [...['low', 'medium', 'high', 'xhigh', 'max'].map((e) => ['opus', e]), ['haiku', null], ['my-model', 'default']]) { const a = setup(t, 'claude'); await a.inspect({ model, effort }); const [{ args }] = a.cli.runs(); assert.deepEqual([after(args, '--model'), after(args, '--effort')], [model, effort === 'default' ? null : effort]); }
  for (const [model, effort] of [...['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((e) => ['gpt-6-astra', e]), ['my-model', 'default']]) { const a = setup(t, 'codex'); await a.inspect({ model, effort }); assert.deepEqual(a.cli.runs()[0].args.filter((x) => x.startsWith('model_reasoning_effort')), effort === 'default' ? [] : [`model_reasoning_effort="${effort}"`]); }
});

// ---- who are you: for the Settings page ----
test('who(): a plan and models, without a question, a folder left behind or a word about the account', async (t) => {
  const agy = setup(t, 'agy'), claude = setup(t, 'claude'), codex = setup(t, 'codex');
  assert.deepEqual(await agy.program.who(), { plan: 'ws-gemini-teams-premium-tier', models: [{ id: 'Gemini Helium (High)', label: 'Gemini Helium (High)', modelId: 'gemini-helium-high', efforts: [] }, { id: 'Gemini Neon (Medium)', label: 'Gemini Neon (Medium)', modelId: 'gemini-neon-medium', efforts: [] }] }); // no other maker, no Orchestrator
  assert.deepEqual(agy.cli.got().map((m) => m.method), ['initialize', 'session/new']); assert.deepEqual(await claude.program.who(), { plan: 'max' }); assert.deepEqual(await codex.program.who(), { plan: 'ChatGPT', models: undefined });
  for (const a of [agy, claude, codex]) { assert.equal(a.cli.asked(), 0); a.clean(); }
  assert.equal((await failure(setup(t, 'agy', { models: [{ name: 'Other Maker', modelId: 'other-1' }] }).program.who())).code, 'model'); assert.equal((await failure(setup(t, 'agy', { models: undefined }).program.who())).code, 'model');
  for (const [change, code] of [[(home) => rmSync(path.join(home, 'auth.json')), 'auth_none'], ...(WINDOWS ? [] : [[(home) => chmodSync(path.join(home, 'auth.json'), 0o644), 'auth_file']]), [(home) => codexSignIn(home, { tokens: {} }), 'auth_old']]) { const a = setup(t, 'codex'); change(a.home); assert.equal((await failure(a.program.who())).code, code); a.clean(); }
});
test('codex: its own list of models counts when it is sound, else the one that came with the app', async (t) => {
  const level = (...l) => l.map((effort) => ({ effort })), model = (slug, more) => ({ slug, visibility: 'list', supported_reasoning_levels: level('max', 'low', 'odd'), default_reasoning_level: 'low', input_modalities: ['text', 'image'], ...more });
  const with_ = (text, link) => { const a = setup(t, 'codex'), file = path.join(a.home, 'models_cache.json'); writeFileSync(link ? `${file}.real` : file, typeof text === 'string' ? text : JSON.stringify(text)); if (link) symlinkSync(`${file}.real`, file); return a.program.who().then((w) => w.models); };
  const good = { models: [model('new-one'), model('hidden', { visibility: 'hide' }), model('blind', { input_modalities: ['text'] }), model('--flag'), model('x'.repeat(121)), model('odd-default', { default_reasoning_level: 'odd' }), model('no-effort', { supported_reasoning_levels: [] })] };
  assert.deepEqual(await with_(good), [{ id: 'new-one', label: 'new-one', efforts: ['default', 'low', 'max'], usual: 'low' }, { id: 'odd-default', label: 'odd-default', efforts: ['default', 'low', 'max'], usual: undefined }, { id: 'no-effort', label: 'no-effort', efforts: [], usual: undefined }]);
  for (const bad of ['', 'not json', 'null', '{}', { models: [] }, { models: {} }, { models: [null] }, { models: [model('a', { supported_reasoning_levels: undefined })] }, { models: [model('a'), model('a')] }]) assert.equal(await with_(bad), undefined, JSON.stringify(bad)); if (LINKS) assert.equal(await with_(good, true), undefined);
});
