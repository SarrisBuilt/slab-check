// The AI providers that are programs on this machine, signed in to a subscription: agy, claude and codex.
// Each is asked one question about one card, with no key and no tools. Before anything is sent the program has to know every option
// that shuts it in, and to show that it runs on a subscription. A tool that starts anyway ends the run.
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CLI_TIMEOUT_MS, CliError, childEnv, homeOf, readRegular, runCli, systemTool } from './cli-exec.mjs';
import { EFFORTS, MAX_MODELS, ORCHESTRATOR, badModelName, modelWords } from './config.mjs';
import { EXT } from './files.mjs';
import { SCHEMA, forAnthropic, jsonInstructions, photoLine } from './prompts.mjs';

const GATE = fileURLToPath(new URL('./agy-gate.mjs', import.meta.url)), exec = promisify(execFile);
const HELD_PER_JOB = 0.01, CHECK_MS = 15_000;

const SIGN_IN = { agy: 'agy', claude: 'claude auth login', codex: 'codex login' };
const signIn = (ai) => `Run "${SIGN_IN[ai.provider]}" in a terminal on the server, sign in with your subscription, then try again.`;
/** What the user is told. The program's own words stay in the server log. */
const MESSAGES = {
  auth: (ai) => `${ai.label} is not signed in on the server. ${signIn(ai)}`,
  auth_unknown: (ai) => `${ai.label} did not confirm which account it uses, so nothing was sent. ${signIn(ai)}`,
  auth_api: (ai) => `${ai.label} is not signed in to a subscription, so this could be billed to an API account. Nothing was sent. ${signIn(ai)}`,
  auth_none: (ai) => `${ai.label} has no sign-in file, so nothing was sent. ${signIn(ai)} A sign-in that is only in the system keyring or the macOS keychain does not work here: put cli_auth_credentials_store = "file" in its config.toml, then sign in again.`,
  auth_file: (ai) => `The sign-in file of ${ai.label} (auth.json) cannot be trusted, so nothing was sent. It has to be a regular file that is yours and that nobody else can read, and neither it nor a folder above it may be a link. ${signIn(ai)}`,
  auth_old: (ai) => `The sign-in of ${ai.label} is about to run out, or does not say how long it lasts, so nothing was sent. ${signIn(ai)}`,
  auth_settings: (ai) => `${ai.label} has its own settings for which account or model provider to use, or they cannot be read, so this could be billed to an API account. Nothing was sent. Check modelProvider in its settings.json, then try again.`,
  auth_plan: (ai) => `${ai.label} is signed in to a plan that Slab Check does not know as a subscription, so nothing was sent. The server log has its name.`,
  tier: (ai) => `${ai.label} is not signed in to the plan that AGY_REQUIRE_TIER in .env asks for, so nothing was sent.`,
  options: (ai) => `${ai.label} on this machine does not offer every option that keeps its tools and your own rules out, so nothing was sent. Update it, then try again. The server log says more.`,
  quota: (ai) => `The subscription behind ${ai.label} is at its limit for now. Try again after it resets.`,
  quota_unknown: () => 'Could not read how much of the subscription is left, so nothing was sent. Try again in a moment.',
  model: (ai) => `${ai.label} does not offer ${modelWords(ai.model)} on this subscription. Pick another one, or check the model names in .env.`,
  not_found: (ai) => `${ai.label} could not be started. Install it on the machine that runs Slab Check, or set ${ai.provider.toUpperCase()}_BIN in .env.`,
  unsupported_windows_shim: (ai) => `${ai.label} is installed, but started by a .cmd file that Slab Check does not know, and those are not run. Set ${ai.provider.toUpperCase()}_BIN in .env to the full path of its .exe file, or of its Node script (.js, .mjs or .cjs), then restart Slab Check.`,
  jobs: (ai) => `${ai.label} was not started: Windows PowerShell, which keeps hold of everything it starts, did not work. A virus scanner or a company policy can block it. The server log says more.`,
  timeout: (ai) => `${ai.label} did not answer in time and was stopped. Try again.`,
  too_large: (ai) => `${ai.label} returned a response that was too large.`,
  policy: (ai) => `${ai.label} tried to use a tool, which Slab Check does not allow, so the run was stopped.`,
  gate: () => 'The check that keeps tools turned off did not work, so nothing was sent. The server log says why.',
  no_answer: (ai) => `${ai.label} sent an empty answer. Try again.`,
  crashed: (ai) => `${ai.label} stopped unexpectedly. Try again.`,
};
export const cliMessage = (code, ai) => (MESSAGES[code] ?? MESSAGES.crashed)(ai);

