// What planning's card gate and hot files are handed (loops/planning/PAGE.md): the asks as its port, the
// command that waits on one, the registry's rows and the topics that have landed. It brings no ci/ module,
// as the skeptic's brief loads it (RISA-2870).
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  asksDirOf,
  awaitsAnswer,
  changeAsk,
  dismissAsk,
  getAsk,
  inOneWait,
  listAsks,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { landedTopics } from "../landing/landed.ts";
import { runningHot } from "../planning/door.ts";
import type { AskPort, PrdRow, RunningHot } from "../planning/door.ts";
import { oneWaiter } from "../sessions/wait-words.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const BACKLOG = join(import.meta.dirname, "backlog-front.ts");

/**
 * The wait to name for ASK's answer: the one wait only for a question the caller's covers;
 * another session's, or another machine's, takes `ask --wait`.
 */
export function askWaitCommand(
  ask: Partial<Ask> & { id: string },
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const waiter = oneWaiter(env, cwd);
  return `${toolCmd.prd} ${waiter && inOneWait(ask, waiter) ? "wait any" : `ask --wait ${ask.id}`}`;
}

/**
 * The asks folder: RISA_ASKS_DIR, else the main checkout's `.loops/.asks`.
 */
export function asksDir(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string {
  if (env.RISA_ASKS_DIR) return env.RISA_ASKS_DIR;
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
  return asksDirOf(out.split("\n")[0].replace(/^worktree /, ""), env);
}

/** The asks in DIR as the card gate's port: the port's ask is the record itself, whatever fields it reads. */
export const askPort = (dir: string): AskPort => ({
  get: (id) => getAsk(dir, id),
  list: (topic) => listAsks(dir, { all: true }).filter((a) => a.topic === topic),
  change: (id, write) => void changeAsk(dir, id, (fresh: Ask) => write(fresh) as Ask | null),
  dismiss: (id, now) => void dismissAsk(dir, id, { now }),
  awaiting: (ask) => awaitsAnswer(ask as Ask),
});

/**
 * The registry's rows (`prd list --json`, run in REPO); throws naming the command when it fails.
 */
export function prdRows(repo: string): { topic: string; flags?: string[] }[] {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "prd", "list", "--json"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(`${toolCmd.backlog} prd list --json: ${failReason(r.stderr || r.error?.message || "")}`);
  return JSON.parse(r.stdout);
}

/**
 * Why a failed command failed, from its stderr: the first `Error:` or `<Name>Error:` line
 * with the rest of its message, up to the stack's first `at` line (a failed git command's
 * `fatal: …`), joined by `: ` (a node crash's own first line, `node:internal/…`, names no
 * reason, RISA-2853); else the first non-blank line not starting `node:`. Pure.
 */
export function failReason(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const at = lines.findIndex((l) => /^[A-Za-z]*Error(?: \[[^\]]*\])?:/.test(l));
  if (at < 0) return lines.find((l) => !l.startsWith("node:")) ?? "failed";
  const end = lines.findIndex((l, i) => i > at && /^at /.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join(": ");
}

/**
 * The running topics OWN can clash with and their hot files (planning's runningHot), as prdRows reads
 * them in REPO, less those whose last wave has landed (landedTopics; an unreadable repo skips none).
 * ROWS stands in for prdRows (tests).
 */
export const runningTopics = (
  repo: string,
  own: string,
  { rows = prdRows }: { rows?: (repo: string) => unknown[] } = {},
): RunningHot =>
  runningHot(own, {
    rows: () => rows(repo) as PrdRow[],
    landed: (topics, all) => landedTopics(repo, topics, undefined, { rows: all }),
  });
