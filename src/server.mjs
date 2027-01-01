import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVision, redact } from './ai.mjs';
import { createApp } from './app.mjs';
import { createAuth } from './auth.mjs';
import { cleanDeadJobDirs } from './cli-exec.mjs';
import { ConfigError, loadDotEnv, readConfig } from './config.mjs';
import { openDb } from './db.mjs';
import { createFiles } from './files.mjs';
import { createQueue } from './queue.mjs';
import { createRoutes } from './routes.mjs';
import { createEvaluate } from './worker.mjs';

if (process.platform !== 'win32') process.umask(0o077); // on Windows, who may read a file is up to the folder it is in
const stop = (message) => { console.error(message); process.exit(1); };

loadDotEnv(fileURLToPath(new URL('../.env', import.meta.url)));
let config, files, db;
try { config = readConfig(); } catch (e) { if (!(e instanceof ConfigError)) throw e; stop(`Slab Check did not start.\n${e.message}`); }
const { host, port, ai, monthlyBudgetUsd } = config;
try { files = createFiles(config.dataDir); db = openDb(path.join(files.root, 'slab.db')); } catch (e) { stop(`Slab Check did not start.\nIt cannot write to its data folder ${config.dataDir} (${e.message}).`); }

const log = (line) => console.error(redact(line, ai.secrets, 2000));
const routes = createRoutes({ ai, db, dataDir: files.root, log });
const vision = createVision({ routes, db, secrets: ai.secrets, monthlyBudgetUsd });
const queue = createQueue({ db, evaluate: createEvaluate({ db, files, routes, vision }), log });
const app = createApp({ db, files, queue, routes, vision, auth: createAuth({ password: config.password }), hosts: config.hosts, trustProxy: config.trustProxy, log });

// The port first: a second copy started by mistake stops here, before it touches the first one's jobs.
app.on('error', (e) => stop(`Slab Check cannot listen on ${host}:${port}: ${e.code}`));
app.listen(port, host, () => {
  cleanDeadJobDirs(files.root).catch((e) => log(`old job folders: ${e.message}`)); // it touches nothing of this server's, so new runs need not wait
  queue.open();
  console.log(`Slab Check is running. Open ${[...config.hosts].map((h) => `http://${h}/`).join(' or ')}`);
  const now = routes.status(); // it also starts the first look at the programs that are on
  console.log(now.state === 'ready' ? `AI inspection: ${now.label}, ${now.model}.` : now.error);
});

let closing = false;
async function close() {
  if (closing) return; closing = true;
  app.close(); app.closeAllConnections();
  await queue.close(); // stops waiting for the provider and writes down what was cut off
  db.close(); process.exit(0);
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, close);
