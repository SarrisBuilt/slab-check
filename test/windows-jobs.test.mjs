// Windows job objects. First what is Node's part of it, with a script in place of PowerShell, so that it runs on Linux and macOS. Then, on Windows, the real thing: what a
// dead server left behind is found and ended, and nobody else is. More of the real thing is in platform.test.mjs and cli.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { childEnv, cleanDeadJobDirs, noteBox, systemTool } from '../src/cli-exec.mjs';
import { HELPER, JOB_SOURCE, quoteArg, recoverJobs, startJob } from '../src/windows-jobs.mjs';
import { WINDOWS, alive, startOf, tempDir, until } from '../support/helpers.mjs';

const failure = async (promise) => { try { await promise; } catch (e) { return [e.constructor.name, e.step, e.unsure]; } return 'none'; };
const NAME = 'Local\\slab-check-job-01234567-89ab-cdef-0123-456789abcdef', TIME = '134116776000000000', text = (s) => Buffer.from(s, 'base64').toString();
const deadPid = () => new Promise((r) => { const c = spawn(process.execPath, ['-e', ''], { windowsHide: true }); c.on('exit', () => r(c.pid)); });

test('the class for PowerShell goes over as one line, without a comment that would swallow the rest', () => {
  assert.equal(HELPER.firstLine.split('\n').length, 2); assert.doesNotMatch(JOB_SOURCE.replaceAll(/"[^"\n]*"/g, ''), /\/\/|^\s*#/m); assert.doesNotMatch(HELPER.args.join(' '), /"/); // a quote would not survive the way PowerShell reads its command line
  assert.ok(HELPER.args.join(' ').length < 4000); for (const word of ['0x2000;', '0x20002', '0x2000D', '0x4u | 0x400u | 0x80000u | 0x8000000u']) assert.ok(JOB_SOURCE.includes(word), word);
});
test('an argument is written so that a Windows program reads it back', () => {
  for (const [arg, want] of [['a', 'a'], ['', '""'], ['a b', '"a b"'], ['a"b', '"a\\"b"'], ['a\\', 'a\\'], ['a b\\', '"a b\\\\"'], ['a\\"b', '"a\\\\\\"b"'], ['C:\\x\\y', 'C:\\x\\y'], ['\t', '"\t"']]) assert.equal(quoteArg(arg), want, arg);
});

