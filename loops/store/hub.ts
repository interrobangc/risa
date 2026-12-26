// The bridge to the hub (fleet-state, RISA-1325): callers stay synchronous, so each call
// is one child process (loops/store/hub-ops.ts) that connects, runs the named operation and
// prints its JSON result; an async caller runs it in its own process instead (hubCallHere), and
// a synchronous command in a thread of its own (hub-worker.ts).
//
// hubCall(op, args, { env, timeoutMs, maxBuffer }) returns the operation's result, or throws:
// HubDown when the hub can't be reached (no URL, no client package, no answer, or the child
// out of time), HubOld when its schema is below the lowest this release needs, and any other
// failure as an Error carrying the operation's error name; a result printed past MAXBUFFER
// is an Error saying so, never a HubDown. The child reads the hub's URL
// from RISA_HUB_URL in ENV (default: this process's environment).
// Under node_modules the child preloads loops/commands/ts-hook.mjs, as hub-ops.ts reaches .ts (RISA-2854).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CONNECT_SECONDS, HubDown, HubOld, connectSeconds } from "./hub-db.ts";
import type { KeptDb } from "./hub-ops.ts";

const HUB_OPS = fileURLToPath(new URL("./hub-ops.ts", import.meta.url));
const TS_HOOK = fileURLToPath(new URL("../commands/ts-hook.mjs", import.meta.url));
/** How long one call may take, connect included. */
export const HUB_TIMEOUT_MS = 30_000;
/**
 * MS, a call's limit, with what ENV's connect wait (RISA_HUB_CONNECT_SECS) is past the usual one
 * added: a call that may wait longer for its connect isn't cut off for having done so (RISA-5401).
 */
export const callLimit = (ms: number, env: NodeJS.ProcessEnv): number =>
  ms + Math.max(0, connectSeconds(env) - CONNECT_SECONDS) * 1000;
/** The most one call may print: a project's whole cost ledger (cost.rows) runs to megabytes. */
export const HUB_MAX_BUFFER = 512 * 1024 * 1024;

/** The child's printed error (or hub-worker.ts's thread's) as the error to throw. */
export function rethrown(error: any) {
  const { name = "Error", message = "the hub call failed", schema, lowest } = error ?? {};
  if (name === "HubDown") return new HubDown(message);
  if (name === "HubOld") return new HubOld(schema, lowest);
  return Object.assign(new Error(message), { name });
}

/** The child's one line of JSON, or null. */
function parsed(stdout: unknown) {
  const line = String(stdout ?? "")
    .trim()
    .split("\n")
    .pop();
  try {
    const v = line ? JSON.parse(line) : null;
    return v && typeof v === "object" && "ok" in v ? v : null;
  } catch {
    return null;
  }
}

/**
 * The ts-hook preload's node arguments when FILE (this module) sits under a node_modules
 * folder and ENV's NODE_OPTIONS doesn't name the hook; else none.
 */
export function hookArgs({
  env,
  file = fileURLToPath(import.meta.url),
}: {
  env: NodeJS.ProcessEnv;
  file?: string;
}) {
  const hooked = env.NODE_OPTIONS?.includes(TS_HOOK);
  return file.split(/[\\/]/).includes("node_modules") && !hooked ? ["--import", TS_HOOK] : [];
}

/** The child's node arguments: hub-ops.ts, after hookArgs' preload. */
export const hubOpsArgs = (opts: { env: NodeJS.ProcessEnv; file?: string }) => [...hookArgs(opts), HUB_OPS];

/** The most hubCallHere waits, past its deadline, for the call's cancel and close. */
export const HUB_STOP_MS = 1_000;

/**
 * Run hub operation OP with ARGS in this process (RISA-4461): hub-ops.ts's runOp, loaded on
 * the first call, with the URL from ENV; a promise of hubCall's answer, its errors the same
 * (HubDown past TIMEOUTMS too). For an async caller, whose line then starts no second Node.
 * Past TIMEOUTMS the operation is stopped as hubCall's child is killed (RISA-4486): its query
 * cancelled and its connection closed, waited for up to HUB_STOP_MS before the HubDown.
 * KEEP holds the connection for the next call (hub-ops.ts KeptDb).
 */
export async function hubCallHere(
  op: string,
  args: any = null,
  {
    env = process.env,
    timeoutMs = callLimit(HUB_TIMEOUT_MS, env),
    keep,
  }: { env?: NodeJS.ProcessEnv; timeoutMs?: number; keep?: KeptDb } = {},
): Promise<any> {
  const { runOp } = await import("./hub-ops.ts");
  const stop = new AbortController();
  const run = runOp(env.RISA_HUB_URL, { op, args }, { signal: stop.signal, env, keep });
  const after = (ms: number) => {
    let timer: NodeJS.Timeout | undefined;
    const done = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), ms);
      timer.unref();
    });
    return { done, clear: () => clearTimeout(timer) };
  };
  const deadline = after(timeoutMs);
  const v: any = await Promise.race([run, deadline.done]);
  deadline.clear();
  if (v === "late") {
    stop.abort();
    const grace = after(HUB_STOP_MS);
    await Promise.race([run, grace.done]);
    grace.clear();
    throw new HubDown(`the hub call ${op} took over ${Math.round(timeoutMs / 1000)} s`);
  }
  if (!v.ok) throw rethrown(v.error);
  return v.result;
}

/** Run hub operation OP with ARGS in a child process; its result, or a thrown error. */
export function hubCall(
  op: string,
  args: any = null,
  {
    env = process.env,
    timeoutMs = callLimit(HUB_TIMEOUT_MS, env),
    maxBuffer = HUB_MAX_BUFFER,
  }: { env?: NodeJS.ProcessEnv; timeoutMs?: number; maxBuffer?: number } = {},
): any {
  let out;
  try {
    out = execFileSync(process.execPath, hubOpsArgs({ env }), {
      input: JSON.stringify({ op, args }),
      env,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer,
      killSignal: "SIGKILL",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    const err = e as any;
    const v = parsed(err.stdout);
    if (v && !v.ok) throw rethrown(v.error);
    // Past maxBuffer the child is killed too (err.signal set): that is no timeout.
    if (err.code === "ENOBUFS")
      throw new Error(`the hub call ${op} printed over ${maxBuffer} bytes, more than one call may`, {
        cause: e,
      });
    if (err.code === "ETIMEDOUT" || err.signal)
      throw new HubDown(`the hub call ${op} took over ${Math.round(timeoutMs / 1000)} s`, { cause: e });
    throw new Error(`the hub call ${op} failed: ${String(err.stderr || err.message).trim()}`, { cause: e });
  }
  const v = parsed(out);
  if (!v) throw new Error(`the hub call ${op} printed no result`);
  if (!v.ok) throw rethrown(v.error);
  return v.result;
}
