// Tests only: a hub to inject into a backlog command run as a child. Loaded with
// `NODE_OPTIONS=--import=<this file's URL>` (hubHookEnv), it wraps child_process's
// execFileSync, through which loops/store/hub.ts hubCall runs each hub operation, and
// worker_threads' Worker, through which loops/store/hub-worker.ts runs a backlog command's own,
// and reads its orders from the environment:
//
//   T_HUB_LOG       a file: one line `<pid> <op>` per hub call
//   T_HUB_DELAY_MS  each call first waits this long
//   T_HUB_DOWN      set: each call ends as a timed-out child (HubDown), the hub untouched
//   T_HUB_OLD       set: each call answers HubOld
//   T_HUB_STALE     set: each backlog.write answers a stale rev ({ ok: false }), nothing stored
//   T_HUB_LOSE      a file: the first backlog.write (the file absent) is stored, then its
//                   answer is lost as a timeout (HubDown); the file marks it done
//   T_HUB_KILL      `<op>`: the command's process is killed (SIGKILL) as it asks for that
//                   operation, or with `<op>:done` once the hub has done it, unanswered
//   T_HUB_ON_WRITE  a shell command run before each backlog.write
//   T_HUB_INPROC    set, with no order above but T_HUB_LOG: each call on a test hub (a PGlite
//                   one or freshHub's Postgres database) runs in this process
//                   (test-hub-inproc.mjs inProcUrl), not a child (hubInProcEnv);
//                   the command's own calls are in this process already
//
// With none set it changes nothing.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { inProcExec, inProcUrl } from "./test-hub-inproc.mjs";

/** The environment that loads this hook into a node child. */
export const hubHookEnv = () => ({
  NODE_OPTIONS: `--import=${import.meta.url}`,
});
/** The environment that runs a node child's hub calls on a test hub in its own process. */
export const hubInProcEnv = () => ({ ...hubHookEnv(), T_HUB_INPROC: "1" });

const require = createRequire(import.meta.url);
const cp = require("node:child_process");
const orig = cp.execFileSync;
const wt = require("node:worker_threads");
const { MessageChannel } = wt;
const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const E = process.env;
const timedOut = () => Object.assign(new Error("timed out"), { signal: "SIGKILL", stdout: "", stderr: "" });
const ORDERS = ["T_HUB_DELAY_MS", "T_HUB_DOWN", "T_HUB_OLD", "T_HUB_STALE", "T_HUB_LOSE", "T_HUB_ON_WRITE"];
/** The point T_HUB_KILL names. */
const killAt = (/** @type {string} */ at) => {
  if (E.T_HUB_KILL === at) process.kill(process.pid, "SIGKILL");
};
const inProc = (/** @type {any} */ opts) =>
  E.T_HUB_INPROC && !ORDERS.some((k) => E[k]) && inProcUrl((opts?.env ?? E).RISA_HUB_URL);

/** @param {string} file @param {any} args @param {any} opts */
function execFileSync(file, args, opts) {
  if (!Array.isArray(args) || !String(args[0] ?? "").endsWith("hub-ops.ts"))
    return orig.call(cp, file, args, opts);
  const { op } = JSON.parse(String(opts?.input ?? "{}"));
  if (E.T_HUB_LOG) appendFileSync(E.T_HUB_LOG, `${process.pid} ${op}\n`);
  if (E.T_HUB_DELAY_MS) sleep(Number(E.T_HUB_DELAY_MS));
  if (E.T_HUB_DOWN) throw timedOut();
  if (E.T_HUB_OLD)
    return `${JSON.stringify({ ok: false, error: { name: "HubOld", schema: 1, lowest: 99 } })}\n`;
  if (op === "backlog.write") {
    if (E.T_HUB_STALE) return `${JSON.stringify({ ok: true, result: { ok: false } })}\n`;
    if (E.T_HUB_ON_WRITE) orig.call(cp, "bash", ["-c", E.T_HUB_ON_WRITE], { stdio: "ignore" });
    if (E.T_HUB_LOSE && !existsSync(E.T_HUB_LOSE)) {
      orig.call(cp, file, args, opts);
      writeFileSync(E.T_HUB_LOSE, "");
      throw timedOut();
    }
  }
  return inProc(opts) ? inProcExec(opts) : orig.call(cp, file, args, opts);
}

/** hub-worker.ts's thread, each hub call asked of it under the same orders. */
class Worker extends wt.Worker {
  /** @param {any} msg @param {any} [transfer] */
  postMessage(msg, transfer) {
    const op = msg?.ask?.op;
    if (!op) return super.postMessage(msg, transfer);
    const answer = (/** @type {any} */ a) => {
      msg.port.postMessage(a);
      Atomics.store(msg.flag, 0, 1);
    };
    const down = { ok: false, error: { name: "HubDown", message: `the hub call ${op} took over 10 s` } };
    if (E.T_HUB_LOG) appendFileSync(E.T_HUB_LOG, `${process.pid} ${op}\n`);
    killAt(op);
    if (E.T_HUB_DELAY_MS) sleep(Number(E.T_HUB_DELAY_MS));
    if (E.T_HUB_DOWN) return answer(down);
    if (E.T_HUB_OLD) return answer({ ok: false, error: { name: "HubOld", schema: 1, lowest: 99 } });
    if (op === "backlog.write") {
      if (E.T_HUB_STALE) return answer({ ok: true, result: { ok: false } });
      if (E.T_HUB_ON_WRITE) orig.call(cp, "bash", ["-c", E.T_HUB_ON_WRITE], { stdio: "ignore" });
      if (E.T_HUB_LOSE && !existsSync(E.T_HUB_LOSE)) {
        const { port2 } = new MessageChannel();
        const flag = new Int32Array(new SharedArrayBuffer(4));
        super.postMessage({ ask: msg.ask, port: port2, flag }, [port2]);
        Atomics.wait(flag, 0, 0);
        writeFileSync(E.T_HUB_LOSE, "");
        return answer(down);
      }
    }
    if (E.T_HUB_KILL === `${op}:done`) {
      const { port2 } = new MessageChannel();
      const flag = new Int32Array(new SharedArrayBuffer(4));
      super.postMessage({ ask: msg.ask, port: port2, flag }, [port2]);
      Atomics.wait(flag, 0, 0);
      killAt(`${op}:done`);
    }
    super.postMessage(msg, transfer);
  }
}

if (wt.isMainThread && Object.keys(E).some((k) => k.startsWith("T_HUB_"))) {
  cp.execFileSync = execFileSync;
  wt.Worker = Worker;
  syncBuiltinESMExports();
}
