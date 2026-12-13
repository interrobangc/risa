// Tests only: hub operations on a test hub run in this process rather than a node child per
// call (RISA-1925, RISA-3620). A child costs about 800 ms on a PGlite hub (node, hub-ops.mjs,
// PGlite's WASM) and about 0.24 s on the test Postgres; here one worker thread per process
// loads them once and runs each call as the child would (runOp: connect, run, close), and the
// caller blocks on it, so hubCall's callers stay synchronous and the hub is open only during a
// call, as with the child. The product's hubCall always runs the child.
//
// - inProcExec(opts): what execFileSync of hub-ops.mjs with OPTS returns (the child's line),
//   or throws as it does (stdout set, for a failed operation; a timed-out child's error past
//   OPTS.timeout). test-hub-hook.mjs runs it in a backlog child under T_HUB_INPROC.
// - inProcHub(): this process's own hubCall calls run so (a test file's beforeAll) until
//   the function it returns is called (its afterAll).
// - inProcUrl(url): whether a hub URL runs in process: a PGlite one, or a Postgres one naming a
//   hub test database (freshHub's risa_hub_test_p<pid>_…); any other (a dead hub, none) keeps
//   the child, so a HubDown is still the child's.
import { createRequire, syncBuiltinESMExports } from "node:module";
import {
  MessageChannel,
  Worker,
  isMainThread,
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";

const require = createRequire(import.meta.url);
const cp = require("node:child_process");

// A hub test database's name, as loops/test-support/test-db.mjs hubDbName makes it.
const HUB_TEST_DB = /^risa_hub_test_p\d+_[0-9a-f]+$/;

/** @param {string | undefined} url */
export function inProcUrl(url) {
  const u = String(url ?? "");
  if (u.startsWith("pglite:")) return true;
  if (!/^postgres(ql)?:/.test(u)) return false;
  try {
    return HUB_TEST_DB.test(decodeURIComponent(new URL(u).pathname.slice(1)));
  } catch {
    // fallback: a URL that doesn't parse names no test hub; the child reports it.
    return false;
  }
}

/** @type {any} the worker, or null before the first call */
let worker = null;
const hubWorker = () => {
  if (!worker) {
    worker = new Worker(new URL(import.meta.url), { workerData: { hubWorker: true }, execArgv: [] });
    worker.unref();
  }
  return worker;
};

/** The line the hub-ops child prints for CALL on URL, or null past TIMEOUTMS. */
function runInWorker(/** @type {string} */ url, /** @type {any} */ call, /** @type {number} */ timeoutMs) {
  const { port1, port2 } = new MessageChannel();
  const flag = new Int32Array(new SharedArrayBuffer(4));
  hubWorker().postMessage({ url, call, port: port2, flag }, [port2]);
  const waited = Atomics.wait(flag, 0, 0, timeoutMs || undefined);
  const got = receiveMessageOnPort(port1);
  port1.close();
  if (waited === "timed-out" || !got) {
    worker?.terminate();
    worker = null;
    return null;
  }
  return /** @type {string} */ (got.message);
}

/** @param {any} opts execFileSync's options for the hub-ops child */
export function inProcExec(opts) {
  const env = opts?.env ?? process.env;
  const line = runInWorker(env.RISA_HUB_URL, JSON.parse(String(opts?.input ?? "{}")), opts?.timeout);
  if (line === null)
    throw Object.assign(new Error("timed out"), { signal: "SIGKILL", stdout: "", stderr: "" });
  if (!JSON.parse(line).ok)
    throw Object.assign(new Error("the hub operation failed"), {
      status: 1,
      stdout: `${line}\n`,
      stderr: "",
    });
  return `${line}\n`;
}

const real = cp.execFileSync;
/** @param {string} file @param {any} args @param {any} opts */
function execFileSync(file, args, opts) {
  if (
    Array.isArray(args) &&
    String(args[0] ?? "").endsWith("hub-ops.mjs") &&
    inProcUrl((opts?.env ?? process.env).RISA_HUB_URL)
  )
    return inProcExec(opts);
  return real.call(cp, file, args, opts);
}

/** Runs this process's hub calls on a test hub (inProcUrl) in process until the returned function is called. */
export function inProcHub() {
  cp.execFileSync = execFileSync;
  syncBuiltinESMExports();
  return () => {
    cp.execFileSync = real;
    syncBuiltinESMExports();
    worker?.terminate();
    worker = null;
  };
}

if (!isMainThread && workerData?.hubWorker) {
  const { runOp } = await import("../loops/store/hub-ops.mjs");
  parentPort?.on("message", async ({ url, call, port, flag }) => {
    let line;
    try {
      line = JSON.stringify(await runOp(url, call));
    } catch (e) {
      line = JSON.stringify({ ok: false, error: { name: "Error", message: String(e) } });
    }
    port.postMessage(line);
    port.close();
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
}
