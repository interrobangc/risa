// Tests only: the backlog CLI (backlog.mjs) run in this process rather than as a node child
// (RISA-3631). A child costs about a second (node's start, the CLI's module loads, a hub worker
// of its own); here the CLI module is evaluated afresh per run, with the run's own argv,
// environment, cwd, exit and output, and its imports load once per process.
//
// - runInProc(cli, args, { cwd, env }): { status, out, err } as the child would end: the exit
//   code (process.exit or process.exitCode), stdout and stderr trimmed; an uncaught error is
//   status 1 with its stack on stderr. stdin is empty: a command reading it runs as a child.
//
// Load it with Node's own require (createRequire), never a test file's import: Vitest runs a
// test file's code with no dynamic-import callback and its own module copies, and the CLI must
// load as in the child, one copy of each module (format.mjs is also loaded with require).
// The hub calls a run makes go wherever this process's go (test-hub-inproc.mjs inProcHub).
import { Console } from "node:console";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";

/** process.exit in a run: ends the run with CODE. */
class Exit extends Error {
  constructor(/** @type {number} */ code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

let runs = 0;

/** @param {Record<string, string | undefined>} to */
function setEnv(to) {
  for (const k of Object.keys(process.env)) if (!(k in to)) delete process.env[k];
  for (const [k, v] of Object.entries(to)) if (v !== undefined) process.env[k] = v;
}

/** A stream handing each chunk to PUT. @param {(s: string) => void} put */
const sink = (put) =>
  new Writable({
    write(chunk, _enc, done) {
      put(String(chunk));
      done();
    },
  });

/**
 * @param {string} cli the CLI module's path
 * @param {string[]} args
 * @param {{ cwd: string, env: Record<string, string | undefined> }} opts
 * @returns {Promise<{ status: number, out: string, err: string }>}
 */
export async function runInProc(cli, args, { cwd, env }) {
  const saved = {
    argv: process.argv,
    env: { ...process.env },
    cwd: process.cwd(),
    exit: process.exit,
    exitCode: process.exitCode,
    console: globalThis.console,
    out: process.stdout.write,
    err: process.stderr.write,
  };
  let out = "";
  let err = "";
  /** @type {number} */ let status;
  try {
    process.argv = [process.execPath, cli, ...args];
    setEnv(env);
    process.chdir(cwd);
    process.exitCode = undefined;
    process.exit = /** @type {any} */ (
      (/** @type {number | undefined} */ code) => {
        throw new Exit(code ?? 0);
      }
    );
    globalThis.console = new Console(
      sink((s) => (out += s)),
      sink((s) => (err += s)),
    );
    process.stdout.write = /** @type {any} */ ((/** @type {any} */ s) => ((out += String(s)), true));
    process.stderr.write = /** @type {any} */ ((/** @type {any} */ s) => ((err += String(s)), true));
    await import(`${pathToFileURL(cli).href}?run=${++runs}`);
    status = Number(process.exitCode ?? 0);
  } catch (e) {
    if (e instanceof Exit) status = e.code;
    else {
      status = 1;
      err += String(/** @type {any} */ (e)?.stack ?? e);
    }
  } finally {
    process.argv = saved.argv;
    setEnv(saved.env);
    process.chdir(saved.cwd);
    process.exit = saved.exit;
    process.exitCode = saved.exitCode;
    globalThis.console = saved.console;
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
  }
  return { status, out: out.trim(), err: err.trim() };
}
