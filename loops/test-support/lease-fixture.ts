// The set-up loops/lease*.test.mjs share: lease.sh against a throwaway lease root
// (RISA_LEASE_ROOT), so they never take one of the machine's real leases. Each file calls
// useLeaseFixture() once at its top, for a lease root and compile cache of its own.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll } from "vitest";
import { useCompileCache } from "./compile-cache.ts";
import { scaledWait } from "./test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-temp.mjs";

type Env = Record<string, string | undefined>;
type Output = { on(event: "data", listener: (chunk: unknown) => void): unknown };
/** The parts of a spawned child the tests use. */
type Child = {
  pid?: number;
  exitCode: number | null;
  signalCode: string | null;
  kill(signal?: string): boolean;
  once(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  stdin: { write(text: string): unknown; end(): unknown };
  stdout: Output;
  stderr: Output;
};
/** A running lease.sh, with its output so far and its exit. */
export type Lease = { child: Child; out: string; err: string; exit: Promise<number | string | null> };

// The script itself, by path: checks/lease.ts's LEASE_SH would be one more import from test-support.
const LEASE_SH = new URL("../lease.sh", import.meta.url).pathname;
// The variable naming the lease root lease.sh reads, named once (the boundary lint counts each).
export const ROOT_VAR = "RISA_LEASE_ROOT";
// The test hook's variable: a marker pauses a take after its mkdir, write:<marker> before its name file.
export const PAUSE_VAR = "RISA_LEASE_TEST_PAUSE";
// The variable a landing's check takes its lease with, ahead of slice checks (RISA-1285).
export const PRIORITY_VAR = "RISA_LEASE_PRIORITY";
// The variable a take gives its expected time in (seconds), placing it in the queue (RISA-1516).
export const EXPECT_VAR = "RISA_LEASE_EXPECT";

// Waiters poll fast here (lease.sh takes a fractional poll), so a "still
// waiting" check needs only a few polls, not seconds.
const POLL_MS = 200;
export const POLLS = 3 * POLL_MS;

// The file's lease root's folder and the env its lease.sh runs get, set before its first case.
export let root: string;
export let env: Env & { [ROOT_VAR]: string; RISA_CHECK_LOG: string; RISA_RUN_LOG: string };
/** The processes a case started, killed as it ends. */
export const children: Child[] = [];

export function useLeaseFixture(): void {
  const compileCache = useCompileCache();
  beforeAll(() => {
    root = realpathSync(tempDir("lease-test-"));
    env = {
      ...process.env,
      // The file's own cache, not the session's: node stalls at exit writing to a huge one (RISA-3883).
      ...compileCache(root),
      [ROOT_VAR]: join(root, "leases"),
      RISA_LEASE_POLL: String(POLL_MS / 1000),
      RISA_CHECK_LOG: join(root, "check-times.log"),
      RISA_RUN_LOG: join(root, "run-log.jsonl"),
      // No machine config: the tests never read this machine's, and each lease.sh
      // start skips its repo lookup (about a fifth of a start).
      RISA_MACHINE_CONFIG: "",
    };
    for (const k of Object.keys(env)) {
      if (
        /^RISA_(BROWSER_LEASES|BROWSER_OLD_LEASES|BROWSER_SLOTS|CHECK_SLOTS|CHECK_SLOTS_MAX|CHECK_SHORT_SLOTS|LEASES|LEASE_PRIORITY|LEASE_EXPECT|LEASE_SHORT|LEASE_PASS|LEASE_LOAD|LEASE_CORES)$/.test(
          k,
        ) ||
        /_WAIT$/.test(k)
      )
        delete (env as Env)[k];
    }
  });
  afterEach(() => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  });
  afterAll(() => removeTemp(root));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// start(args, extra) → a running lease.sh, with its output so far and its exit. It runs
// in a process group of its own (spawnGroup), killed when the test finishes: a run's
// command (a poller waiting on a go-file) dies with it, never left behind (RISA-3501).
// SCRIPT: another lease.sh than this one's (an older release's, an installed copy).
export const start = (args: string[], extra: Env = {}, script = LEASE_SH): Lease => {
  const child: Child = spawnGroup("bash", [script, ...args], {
    env: { ...env, ...extra },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  const exit = new Promise<number | string | null>((r) =>
    child.once("exit", (code, signal) => r(code ?? signal)),
  );
  const p: Lease = { child, out: "", err: "", exit };
  child.stdout.on("data", (d) => (p.out += d));
  child.stderr.on("data", (d) => (p.err += d));
  return p;
};
// until(cond, ms, state) → once cond() holds; past ms (scaled for the load), fails with
// state()'s account of what it saw instead, so a CI-only timeout says which part stuck.
export const until = async (cond: () => unknown, ms = 10_000, state?: () => string) => {
  const end = Date.now() + scaledWait(ms);
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms${state ? `:\n${state()}` : ""}`);
    await sleep(50);
  }
};
export const holdLine = (p: { out: string }) => /^lease (\d+) (.+)$/m.exec(p.out);
export const hold = async (kind: string, label: string, extra?: Env, script?: string) => {
  const p = start(["hold", kind, "--label", label], extra, script);
  await until(() => holdLine(p));
  const [, n, path] = holdLine(p)!;
  return { ...p, n: Number(n), path: path! };
};
export const cli = (args: string[], extra: Env = {}) => {
  const r = runGroup("bash", [LEASE_SH, ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, status: r.status };
};
export const dir = (kind: string, n: number) => join(env[ROOT_VAR], kind, String(n));

export const SLOW = { timeout: scaledWait(40_000) };
// A take or wait meant to give up after 1 s polls once a second, so its message
// reads a whole second (its limit counts wall time, RISA-2239).
export const GIVE_UP = (kind: string) => ({ [`RISA_${kind.toUpperCase()}_POLL`]: "1" });
// holdAll(kind, labels, extra) → those holds, taken at once (each by its own
// start-up), in slot order (the first holds lease 1), as one at a time took them.
export const holdAll = async (kind: string, labels: string[], extra?: Env) =>
  (await Promise.all(labels.map((label) => hold(kind, label, extra)))).sort((x, y) => x.n - y.n);