/** Which of the errors above a program's own words mean. */
function classify(text) {
  if (/quota|resource.?exhausted|rate.?limit|too many requests|\b429\b|usage limit|hit your [\w -]*limit|spending limit|out of credits/i.test(text)) return 'quota';
  if (/unauthenticated|unauthorized|not (?:logged|signed) in|(?:log|sign).?in (?:is )?required|run \/login|\b401\b|invalid_grant/i.test(text)) return 'auth';
  if (/model\b.{0,120}(?:not (?:exist|found|supported|available)|no access)/i.test(text)) return 'model';
  return 'crashed';
}
const ended = ({ code, stderr }, said = '') => new CliError(classify(`${said}\n${stderr}`), `exit ${code}: ${stderr} ${said}`);
const event = (line) => { try { const e = JSON.parse(line); return e !== null && typeof e === 'object' ? e : {}; } catch { return {}; } }; // anything else it prints is not for us
const readAll = async (io) => { let out = ''; io.onLine((line) => { out += `${line}\n`; }); io.end(); return { ...await io.closed, out }; };
/** Asks a program something about itself. A program that hangs, floods or cannot be run properly counts as `unknown`, never as fine. */
const check = (run, args, unknown, more) => run({ timeoutMs: CHECK_MS, args, session: readAll, ...more })
  .catch((e) => { throw e instanceof CliError && !['timeout', 'too_large', 'crashed'].includes(e.code) ? e : new CliError(unknown, e.code); });