// ---- with a stand-in ----
/** Everything goes on in a folder of its own: elsewhere the pipes are files in the current one. Returns that folder, and host(body): a helper that says it is ready and then does what body says, with say(...) for one event. */
function standIns(t) {
  const dir = tempDir(t), before = process.cwd(); process.chdir(dir); t.after(() => process.chdir(before)); let n = 0;
  const write = (file, body) => { writeFileSync(file, `#!${process.execPath}\nconst say = (s) => process.stdout.write(s + '\\n'), note = (s) => require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, 'seen'))}, s + '\\n'), text = (s) => Buffer.from(s, 'base64').toString(), lines = require('node:readline').createInterface({ input: process.stdin }); let first = true; lines.on('line', (l) => { if (first) { first = false; start(); } else order(l.split(' ')); }).on('close', () => process.exit()); let start = () => say('ready 77 ${TIME}'), order = () => {}; ${body}`); chmodSync(file, 0o755); return file; };
  return { dir, write, host: (body) => ({ powershell: write(path.join(dir, `ps-${n++}`), body), env: { PATH: process.env.PATH } }), seen: () => (existsSync(path.join(dir, 'seen')) ? readFileSync(path.join(dir, 'seen'), 'utf8').trim().split('\n') : []) };
}
const ELSEWHERE = { skip: WINDOWS && 'a script cannot stand in for an .exe there' };
test('without the helper nothing is started, and it says why', ELSEWHERE, async (t) => {
  const { dir, host, seen } = standIns(t), boxes = [], start = (h, more = {}) => failure(startJob(h, '/x', ['a'], { cwd: dir, env: { A: '1' }, endMs: 100, prepare: (b) => boxes.push(b), ...more }));
  assert.deepEqual(await start({ powershell: path.join(dir, 'gone'), env: {} }), ['JobError', 'powershell ENOENT', false]);
  assert.deepEqual(await start(host("start = () => say('\\uFEFFbroken - COMPILER_ERRORS,AddType');")), ['JobError', 'powershell COMPILER_ERRORS,AddType', false]);
  assert.deepEqual(await start(host('start = () => process.exit(1);')), ['JobError', 'powershell ended', false]); assert.deepEqual(boxes, []);
  assert.deepEqual(await start(host("order = (w) => { if (w[0] === 'spawn') process.exit(1); };")), ['JobError', 'powershell ended', true]); // it may have started by then
  assert.deepEqual(await start(host(''), { env: { A: 'x\0y' } }), ['JobError', 'a zero in an argument', false]);
  const h = host("order = (w) => { note([w[0], ...w.slice(2).map(text)].join('|')); say('failed ' + w[1] + ' CreateProcessW 2'); };");
  assert.deepEqual(await start(h, { stopped: () => true }), ['JobError', 'stopped', false]); // told to stop while the helper was getting ready
  assert.deepEqual(await start(h, { prepare() { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); } }), ['JobError', 'preparing it ENOSPC', false]); assert.deepEqual(seen(), []); // without a note there is not even an order
  boxes.length = 0; assert.deepEqual(await start(h, { env: { b: '2', A: '1', C: undefined } }), ['JobError', 'CreateProcessW 2', false]); const [{ jobName, ...self }] = boxes, id = /^Local\\slab-check-job-([\da-f-]{36})$/.exec(jobName)[1], pipe = `\\\\.\\pipe\\sc-${process.pid}-${id}`;
  assert.deepEqual(self, { helperPid: 77, helperStart: TIME }); assert.deepEqual(seen(), [`spawn|${jobName}|/x|"/x" a|${dir}|A=1\0b=2\0|${pipe}-in|${pipe}-out|${pipe}-err`]); assert.deepEqual(readdirSync(dir).filter((f) => f.includes('pipe')), []);
});
test('folders of a dead server on Windows: one goes only when the helper says that nothing is left of it, and without a sound note it is not even asked', ELSEWHERE, async (t) => {
  const { dir, write, seen } = standIns(t), dead = await deadPid(), bin = path.join(dir, 'bin'), before = process.env.PATH; mkdirSync(bin); process.env.PATH = `${bin}:${before}`; t.after(() => { process.env.PATH = before; });
  const good = { jobName: NAME, helperPid: 4_000_000, helperStart: TIME, bin: 'C:\\x.exe' }, child = { childPid: 4_000_001, childStart: '9223372036854775807' }, tool = systemTool(process.env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'); // here that whole path is a name to look up
  /** One folder for each note; an object is written the way a job does it, a string as it is, null not at all. Resolves to the names of those that stay. */
  async function clean(notes, helper) {
    const dataDir = tempDir(t), at = (name) => path.join(dataDir, 'tmp', `run-${dead}-${name}`); if (helper) write(path.join(bin, tool), helper); else writeFileSync(path.join(bin, tool), '');
    for (const [name, note] of Object.entries(notes)) { mkdirSync(at(name), { recursive: true }); writeFileSync(path.join(at(name), 'auth.json'), 'x'); if (typeof note === 'string') writeFileSync(path.join(at(name), '.owner.json'), note); else if (note) noteBox(at(name), note.none ? null : note); }
    await cleanDeadJobDirs(dataDir, 'win32'); return readdirSync(path.join(dataDir, 'tmp')).map((n) => n.replace(`run-${dead}-`, '')).sort();
  }
  const odd = { missing: null, empty: '', cut: '{"serverPid":1,"jobN', nothing: 'null', list: '[]', number: '5', old: JSON.stringify({ serverPid: 1, childPid: 2, bin: 'x', childStart: TIME }), noName: { ...good, jobName: undefined }, nullName: { ...good, jobName: null }, otherName: { ...good, jobName: 'Local\\other' }, global: { ...good, jobName: NAME.replace('Local', 'Global') }, longName: { ...good, jobName: `${NAME}0` },
    noHelper: { ...good, helperPid: undefined }, textPid: { ...good, helperPid: '7' }, noPid: { ...good, helperPid: 0 }, noTime: { ...good, helperStart: undefined }, numberTime: { ...good, helperStart: 5 }, badTime: { ...good, helperStart: 'x' }, longTime: { ...good, helperStart: '9223372036854775808' }, halfChild: { ...good, childPid: 5 }, otherHalf: { ...good, childStart: TIME }, badChild: { ...good, childPid: 5, childStart: '' } };
  assert.deepEqual(await clean(odd), Object.keys(odd).sort()); assert.deepEqual(await clean({ early: { none: true }, 'free.old': null }), []); // nothing was started in the first one yet, and the second was shown to be free before
  for (const useless of ['order = () => process.exit(1);', "start = () => say('broken - x');", 'start = () => process.exit(1);']) assert.deepEqual(await clean({ a: good }, useless), ['a'], useless);
  // This one stays from here on, and says what the file says.
  const answer = path.join(dir, 'answer'), helper = `order = (w) => { note([w[0], w[2], ...w.slice(3).map((s, i) => (i % 5 ? s : text(s)))].join('|')); say('recovered ' + w[1] + require('node:fs').readFileSync(${JSON.stringify(answer)}, 'utf8')); };`;
  for (const [words, stay] of [['', ['a']], [' ok ok', ['a']], [' OK', ['a']], [' OpenProcess-5', ['a']], [' ok', []]]) { writeFileSync(answer, words); assert.deepEqual(await clean({ a: good }, helper), stay, words); }
  writeFileSync(answer, ' ok NotEmpty-0 ok'); assert.deepEqual(await clean({ a: good, b: { ...good, ...child }, c: good, d: null }, helper), ['b', 'd']); assert.equal(seen().at(-1), `recover|5000|${[0, 1, 2].map((i) => [NAME, 4_000_000, TIME, ...(i === 1 ? Object.values(child) : [0, 0])].join('|')).join('|')}`);
});

// ---- the real thing ----
const HOST = () => ({ powershell: systemTool(process.env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), env: childEnv(process.env) }), tick = (time, by) => String(BigInt(time) + by);
/** What is left by a server that died while its helper hung: the program is over, one it started is not and works elsewhere. That one cries out when the job folder goes before it does. */
async function leftBehind(t) {
  const dataDir = tempDir(t), away = tempDir(t), dead = await deadPid(), jobDir = path.join(dataDir, 'tmp', `run-${dead}-x`), guard = path.join(jobDir, 'guard'), cry = path.join(away, 'too-early'); mkdirSync(jobDir, { recursive: true }); writeFileSync(guard, 'x');
  const stay = `const fs = require('node:fs'); setInterval(() => { if (!fs.existsSync(${JSON.stringify(guard)})) fs.writeFileSync(${JSON.stringify(cry)}, 'x'); }, 2);`;
  const leave = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stay)}], { cwd: ${JSON.stringify(away)}, detached: true, windowsHide: true, stdio: 'ignore' }); c.unref(); console.log(c.pid); setTimeout(() => process.exit(0), 300);`;
  // The helper of this process plays that of the dead server: it holds the job object, and nobody tells it anything any more.
  let box, said = ''; const job = await startJob(HOST(), process.execPath, ['-e', leave], { cwd: jobDir, env: childEnv(process.env), endMs: 5000, prepare: (b) => { box = b; } }); t.after(() => job.end()); job.stdout.on('data', (d) => { said += d; }); job.stderr.resume(); await job.exited; await until(() => said.includes('\n'));
  const left = Number(said), note = { ...box, bin: process.execPath, childPid: job.pid, childStart: job.started };
  /** [the program, the helper, the one it left, the folder] */
  const state = () => [alive(job.pid), alive(box.helperPid), alive(left), existsSync(jobDir)]; assert.deepEqual(state(), [false, true, true, true]);
  /** What the next server does, in a process and with a helper of its own. */
  const clean = async () => { const c = spawn(process.execPath, ['--input-type=module', '-e', `const { cleanDeadJobDirs } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await cleanDeadJobDirs(${JSON.stringify(dataDir)});`], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] }); assert.equal(await new Promise((r) => { c.on('exit', r); }), 0); return state(); };
  return { job, box, note, jobDir, clean, tooEarly: () => existsSync(cry) };
}
test('Windows: a job object that outlived its server is ended with all in it, then its helper, and only then the folder goes, also when the program itself is long over', { skip: !WINDOWS }, async (t) => {
  const { job, note, jobDir, clean, tooEarly } = await leftBehind(t), owner = path.join(jobDir, '.owner.json');
  for (const odd of [null, '{"jobName":"Local', { ...note, jobName: undefined }, { ...note, helperStart: undefined }, { ...note, helperPid: undefined }]) { if (typeof odd === 'string') writeFileSync(owner, odd); else if (odd) noteBox(jobDir, odd); assert.deepEqual(await clean(), [false, true, true, true], JSON.stringify(odd)); }
  assert.deepEqual(await recoverJobs(HOST(), [note], 5000), ['Itself-0']); // a helper does not take itself for an old one
  noteBox(jobDir, note); assert.deepEqual(await clean(), [false, false, false, false]); assert.equal(tooEarly(), false); assert.equal(await job.end(), false); // its helper is gone, so it cannot say
});
test('Windows: a job object that somebody still holds is emptied, but its folder stays', { skip: !WINDOWS }, async (t) => {
  const { job, note, jobDir, clean, tooEarly } = await leftBehind(t); // the note has the wrong helper, a tick away, so the right one is left alone
  noteBox(jobDir, { ...note, helperStart: tick(note.helperStart, 1n) }); assert.deepEqual(await clean(), [false, true, false, true]); assert.equal(tooEarly(), false);
  assert.equal(await job.end(), true); assert.deepEqual(await clean(), [false, true, false, false]); // let go of now
});
test('Windows: only the very process that is meant is ended, never another one that has its number', { skip: !WINDOWS }, async (t) => {
  // The same program three times: only the exact time tells them apart.
  const [one, two, three] = [1, 2, 3].map(() => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' }); t.after(() => c.kill()); return { pid: c.pid, start: startOf(c.pid) }; });
  const box = { jobName: NAME, helperPid: two.pid, helperStart: tick(two.start, 1n) }, end = async (...boxes) => [...await recoverJobs(HOST(), boxes.map((b) => ({ ...box, ...b })), 3000), ...[one, two, three].map(({ pid }) => alive(pid))];
  for (const by of [1n, -1n, 10_000_000n]) { assert.deepEqual(await end({ childPid: one.pid, childStart: tick(one.start, by) }), ['ok', true, true, true], `program ${by}`); assert.deepEqual(await end({ helperPid: one.pid, helperStart: tick(one.start, by) }), ['ok', true, true, true], `helper ${by}`); }
  assert.deepEqual(await end({ helperPid: one.pid, helperStart: one.start }), ['AnotherProgram-0', true, true, true]); // the very process, but it is no PowerShell
  // One problem does not keep the others from being ended, nor does it count for them. And once a program is over, its number is nobody's business.
  assert.deepEqual(await end({ helperPid: two.pid, helperStart: two.start }, { childPid: three.pid, childStart: three.start }), ['AnotherProgram-0', 'ok', true, true, false]); assert.deepEqual(await end({ childPid: three.pid, childStart: three.start }), ['ok', true, true, false]);
});
/**
 * A helper that breaks down right after Windows made the program: before that first runs, and before anybody was told its number. what: the line of C# that does it. There is
 * nothing in the app that could ask for this: it is put into the source, in a process of its own that plays the server, before that hands it to PowerShell.
 */
async function breaksDown(t, what) {
  const dataDir = tempDir(t), away = tempDir(t), jobDir = path.join(dataDir, 'tmp', `run-${await deadPid()}-x`), told = path.join(away, 'pid'), ran = path.join(away, 'ran'); mkdirSync(jobDir, { recursive: true });
  const fault = `File.WriteAllText(Text("${Buffer.from(told).toString('base64')}"), made.ProcessId + " ."); ${what}`, src = (name) => JSON.stringify(new URL(`../src/${name}.mjs`, import.meta.url).href);
  const code = `const { HELPER, startJob } = await import(${src('windows-jobs')}), { childEnv, noteBox, systemTool } = await import(${src('cli-exec')}), here = 'job.Process = made.Process;', parts = HELPER.firstLine.split(here); if (parts.length !== 2) throw new Error('the place is not there');
    HELPER.firstLine = parts.join(here + ${JSON.stringify(` ${fault} `)}); const host = { powershell: systemTool(process.env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), env: childEnv(process.env) }, run = 'require("node:fs").writeFileSync(' + JSON.stringify(${JSON.stringify(ran)}) + ', "x")';
    try { await startJob(host, process.execPath, ['-e', run], { cwd: ${JSON.stringify(jobDir)}, env: childEnv(process.env), endMs: 5000, prepare: (b) => noteBox(${JSON.stringify(jobDir)}, { ...b, bin: process.execPath }) }); console.log('started'); } catch (e) { console.log(JSON.stringify([e.step, e.unsure])); }`;
  const server = spawn(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }), over = new Promise((r) => { server.on('close', r); }); let out = ''; server.stdout.on('data', (d) => { out += d; }); t.after(() => server.kill('SIGKILL'));
  await until(() => existsSync(told) && readFileSync(told, 'utf8').endsWith('.'), 30_000); const program = Number(readFileSync(told, 'utf8').split(' ')[0]), note = JSON.parse(readFileSync(path.join(jobDir, '.owner.json'), 'utf8')); t.after(() => { try { process.kill(program, 'SIGKILL'); } catch { /* gone, as it should be */ } });
  assert.equal(note.childPid, undefined); // all there is to go by is the name of the job object
  return { program, helper: note.helperPid, clean: () => cleanDeadJobDirs(dataDir), folder: () => existsSync(jobDir), ran: () => existsSync(ran), end: async () => { await over; return JSON.parse(out); } };
}
test('Windows: a helper that dies right after the program was made takes it along, before it ever ran', { skip: !WINDOWS }, async (t) => {
  const b = await breaksDown(t, 'TerminateProcess(GetCurrentProcess(), 1);'); assert.deepEqual(await b.end(), ['powershell ended', true]); await until(() => !alive(b.program)); // Windows does that by itself
  assert.deepEqual([alive(b.helper), b.folder(), b.ran()], [false, true, false]); await b.clean(); assert.deepEqual([b.folder(), b.ran()], [false, false]);
});
test('Windows: a helper that hangs right after the program was made: the next server ends both, and only then the folder goes', { skip: !WINDOWS }, async (t) => {
  const b = await breaksDown(t, 'Thread.Sleep(Timeout.Infinite);'); assert.deepEqual([alive(b.program), alive(b.helper), b.folder()], [true, true, true]);
  let early = false; const watch = setInterval(() => { if (!b.folder() && (alive(b.program) || alive(b.helper))) early = true; }, 1); t.after(() => clearInterval(watch));
  await b.clean(); assert.deepEqual([alive(b.program), alive(b.helper), b.folder(), b.ran(), early], [false, false, false, false, false]); assert.deepEqual(await b.end(), ['powershell ended', true]);
});
test('Windows: two job objects of one helper are both ended before it goes', { skip: !WINDOWS }, async (t) => {
  const dead = await deadPid(), dataDir = tempDir(t), jobs = await Promise.all([1, 2].map(async (n) => {
    const jobDir = path.join(dataDir, 'tmp', `run-${dead}-${n}`); mkdirSync(jobDir, { recursive: true }); let box; const job = await startJob(HOST(), process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: jobDir, env: childEnv(process.env), endMs: 3000, prepare: (b) => { box = b; } }); t.after(() => job.end()); noteBox(jobDir, { ...box, bin: process.execPath }); return { job, box }; })); // killed before the second note, which has the number of the program
  assert.equal(jobs[0].box.helperPid, jobs[1].box.helperPid); assert.notEqual(jobs[0].box.jobName, jobs[1].box.jobName); const c = spawn(process.execPath, ['--input-type=module', '-e', `const { cleanDeadJobDirs } = await import(${JSON.stringify(new URL('../src/cli-exec.mjs', import.meta.url).href)}); await cleanDeadJobDirs(${JSON.stringify(dataDir)});`], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] }); await new Promise((r) => { c.on('exit', r); });
  assert.deepEqual([...jobs.map(({ job }) => alive(job.pid)), alive(jobs[0].box.helperPid), readdirSync(path.join(dataDir, 'tmp'))], [false, false, false, []]);
});
