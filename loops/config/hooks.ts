// The project's hooks from Node, as lib.sh's stack_hook runs them from bash: the
// config's hooks.NAME, run by bash from the main checkout of the repo the
// project's config is in (it has the hook scripts, even when the config is a
// worktree's own; the tool lives outside the project, B-846, RISA-972), ARGs after it. A hook prints facts as key=value lines and exits non-zero on failure.
//
//   runHook(name, args, { env, stderr })   { status, ok, out, err }: status 127 when the
//                                  config sets no such hook; a hook killed by a signal
//                                  is 128 + its number, as bash reports it, and one that
//                                  couldn't start 125 (never 1, a docBudget breach: RISA-2683);
//                                  stderr "inherit": what the hook says goes to the caller's
//                                  own stderr as it comes, and err is empty
//   startHook(name, args, { env, onStart })   the same, as a promise, the hook in a child
//                                  whose pid onStart gets before the hook's command runs
//                                  (it waits for a line on stdin first: a caller that dies
//                                  before onStart returns leaves the hook unrun, exit 125)
//                                  limitMs: the hook runs in a process group of its own, all
//                                  of it ended at the limit (TERM, then KILL): status 124, timedOut;
//                                  and ended the same way when this process dies first, however it does
//   docBudgetHook(head, { trunk, repo, env })   the docBudget hook as landing/land.sh runs it
//                                  (`land TRUNK --head HEAD --repo REPO`): runHook's result,
//                                  or null when the config sets none (RISA-2550)
//   quarantineCheckHook(text, { repo, ref, rel, env })   the project's stale-entry check on a
//                                  would-be quarantine list: runHook's result, or null when
//                                  the config sets none (RISA-2702)
//   fact(key, out)                 a key's value, the last when there are several
//   factList(key, out)             every value of a repeated key (volume=, orphan=)
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { endGroups } from "../shared/run-group.ts";
import { configPath, loadConfig } from "./config.ts";

type Env = Record<string, string | undefined>;
/** What a hook's run gives: its exit, and its trimmed stdout and stderr. */
export type HookResult = {
  status: number;
  ok: boolean;
  out: string;
  err: string;
  /** ended at startHook's limitMs */
  timedOut?: boolean;
};

/** From a hook's TERM at its limit to its KILL. */
const GRACE_MS = 2000;

/**
 * Bash, run in a hook's own group before its command: a watcher that ends the group once fd 3 closes with no line
 * on it, as it does when the process that started the hook dies, a KILL included (RISA-6266). A line says the hook
 * is over, and what it left running stays. It is no child of the hook's shell, whose `wait` would wait for it.
 */
const LIFELINE = `( ( IFS= read -r _ <&3 && exit; trap "" TERM; kill -TERM -$$; sleep ${GRACE_MS / 1000}; kill -KILL -$$ ) >/dev/null 2>&1 & ); exec 3<&-; `;

/**
 * The main checkout of the repo the config's folder is in (the first worktree
 * line of git's list), else that folder (lib.sh's stack_hook).
 */
function projectTop(root: string): string {
  const r = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], { encoding: "utf8" });
  const main = r.status === 0 ? /^worktree (.+)$/m.exec(r.stdout)?.[1] : undefined;
  return main || root;
}

/** Whether the config sets the hook NAME: a hook that is set and exits 127 has failed. */
export const hasHook = (name: string, env: Env = process.env, from?: string): boolean =>
  hookCommand(name, env, from) !== null;

/** Hook NAME's command and the folder it runs in, or null when the config sets none; a found config is the checkout's FROM is in. */
function hookCommand(name: string, env: Env, from?: string): { cmd: string; cwd: string } | null {
  const { config, root } = loadConfig(from === undefined ? { env } : { path: configPath(env, from) });
  const cmd = config.hooks?.[name];
  return typeof cmd === "string" && cmd ? { cmd, cwd: projectTop(root) } : null;
}

const noHook = (name: string): HookResult => ({
  status: 127,
  ok: false,
  out: "",
  err: `no hooks.${name} in the config`,
});

/** Runs the hook NAME (stackReady, testDb…) with ARGS. STDERR "inherit": its stderr is the caller's own. */
export function runHook(
  name: string,
  args: string[] = [],
  {
    env = process.env,
    stderr = "pipe",
    from,
  }: { env?: Env; stderr?: "pipe" | "inherit"; from?: string } = {},
): HookResult {
  const hook = hookCommand(name, env, from);
  if (!hook) return noHook(name);
  const r = spawnSync("bash", ["-c", `${hook.cmd} "$@"`, name, ...args], {
    cwd: hook.cwd,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", stderr],
  });
  // A signal (or a spawn that failed) is a hook that didn't run, never a hook's own 1 (RISA-2683).
  const status = r.status ?? (r.signal ? 128 + (constants.signals[r.signal] ?? 0) : 125);
  return {
    status,
    ok: status === 0,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? r.error?.message ?? "").trim(),
  };
}

/**
 * runHook as a promise, for a caller that must know the hook's pid while it runs
 * (ship.ts's lock). The hook's shell reads one line from stdin before the command
 * runs; ONSTART gets the pid, then the line is sent. With LIMITMS the hook has a process group
 * of its own, ended whole at the limit, or once this process is gone (LIFELINE). ONOUT gets its stdout as it comes.
 */