// ---- before the first question ----
/** What each program has to offer, going by its own help. */
const OPTIONS = {
  agy: [['acp', '--help'], ['--include-default-customizations']],
  claude: [['--help'], ['--tools', '--setting-sources', '--safe-mode', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--permission-prompts', '--json-schema', '--no-session-persistence', '--disable-slash-commands', '--effort']],
  codex: [['exec', '--help'], ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--disable', '--sandbox', '--output-schema', '--skip-git-repo-check', '--json']],
};
/** Is there a line that explains this option? A mention inside the text of another one, further to the right, does not count. */
const explains = (help, option) => new RegExp(`^ {0,8}(?:--?[\\w-]+,? +)*${option}(?![\\w-])`, 'm').test(help);
/** Codex features next to TOOLS_OFF that not every version has, and that refuse to start when they are named to one without them. */
const MAY_HAVE = ['hooks', 'plugins', 'view_image'];
async function look({ provider }, run) {
  const [args, wanted] = OPTIONS[provider], more = provider === 'codex' ? { vars: (jobDir) => ({ CODEX_HOME: jobDir }) } : {}; // an empty home, not the user's
  const { code, out, stderr } = await check(run, args, 'options', more), missing = wanted.filter((option) => !explains(`${out}\n${stderr}`, option));
  const lacks = (why) => new CliError('options', why, why); // an exit code and names from the list above, nothing of what it printed
  if (code !== 0 || missing.length) throw lacks(`exit ${code}, missing: ${missing.join(', ') || 'nothing'}`);
  if (provider !== 'codex') return {};
  const list = await check(run, ['features', 'list'], 'options', more), has = new Set(list.out.split('\n').map((line) => line.trim().split(/\s+/)[0]));
  if (list.code !== 0 || !has.has('shell_tool')) throw lacks(`exit ${list.code}, no list of features`);
  return { off: MAY_HAVE.filter((f) => has.has(f)) };
}
const looked = new Map();
/** For the tests: forget which programs were looked at. */
export const forgetLooks = () => looked.clear();
/** Once per program, and again after a failure, so that an update needs no restart. No question and no account is involved. */
function lookOnce(ai, run) {
  const key = `${ai.provider} ${ai.bin}`;
  if (!looked.has(key)) { const found = look(ai, run); looked.set(key, found); found.catch(() => looked.delete(key)); }
  return looked.get(key);
}
const isSet = (v) => ![undefined, null, ''].includes(v);

// ---- agy: the Agent Client Protocol, JSON-RPC over stdin and stdout ----
/**
 * The hook for the shell that agy hands it to, sh -c or on Windows cmd /c: { command, script }. script is what gate.cmd next to hooks.json has to hold, null
 * elsewhere. On Windows agy may escape quotes on their way to cmd, which breaks any line that has some. So the line there has neither quotes nor spaces, and the
 * file has the rest. cmd has no way to write some characters safely; a path with one of those is refused.
 */
export function buildHook(parts, platform = process.platform) {
  if (platform !== 'win32') return { command: parts.map((p) => `'${p.replaceAll("'", `'\\''`)}'`).join(' '), script: null };
  if (parts.some((p) => /[%"!&|<>^\p{Cc}]|\\$/u.test(p))) throw new CliError('gate', 'unsafe_hook_path', 'unsafe_hook_path');
  const line = parts.map((p) => `"${p}"`).join(' '), utf8 = /[^\x20-\x7e]/.test(line) ? `"${systemTool(process.env, 'chcp.com')}" 65001 <nul >nul\r\n` : ''; // else cmd reads a name like Jané in the code page of the system
  return { command: '.\\gate.cmd', script: `@echo off\r\n${utf8}${line}\r\n` };
}
/** Whatever is asked, and also what is no question at all: the only answer is no. */
const GATE_TESTS = ['{"toolCall":{"name":"run_command","args":{"CommandLine":"id"}}}', '{"toolCall":{"name":"read_file","args":{"Path":"x"}}}', '{not-json'];
/**
 * agy ignores a hook that fails to run, so the very hook this job gets proves itself first, through the same shell and from the same folder. On Windows also
 * with quotes around it, the other way it may arrive there. Resolves to the line for hooks.json. The job folder must hold .agents already. gate: for the tests.
 */
export async function checkGate(jobDir, env = process.env, gate = GATE) {
  const no = (why) => new CliError('gate', why, why), cwd = path.join(jobDir, '.agents'), { command, script } = buildHook([process.execPath, gate]);
  const [shell, flag] = script ? [systemTool(env, 'cmd.exe'), '/c'] : ['/bin/sh', '-c'], lines = script ? [command, `"${command}"`] : [command];
  const ask = async (line, input) => {
    const run = exec(shell, [flag, line], { cwd, env: childEnv(env), timeout: 10_000, windowsHide: true, windowsVerbatimArguments: true });
    run.child.stdin.on('error', () => {}); run.child.stdin.end(input); return JSON.parse((await run).stdout).decision; // an exit code other than 0 fails here
  };
  let said, timer; const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('late')), 12_000); }); // when cmd is ended, what it started can still hold on to the answer
  try { if (script) writeFileSync(path.join(cwd, 'gate.cmd'), script, { mode: 0o600 }); said = await Promise.race([late, Promise.all(lines.flatMap((line) => GATE_TESTS.map((input) => ask(line, input))))]); } catch { throw no('the tool gate does not run'); } finally { clearTimeout(timer); }
  if (said.some((s) => s !== 'deny')) throw no('the tool gate does not refuse');
  return command;
}
async function installGate(jobDir, env) {
  const dir = path.join(jobDir, '.agents'); mkdirSync(dir, { mode: 0o700 });
  const command = await checkGate(jobDir, env);
  writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ 'slab-check-gate': { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command, timeout: 15 }] }] } }), { mode: 0o600 });
}
/** The plans that are known to be subscriptions. One that is billed by use, or that nobody has heard of, is not in here. */
const PLANS = /^(?:(?:ws-)?gemini-teams?-(?:standard|premium)-tier|(?:google-ai-|g1-)?(?:free|pro|ultra|individual|enterprise)(?:-tier)?|teams?-(?:standard|premium))$/i;
/** With modelProvider set, agy leaves the plan it is signed in to and uses an API key or another service. */
function checkSettings(home) {
  const unreadable = (reason) => new CliError('auth_settings', 'its settings.json cannot be read', reason);
  let bytes; try { bytes = readRegular(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'settings.json'); } catch (e) { throw unreadable(e.reason); }
  if (!bytes) return; // none: it runs on its sign-in
  let settings; try { settings = JSON.parse(bytes); } catch { throw unreadable('settings.json: not JSON'); }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings) || isSet(settings.modelProvider)) throw new CliError('auth_settings', 'modelProvider is set, or settings.json holds no settings');
}
/**
 * The models of a session that run on the subscription. agy also lists other makers' models: those are billed by use, outside the plan and outside
 * the quota. Orchestrator models start agents of their own, and those need tools. Either name can give one away.
 */
const ownModels = (session) => (Array.isArray(session.models?.availableModels) ? session.models.availableModels : [])
  .filter((m) => [m?.name, m?.modelId].every((s) => !badModelName(s, true) && !ORCHESTRATOR.test(s)) && /^gemini-/i.test(m.modelId));

function createAgy({ ai, run: runPlain, env }) {
  // The home folder that is looked at here is also the one agy gets. On Windows it goes by USERPROFILE, whatever HOME says.
  const home = homeOf(env), vars = () => (process.platform === 'win32' ? { USERPROFILE: home } : { HOME: home }), run = (o) => runPlain({ vars, ...o });
  /** The smallest share left in any window of the subscription. Anything unreadable counts as unknown, never as enough. */
  async function quotaLeft(signal) {
    const { code, out, stderr } = await check(run, ['usage', '--json'], 'quota_unknown', { signal });
    let left; try { left = JSON.parse(out).command.data.groups.find((g) => g.name === 'Gemini Models').buckets.map((b) => b.remaining_fraction); } catch { /* checked below */ }
    if (code !== 0 || !left?.length || !left.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) throw new CliError(classify(`${out}\n${stderr}`) === 'auth' ? 'auth' : 'quota_unknown', `exit ${code}: ${stderr} ${out}`);
    return Math.min(...left);
  }
  let queue = Promise.resolve(), inFlight = 0;
  /**
   * Lets one job in at a time, each on a fresh reading. A job still running may not show in that reading yet, so it holds back a share.
   * The reading is also proof of a subscription, so it is needed without a reserve too.
   */
  function admit(signal) {
    const turn = queue.then(async () => {
      checkSettings(home); const left = await quotaLeft(signal);
      if (ai.quotaReserve && left - inFlight * HELD_PER_JOB <= ai.quotaReserve) throw new CliError('quota', `${left} left with ${inFlight} running`);
      inFlight++; return () => { inFlight--; };
    });
    queue = turn.catch(() => {});
    return turn;
  }

  /** Opens a session in the job's folder, on a plan that is known to be a subscription. Nothing is asked yet. */
  async function open(io, jobDir) {
    const waiting = new Map(), messages = []; let nextId = 0;
    const send = (m) => io.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const call = (method, params) => new Promise((resolve, reject) => { const id = ++nextId; waiting.set(id, { resolve, reject }); send({ id, method, params }); });
    io.onLine((line) => {
      const m = event(line), u = m.params?.update;
      if (m.method === 'session/request_permission') {
        // Only an answer that was offered counts, so "no" is looked up. Without one on offer the question is called off, which is a no too.
        const offered = Array.isArray(m.params?.options) ? m.params.options : [], no = ['reject_once', 'reject_always'].map((kind) => offered.find((o) => o?.kind === kind)).find(Boolean);
        send({ id: m.id, result: { outcome: no ? { outcome: 'selected', optionId: no.optionId } : { outcome: 'cancelled' } } });
      }
      else if (m.method === 'session/update') {
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
          const last = messages.at(-1); if (last && last.id === u.messageId) last.text += u.content.text; else messages.push({ id: u.messageId, text: String(u.content.text) });
          // A call that was only asked for, or refused, never ran. Any other word for how it stands means that it did.
        } else if (['tool_call', 'tool_call_update'].includes(u?.sessionUpdate) && ![undefined, null, 'pending', 'failed'].includes(u.status)) throw new CliError('policy', `${u.status}: ${u.name ?? u.title}`);
      } else if (m.method && m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'Not supported' } });
      else if (waiting.has(m.id)) {
        const { resolve, reject } = waiting.get(m.id); waiting.delete(m.id);
        if (m.error) { const said = `${m.error.message} ${JSON.stringify(m.error.data ?? '')}`; reject(new CliError(classify(said), said)); } else resolve(m.result);
      }
    });
    await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'slab-check', title: 'Slab Check', version: '2.0.0' } });
    const session = await call('session/new', { cwd: jobDir, mcpServers: [] }), sessionId = session?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) throw new CliError('crashed', 'no session id');
    const plan = session._meta?.antigravity?.tier?.id;
    if (typeof plan !== 'string' || !plan.trim()) throw new CliError('auth_unknown', 'no plan in the session');
    const wrong = (code) => new CliError(code, `signed in to "${plan}"`, /^[\w.-]{1,120}$/.test(plan) ? `plan ${plan}` : 'a plan with an unusual name');
    if (!PLANS.test(plan)) throw wrong('auth_plan');
    if (ai.requireTier && !plan.toLowerCase().includes(ai.requireTier.toLowerCase())) throw wrong('tier');
    return { call, messages, sessionId, plan, models: ownModels(session) };
  }
  async function talk(io, jobDir, { model: asked, system, question, photos }) {
    const { call, messages, sessionId, models } = await open(io, jobDir), model = models.find((m) => m.name === asked || m.modelId === asked);
    if (!model) throw new CliError('model', 'not in the list, or not one of its Gemini models');
    await call('session/set_model', { sessionId, modelId: model.modelId });
    const done = await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `${system}\n\n${question}${jsonInstructions}` }, ...photos.flatMap((p) => [{ type: 'text', text: photoLine(p) }, { type: 'image', mimeType: p.mime, data: p.data }])] });
    const said = messages.map((m) => m.text.trim()).filter(Boolean), last = said.at(-1) ?? '';
    if (done?.stopReason !== 'end_turn') throw new CliError(classify(last), `stopped: ${done?.stopReason} ${last}`);
    return said.join('\n'); // all of it: the answer may stand before a closing remark, and readVision finds it
  }
  const inSession = (work, o) => run({
    ...o, prepare: async (jobDir) => { await installGate(jobDir, env); return ['acp', '--include-default-customizations=false']; },
    session: (io, jobDir) => Promise.race([work(io, jobDir), io.closed.then((end) => { throw ended(end); })]),
  });
  return {
    async ask(q) {
      const release = await admit(q.signal);
      try { return await inSession((io, jobDir) => talk(io, jobDir, q), { signal: q.signal, timeoutMs: q.timeoutMs }); } finally { release(); } // after run, and so after the last of its processes
    },
    async who({ signal }) {
      checkSettings(home); await quotaLeft(signal);
      const { plan, models } = await inSession(open, { signal, timeoutMs: 2 * CHECK_MS }), seen = new Set();
      if (!models.length) throw new CliError('model', 'no Gemini model in the list');
      return { plan, models: models.filter((m) => !seen.has(m.name) && seen.add(m.name)).map((m) => ({ id: m.name, label: m.name, modelId: m.modelId, efforts: [] })).slice(0, MAX_MODELS) };
    },
  };
}

// ---- claude: one message in, a stream of events out ----
/** Its answer goes in through a tool of its own, and the prompt says to use none. */
const CLAUDE_ANSWER = '\n- The one exception to the rule about tools: hand in that JSON object with StructuredOutput.';
function createClaude({ run }) {
  async function who({ signal }) {
    const { code, out } = await check(run, ['auth', 'status'], 'auth_unknown', { signal }), s = event(out); // what it says is never repeated: it holds an email address
    if (s.loggedIn === false) throw new CliError('auth');
    if (code !== 0 || s.loggedIn !== true) throw new CliError('auth_unknown', `exit ${code}`);
    if (s.authMethod !== 'claude.ai' || typeof s.subscriptionType !== 'string' || !s.subscriptionType) throw new CliError('auth_api');
    return { plan: /^[\w-]{1,30}$/.test(s.subscriptionType) ? s.subscriptionType : '' };
  }
  return {
    who,
    async ask({ model, effort, system, question, photos, signal, timeoutMs }) {
      await who({ signal });
      return run({
        signal, timeoutMs,
        args: ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
          '--json-schema', JSON.stringify(forAnthropic(SCHEMA)), '--system-prompt', system + CLAUDE_ANSWER,
          '--tools', '', '--setting-sources', '', '--safe-mode', // the last two keep the user's own hooks, settings and CLAUDE.md files out
          '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
          '--no-session-persistence', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', model, ...(effort ? ['--effort', effort] : [])],
        async session(io) {
          let result, structured;
          io.onLine((line) => {
            const e = event(line), content = e.type === 'assistant' ? e.message?.content : null;
            for (const b of Array.isArray(content) ? content : []) {
              if (!/tool_use$/.test(b?.type)) continue;
              if (b.name !== 'StructuredOutput') throw new CliError('policy', `${b.type}: ${b.name}`); // that one is how it hands in its answer
              structured = b.input;
            }
            if (e.type === 'result') result = e;
          });
          const content = [{ type: 'text', text: question }, ...photos.flatMap((p) => [{ type: 'text', text: photoLine(p) }, { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }])];
          io.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
          const end = await io.closed, answer = result?.structured_output ?? structured;
          if (end.code !== 0 || !result || result.is_error) throw ended(end, `${result?.subtype ?? 'no result'} ${result?.result ?? ''}`);
          return answer ? JSON.stringify(answer) : String(result.result ?? '');
        },
      });
    },
  };
}

// ---- codex: the photos as files, a stream of events out ----
const TOOLS_OFF = ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'computer_use', 'image_generation', 'multi_agent'].flatMap((f) => ['--disable', f]); // the sandbox alone still lets it run commands
const PRIVATE_HOME = 'codex-home', EXPIRY_MARGIN_MS = 10 * 60_000;
const codexHome = (env) => env.CODEX_HOME || path.join(homeOf(env), '.codex');
/** One part of a token as the JSON object it has to be. Node skips what is not base64url, so only text that comes out the same again counts. */
function tokenPart(part) {
  const bytes = Buffer.from(part, 'base64url'), o = JSON.parse(bytes.toString('utf8'));
  if (bytes.toString('base64url') !== part || typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('not a token');
  return o;
}
/** Does the sign-in say, in its own token, that it lasts until then? Anything missing or unreadable is a no. */
function lastsUntil({ tokens }, time) {
  try {
    const parts = tokens.access_token.split('.'); if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p) && p.length % 4 !== 1)) return false;
    const [, { exp }] = parts.slice(0, 2).map(tokenPart);
    return typeof exp === 'number' && Number.isFinite(exp * 1000) && exp * 1000 > time;
  } catch { return false; }
}
/**
 * Gives codex a home of its own for this job, with nothing in it but a checked copy of the sign-in. In the real one it would also find the user's
 * AGENTS.md, which no option turns off. And what was checked is what is used, whatever happens to the original meanwhile.
 */
function snapshotSignIn(env, jobDir, timeoutMs) {
  // Windows has neither owners nor modes like these: there the user's own profile folder is what keeps others out.
  const own = (st) => { if (process.getuid && (Number(st.uid) !== process.getuid() || (Number(st.mode) & 0o077) !== 0)) throw new CliError('auth_file', 'not ours alone', 'auth.json: others can read it, or it belongs to somebody else'); };
  const bytes = readRegular(path.join(codexHome(env), 'auth.json'), 'auth.json', own); if (!bytes) throw new CliError('auth_none');
  let auth; try { auth = JSON.parse(bytes); } catch { throw new CliError('auth_file', 'not JSON'); }
  if (auth?.auth_mode === 'apikey' || isSet(auth?.OPENAI_API_KEY)) throw new CliError('auth_api');
  if (auth?.auth_mode !== 'chatgpt') throw new CliError('auth_unknown', 'auth.json does not say chatgpt');
  // A renewal in the copy would be thrown away with it, and could leave the original with a used-up token. So codex has to do that one at home.
  if (!lastsUntil(auth, Date.now() + timeoutMs + EXPIRY_MARGIN_MS)) throw new CliError('auth_old');
  const home = path.join(jobDir, PRIVATE_HOME); mkdirSync(home, { mode: 0o700 }); writeFileSync(path.join(home, 'auth.json'), bytes, { mode: 0o600, flag: 'wx' });
}
/** What codex itself last wrote down about its models, or undefined when that is missing or not in the expected shape. */
function cachedModels(env) {
  try {
    const { models } = JSON.parse(readRegular(path.join(codexHome(env), 'models_cache.json'), 'models_cache.json')), found = models
      .filter((m) => m.visibility === 'list' && !badModelName(m.slug, true) && (m.input_modalities ?? ['image']).includes('image')) // it has to see the photos
      .map((m) => { const levels = EFFORTS.filter((e) => e !== 'default' && m.supported_reasoning_levels.some((l) => l.effort === e)); return { id: m.slug, label: m.slug, efforts: levels.length ? ['default', ...levels] : [], usual: levels.includes(m.default_reasoning_level) ? m.default_reasoning_level : undefined }; });
    return found.length && new Set(found.map((m) => m.id)).size === found.length ? found.slice(0, MAX_MODELS) : undefined;
  } catch { return undefined; }
}
function createCodex({ run, env }) {
  const vars = (jobDir) => ({ CODEX_HOME: path.join(jobDir, PRIVATE_HOME) });
  function confirm({ code, out, stderr }) {
    const said = `${out}\n${stderr}`; // it answers on stderr
    if (/not logged in/i.test(said)) throw new CliError('auth');
    if (/api key/i.test(said)) throw new CliError('auth_api');
    if (code !== 0 || !/Logged in using ChatGPT/i.test(said)) throw new CliError('auth_unknown', `exit ${code}`);
  }
  return {
    async who({ signal }) {
      confirm(await check(({ args, ...o }) => run({ ...o, prepare: (jobDir) => { snapshotSignIn(env, jobDir, CLI_TIMEOUT_MS); return args; } }), ['login', 'status'], 'auth_unknown', { signal, vars }));
      return { plan: 'ChatGPT', models: cachedModels(env) };
    },
    ask({ model, effort, system, question, photos, off, signal, timeoutMs }) {
      const named = photos.map((p, i) => ({ ...p, file: `photo-${i + 1}.${EXT[p.mime]}` }));
      return run({
        signal, timeoutMs, vars,
        async prepare(jobDir, step) {
          snapshotSignIn(env, jobDir, timeoutMs); confirm(await check(step, ['login', 'status'], 'auth_unknown'));
          const schema = path.join(jobDir, 'schema.json'); writeFileSync(schema, JSON.stringify(SCHEMA), { mode: 0o600 });
          for (const p of named) writeFileSync(path.join(jobDir, p.file), Buffer.from(p.data, 'base64'), { mode: 0o600 });
          return ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', ...TOOLS_OFF, ...off.flatMap((f) => ['--disable', f]), '--sandbox', 'read-only', '-c', 'web_search="disabled"', '-c', 'mcp_servers={}',
            '-c', 'project_doc_max_bytes=0', // no AGENTS.md from the folders above this one either
            ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
            '-C', jobDir, '-m', model, '--json', '--output-schema', schema, ...named.flatMap((p) => ['-i', path.join(jobDir, p.file)]), '-'];
        },
        async session(io) {
          let answer = '', said = '', completed = false, failed = false;
          io.onLine((line) => {
            const { type, item, error, message } = event(line);
            if (type === 'turn.completed') completed = true; else if (type === 'turn.failed') failed = true;
            // An "error" event alone can be a retry that works out. Whether the turn did is up to the two above.
            if (type === 'error' || type === 'turn.failed') said = String(error?.message ?? message ?? said);
            // An "error" item is only a notice, such as a slower connection being used. Everything else that is not text is a tool.
            else if (item?.type === 'error') said = String(item.message ?? said);
            else if (item && !['agent_message', 'reasoning'].includes(item.type)) throw new CliError('policy', `${type}: ${item.type}`);
            else if (type === 'item.completed' && item?.type === 'agent_message') answer = String(item.text ?? '');
          });
          io.end([system, '', question, ...named.map((p) => `${photoLine(p)} | File: ${p.file}`)].join('\n'));
          const end = await io.closed; if (end.code !== 0 || failed || !completed) throw ended(end, said); // a message from a turn that did not finish is not the answer
          return answer;
        },
      });
    },
  };
}

const CLIS = { agy: createAgy, claude: createClaude, codex: createCodex };
/**
 * ask({ model, effort, system, question, photos, signal, timeoutMs }) resolves to the answer as text. effort is left out when it is "default" or null.
 * who({ signal }) sends no question: it resolves to { plan, models } when the program could be asked, and models is there only if the program lists its own.
 * Both check the program and its sign-in every time, and fail with a CliError.
 */
export function createCli({ ai, dataDir, env = process.env }) {
  const run = (o) => runCli({ dataDir, bin: ai.bin, env, ...o }), cli = CLIS[ai.provider]({ ai, run, env });
  return {
    async ask(q) {
      if (q.signal?.aborted) throw new CliError('stopped');
      const { off } = await lookOnce(ai, run);
      return cli.ask({ ...q, off, timeoutMs: q.timeoutMs ?? CLI_TIMEOUT_MS, effort: q.effort === 'default' ? null : q.effort });
    },
    async who(o = {}) { await lookOnce(ai, run); return cli.who(o); },
  };
}
