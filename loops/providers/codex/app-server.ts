// A driver's `codex app-server` child: its start with the session's hooks and effort, its lines to the log, each
// request under a deadline (one past it fails loudly, never waits forever), and its end. One that won't close in
// 2 s is SIGKILLed with its process tree, walked by ppid (shared/processes.ts terminateTree), so tool processes in
// groups of their own go too.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { CODEX } from "../../config/host.ts";
import { terminateTree } from "../../shared/processes.ts";
import { effortArgs, type DriverSpec } from "./files.ts";
import { HOOK_TRUST_BYPASS } from "./hooks.ts";
import { connect, type CodexRpc } from "./rpc.ts";

/** A request that got no reply by its deadline. */
export class Deadline extends Error {}

export interface AppServer {
  /** The handshake: its client, or a rejection past the deadline. */
  connect(): Promise<CodexRpc>;
  request<T = any>(method: string, params: unknown): Promise<T>;
  /** How it exited, once it has. */
  exitedHow(): string;
  close(): Promise<void>;
}

/** SPEC's app-server, started with ENV, its lines and stderr to LOGFD. */
export function startAppServer({
  spec,
  env,
  logFd,
  log,
}: {
  spec: DriverSpec;
  env: NodeJS.ProcessEnv;
  logFd: number;
  log: (event: string, data?: Record<string, unknown>) => void;
}): AppServer {
  const requestMs = spec.requestMs ?? 60_000;
  let rpc: CodexRpc | null = null;
  // The trust bypass is a global option: codex takes it only before the subcommand (0.177.4 exits 2 on it
  // after `app-server`); `-c` is app-server's own and follows it.
  const args = [
    HOOK_TRUST_BYPASS,
    "app-server",
    ...effortArgs(spec.effort),
    ...spec.hookArgs.filter((a) => a !== HOOK_TRUST_BYPASS),
  ];
  const child = spawn(CODEX, args, {
    cwd: spec.cwd,
    env,
    stdio: ["pipe", "pipe", logFd],
  });
  // Every line app-server writes goes to the log as it is.
  child.stdout.setEncoding("utf8");
  let tap = "";
  child.stdout.on("data", (chunk: string) => {
    tap += chunk;
    const i = tap.lastIndexOf("\n");
    if (i < 0) return;
    appendFileSync(logFd, tap.slice(0, i + 1));
    tap = tap.slice(i + 1);
  });
  let exitedHow = "";
  child.on(
    "exit",
    (code: number | null, signal: string | null) =>
      (exitedHow = signal ? `signal ${signal}` : `code ${code}`),
  );
  child.on("error", (e: Error) => (exitedHow = e.message));
  return {
    async connect() {
      rpc = await bounded(connect(child, { version: "risa" }), spec.initializeMs ?? requestMs, "initialize");
      return rpc;
    },
    request<T = any>(method: string, params: unknown): Promise<T> {
      if (!rpc) return Promise.reject(new Error("codex driver: no app-server"));
      return bounded(rpc.request<T>(method, params), requestMs, method);
    },
    exitedHow: () => exitedHow || "unknown",
    async close() {
      if (!rpc || child.exitCode !== null || child.signalCode !== null) return;
      rpc.close();
      const gone = await Promise.race([rpc.exited.then(() => true), sleep(2_000).then(() => false)]);
      if (gone) return;
      // Its tree first, walked while app-server still holds it: tools in groups of their own go too.
      const left = child.pid ? terminateTree(child.pid, undefined, "SIGKILL") : null;
      if (left) log("app-server's tree not killed", { error: left });
      child.kill("SIGKILL");
    },
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** P, rejected with a Deadline past MS. */
function bounded<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Deadline(`codex app-server: no reply to ${what} in ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