export function startHook(
  name: string,
  args: string[] = [],
  {
    env = process.env,
    onStart = () => {},
    onOut = () => {},
    limitMs,
    from,
  }: {
    env?: Env;
    /** the checkout whose config says the hook; default the one this process runs in */
    from?: string;
    onStart?: (pid: number) => void;
    onOut?: (text: string) => void;
    limitMs?: number;
  } = {},
): Promise<HookResult> {
  const hook = hookCommand(name, env, from);
  if (!hook) return Promise.resolve(noHook(name));
  const own = limitMs !== undefined;
  const script = `IFS= read -r _ || exit 125; exec 0</dev/null; ${own ? LIFELINE : ""}${hook.cmd} "$@"`;
  const child = spawn("bash", ["-c", script, name, ...args], {
    cwd: hook.cwd,
    env,
    stdio: ["pipe", "pipe", "pipe", ...(own ? (["pipe"] as const) : [])],
    detached: own,
  });
  const lifeline = own ? (child.stdio[3] as typeof child.stdin) : null;
  lifeline?.on("error", () => {}); // the watcher is gone with its group
  child.on("exit", () => lifeline?.end("over\n"));
  return new Promise((resolve) => {
    let timedOut = false;
    const atLimit = async () => {
      timedOut = true;
      if (child.pid) await endGroups([child.pid], GRACE_MS);
      // What left the group may hold the pipes open: the answer doesn't wait for it, only for the group.
      child.stdout.destroy();
      child.stderr.destroy();
      lifeline?.destroy();
      resolve({ status: 124, ok: false, out: out.trim(), err: err.trim(), timedOut });
    };
    const timer = limitMs === undefined ? undefined : setTimeout(() => void atLimit(), limitMs);
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
      onOut(d);
    });
    child.stderr.on("data", (d: unknown) => (err += d));
    child.stdin.on("error", () => {});
    child.on("error", (e: Error) => resolve({ status: 127, ok: false, out: "", err: e.message }));
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      if (timedOut) return;
      const status = code ?? 1;
      resolve({ status, ok: status === 0, out: out.trim(), err: err.trim() });
    });
    try {
      if (child.pid) onStart(child.pid);
    } catch (e) {
      child.stdin.destroy(); // the hook's shell reads no line and exits 125, unrun
      throw e;
    }
    child.stdin.end("\n");
  });
}

/** The docBudget hook's arguments, as landing/land.sh passes them: the one form land, pr, ready, ci run and tier run. */
export const docBudgetArgs = (trunk: string, head: string, repo: string): string[] => [
  "land",
  trunk,
  "--head",
  head,
  "--repo",
  repo,
];

/**
 * The project's doc budget on HEAD, the check land refuses on (the config's docBudget hook):
 * status 1 is a breach, its lines name each doc, its size and its budget; another non-zero
 * status, a hook that didn't run. Null when the config sets no docBudget hook (no budget).
 * HEAD is a ref or commit.
 */
export function docBudgetHook(
  head: string,
  { trunk, repo, env = process.env }: { trunk: string; repo: string; env?: Env },
): HookResult | null {
  if (!hookCommand("docBudget", env)) return null;
  return runHook("docBudget", docBudgetArgs(trunk, head, repo), { env });
}

/**
 * The project's own stale-entry check (the config's quarantineCheck hook, the code its unit
 * step runs on the list, never a copy) on TEXT: a scratch worktree of REPO's REF (the trunk)
 * with TEXT as its list at REL, its path the hook's one argument. Exit 0 accepts the list and
 * 1 refuses it; any other status is a check that didn't run (125: no scratch tree; 127: no
 * such command; 128+n: a signal), never a refusal. Null when the config sets no
 * quarantineCheck hook (RISA-2702).
 */
export function quarantineCheckHook(
  text: string,
  { repo, ref = "HEAD", rel, env = process.env }: { repo: string; ref?: string; rel: string; env?: Env },
): HookResult | null {
  if (!hookCommand("quarantineCheck", env)) return null;
  const dir = mkdtempSync(join(tmpdir(), "risa-quarantine-check-"));
  const tree = join(dir, "tree");
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const add = git("worktree", "add", "--quiet", "--detach", tree, ref);
    if (add.status !== 0)
      return { status: 125, ok: false, out: "", err: `no scratch tree: ${(add.stderr ?? "").trim()}` };
    writeFileSync(join(tree, rel), text);
    return runHook("quarantineCheck", [tree], { env });
  } finally {
    git("worktree", "remove", "--force", tree);
    rmSync(dir, { recursive: true, force: true });
    git("worktree", "prune");
  }
}

/** Every value of KEY in a hook's key=value lines, in order. */
export function factList(key: string, out: string): string[] {
  return out
    .split("\n")
    .filter((l) => l.startsWith(`${key}=`))
    .map((l) => l.slice(key.length + 1));
}

/** KEY's value in a hook's key=value lines (the last one), or "" (lib.sh's fact). */
export function fact(key: string, out: string): string {
  return factList(key, out).at(-1) ?? "";
}
