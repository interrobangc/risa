// The hub in a synchronous command's own process (RISA-4475): hubCall starts a Node per call;
// here one worker thread runs each call through hubCallHere (its deadline and cancel), the
// connection kept from one call to the next, and the caller blocks on its answer.
//
// heldHub().call(op, args, { env, timeoutMs }) answers and throws as hubCall does. drop()
// closes the kept connection; the thread stays for the process's next call and never keeps
// the process alive. A one-shot command holds a hub so, or the dispatcher's tick (tick-hub.ts), which
// drops it as it ends: no connection stays between two ticks.
import {
  MessageChannel,
  Worker,
  isMainThread,
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { HUB_TIMEOUT_MS, HubDown, callLimit } from "./hub-db.ts";
import { HUB_STOP_MS, hookArgs, hubCallHere, rethrown } from "./hub.ts";
import type { KeptDb } from "./hub-ops.ts";

/** What the caller's thread asks: a hub call, or (no OP) the kept connection closed. */
type Ask = { op: string | null; args?: any; env?: NodeJS.ProcessEnv; timeoutMs?: number };
type Answer = { ok: boolean; result?: any; error?: any };

/** Past a call's own deadline and stop, the wait for the thread's start and its module loads. */
const START_MS = 5_000;

let worker: Worker | null = null;

/** The process's thread, started at the first call. */
function thread(): Worker {
  if (worker) return worker;
  const started = new Worker(new URL(import.meta.url), {
    workerData: { heldHub: true },
    execArgv: hookArgs({ env: process.env }),
  });
  // Not in the node types this repo checks with.
  (started as unknown as { unref(): void }).unref();
  return (worker = started);
}

/** ASK's answer from the thread, or null when none came within WAITMS (the thread is ended). */
function askWorker(ask: Ask, waitMs: number): Answer | null {
  const to = thread();
  const { port1, port2 } = new MessageChannel();
  const flag = new Int32Array(new SharedArrayBuffer(4));
  to.postMessage({ ask, port: port2, flag }, [port2]);
  Atomics.wait(flag, 0, 0, waitMs);
  const got = receiveMessageOnPort(port1);
  port1.close();
  if (got) return got.message;
  void to.terminate();
  worker = null;
  return null;
}

/** A hub held for one command (the module's rule above). */
export function heldHub() {
  let used = false;
  return {
    call(
      op: string,
      args: any = null,
      {
        env = process.env,
        timeoutMs = callLimit(HUB_TIMEOUT_MS, env),
      }: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
    ): any {
      used = true;
      // A copy: process.env itself can't be sent to the thread.
      const a = askWorker({ op, args, env: { ...env }, timeoutMs }, timeoutMs + HUB_STOP_MS + START_MS);
      if (!a) throw new HubDown(`the hub call ${op} took over ${Math.round(timeoutMs / 1000)} s`);
      if (!a.ok) throw rethrown(a.error);
      return a.result;
    },
    drop(): void {
      if (used && worker) askWorker({ op: null }, HUB_STOP_MS);
      used = false;
    },
  };
}

if (!isMainThread && workerData?.heldHub) {
  const keep: KeptDb = {};
  const answer = async ({ op, args, env, timeoutMs }: Ask): Promise<Answer> => {
    try {
      if (op !== null) return { ok: true, result: await hubCallHere(op, args, { env, timeoutMs, keep }) };
      const { db } = keep;
      keep.db = undefined;
      await db?.end();
      return { ok: true, result: null };
    } catch (e) {
      const { name, message, schema, lowest } = e as any;
      return { ok: false, error: { name, message, schema, lowest } };
    }
  };
  parentPort?.on(
    "message",
    async ({ ask, port, flag }: { ask: Ask; port: MessagePort; flag: Int32Array }) => {
      port.postMessage(await answer(ask));
      port.close();
      Atomics.store(flag, 0, 1);
      Atomics.notify(flag, 0);
    },
  );
}
