// The project's hooks from Node, as lib.sh's stack_hook runs them from bash: the
// config's hooks.NAME, run by bash from the main checkout of the repo the
// project's config is in (it has the hook scripts, even when the config is a
// worktree's own; the tool lives outside the project, B-846, RISA-972), ARGs after it. A hook prints facts as key=value lines and exits non-zero on failure.
//
//   runHook(name, args, { env })   { status, ok, out, err }: status 127 when the
//                                  config sets no such hook; a hook killed by a signal
//                                  is 128 + its number, as bash reports it, and one that
//                                  couldn't start 125 (never 1, a docBudget breach: RISA-2683)
//   startHook(name, args, { env, onStart })   the same, as a promise, the hook in a child
//                                  whose pid onStart gets before the hook's command runs
//                                  (it waits for a line on stdin first: a caller that dies
//                                  before onStart returns leaves the hook unrun, exit 125)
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
import { loadConfig } from "../config.mjs";

/**
 * The main checkout of the repo the config's folder is in (the first worktree
 * line of git's list), else that folder (lib.sh's stack_hook).
 */
function projectTop(/** @type {string} */ root) {
  const r = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], { encoding: "utf8" });
  const main = r.status === 0 ? /^worktree (.+)$/m.exec(r.stdout)?.[1] : undefined;
  return main || root;
}

/** Hook NAME's command and the folder it runs in, or null when the config sets none. */
function hookCommand(/** @type {string} */ name, /** @type {NodeJS.ProcessEnv} */ env) {
  const { config, root } = loadConfig({ env });
  const cmd = config.hooks?.[name];
  return typeof cmd === "string" && cmd ? { cmd, cwd: projectTop(root) } : null;
}

const noHook = (/** @type {string} */ name) => ({
  status: 127,
  ok: false,
  out: "",
  err: `no hooks.${name} in the config`,
});

/**
 * @param {string} name the hook (stackReady, testDb…)
 * @param {string[]} [args]
 * @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ status: number, ok: boolean, out: string, err: string }}
 */
export function runHook(name, args = [], { env = process.env } = {}) {
  const hook = hookCommand(name, env);
  if (!hook) return noHook(name);
  const r = spawnSync("bash", ["-c", `${hook.cmd} "$@"`, name, ...args], {
    cwd: hook.cwd,
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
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
 * runs; ONSTART gets the pid, then the line is sent.
 * @param {string} name
 * @param {string[]} [args]
 * @param {{ env?: NodeJS.ProcessEnv, onStart?: (pid: number) => void }} [opts]
 * @returns {Promise<{ status: number, ok: boolean, out: string, err: string }>}
 */
export function startHook(name, args = [], { env = process.env, onStart = () => {} } = {}) {
  const hook = hookCommand(name, env);
  if (!hook) return Promise.resolve(noHook(name));
  const script = `IFS= read -r _ || exit 125; exec 0</dev/null; ${hook.cmd} "$@"`;
  const child = spawn("bash", ["-c", script, name, ...args], {
    cwd: hook.cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.on("error", () => {});
    child.on("error", (e) => resolve({ status: 127, ok: false, out: "", err: e.message }));
    child.on("close", (code) => {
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
export const docBudgetArgs = (
  /** @type {string} */ trunk,
  /** @type {string} */ head,
  /** @type {string} */ repo,
) => ["land", trunk, "--head", head, "--repo", repo];

/**
 * The project's doc budget on HEAD, the check land refuses on (the config's docBudget hook):
 * status 1 is a breach, its lines name each doc, its size and its budget; another non-zero
 * status, a hook that didn't run. Null when the config sets no docBudget hook (no budget).
 * @param {string} head a ref or commit
 * @param {{ trunk: string, repo: string, env?: NodeJS.ProcessEnv }} opts
 */
export function docBudgetHook(head, { trunk, repo, env = process.env }) {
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
 * @param {string} text the would-be quarantine list
 * @param {{ repo: string, ref?: string, rel: string, env?: NodeJS.ProcessEnv }} opts
 */
export function quarantineCheckHook(text, { repo, ref = "HEAD", rel, env = process.env }) {
  if (!hookCommand("quarantineCheck", env)) return null;
  const dir = mkdtempSync(join(tmpdir(), "risa-quarantine-check-"));
  const tree = join(dir, "tree");
  const git = (/** @type {string[]} */ ...args) =>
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
export function factList(/** @type {string} */ key, /** @type {string} */ out) {
  return out
    .split("\n")
    .filter((l) => l.startsWith(`${key}=`))
    .map((l) => l.slice(key.length + 1));
}

/** KEY's value in a hook's key=value lines (the last one), or "" (lib.sh's fact). */
export function fact(/** @type {string} */ key, /** @type {string} */ out) {
  return factList(key, out).at(-1) ?? "";
}
