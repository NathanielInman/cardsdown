// Runs the end-to-end suites, each against its own throwaway wrangler dev
// (a free port, empty storage) started with the vars that suite needs, so a
// run here, in the pre-push hook and in CI is the same run. Usage:
//   npm run e2e              every suite
//   npm run e2e -- timeouts  just the named ones
//   npm run dev:timeouts     a short-timeout server on :8787 to try in a browser
// smoke.mjs and timeouts.mjs still run on their own against any server:
//   node test/smoke.mjs https://cardsdown.com
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TIMEOUT_VARS } from './helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = path.join(root, 'node_modules/.bin/wrangler');

const SUITES = {
  smoke: { script: 'test/smoke.mjs', vars: {} },
  timeouts: { script: 'test/timeouts.mjs', vars: TIMEOUT_VARS },
};
const SUITE_MS = 3 * 60_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

/** wrangler dev with these vars; resolves once it serves the home page. */
async function serve(vars, port) {
  port ??= await freePort();
  const state = mkdtempSync(path.join(tmpdir(), 'cardsdown-e2e-'));
  const args = ['dev', '--port', String(port), '--inspector-port', String(await freePort()), '--persist-to', state];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const proc = spawn(wrangler, args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  let exited = false;
  proc.on('exit', () => (exited = true));
  const server = {
    base: `http://localhost:${port}`,
    log: () => log,
    stop() {
      try { process.kill(-proc.pid); } catch { /* gone */ }
      rmSync(state, { recursive: true, force: true });
    },
  };
  for (let i = 0; ; i++) {
    try { if ((await fetch(server.base)).ok) return server; } catch { /* not up yet */ }
    if (exited || i > 120) {
      server.stop();
      throw new Error(`wrangler dev did not start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function run(script, base) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [script, base], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => { out += `\nkilled after ${SUITE_MS / 1000} s`; proc.kill(); }, SUITE_MS);
    proc.on('exit', (code) => { clearTimeout(t); resolve({ ok: code === 0, out }); });
  });
}

async function suite(name) {
  const { script, vars } = SUITES[name];
  const started = Date.now();
  let server;
  try {
    server = await serve(vars);
    const { ok, out } = await run(script, server.base);
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    if (ok) return { ok, report: `ok    ${name} (${secs} s)` };
    return { ok, report: `FAIL  ${name} (${secs} s)\n${out}\n--- wrangler dev log ---\n${server.log()}` };
  } catch (e) {
    return { ok: false, report: `FAIL  ${name}\n${e.message}` };
  } finally {
    server?.stop();
  }
}

const argv = process.argv.slice(2);
if (argv[0] === '--serve') {
  const name = argv[1] || 'smoke';
  if (!SUITES[name]) throw new Error(`unknown suite ${name}; have ${Object.keys(SUITES).join(', ')}`);
  const server = await serve(SUITES[name].vars, Number(process.env.PORT) || 8787);
  console.log(`${server.base} with ${JSON.stringify(SUITES[name].vars)}; Ctrl-C to stop`);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.stop(); process.exit(0); });
  await new Promise(() => {});
}

const names = argv.length ? argv : Object.keys(SUITES);
for (const n of names) if (!SUITES[n]) throw new Error(`unknown suite ${n}; have ${Object.keys(SUITES).join(', ')}`);
const results = await Promise.all(names.map(suite));
for (const r of results) console.log(r.report);
process.exit(results.every((r) => r.ok) ? 0 : 1);
