// line-limit.ts: the line check (RISA-2326). A code file (CODE: JS, TS and shell, tests
// included) a change adds over the line limit, or takes from at or under it to over it,
// is a warning, a split owed (risa land files it); one already over at the base is never
// named. The check never fails (RISA-2882). Markdown and JSON keep their own budgets.
//   node loops/checks/line-limit.ts [check]
//     HEAD against its merge-base with origin/<trunk>, else <trunk> (branches.trunk; one
//     skip line with neither); the limit is checks.lineLimit (600 when unset). Exit 0, 2 on a git failure.
//   node loops/checks/line-limit.ts follow-ups --base <sha> --head <sha> [--repo <dir>]
//     the paths past the limit between BASE and HEAD (new or pushed), one a line.
//   node loops/checks/line-limit.ts file-splits --base <sha> --head <sha> --topic <topic>
//       [--repo <dir>] [--backlog <the command's file>]
//     the landing's step (landing/land.sh splits): one `Split <path>` chore per path past the
//     limit, through the backlog command on the inherited RISA_CONFIG; a path an open
//     item already names for a split is skipped. Nothing in a repo with no lines:check
//     script. Exit 1 when the backlog couldn't list or file.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { configIn, lineLimit, loadConfigOrExit } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { firstRef } from "./git-refs.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const CODE = /\.(mjs|cjs|js|mts|cts|ts|tsx|sh)$/;

/** git ARGS in REPO, its stdout; throws on a failure. */
const git = (repo: string, args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/** A blob's line count at REF (a last line with no newline counts). */
const linesAt = (repo: string, ref: string, path: string) => {
  const text = git(repo, ["cat-file", "blob", `${ref}:${path}`]);
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};

/**
 * The code files changed between BASE and HEAD: each head path with its base path
 * (a rename's old path; null for a new file).
 */
const changed = (repo: string, base: string, head: string): { path: string; from: string | null }[] => {
  const out = git(repo, ["diff", "--name-status", "-z", "-M", "--diff-filter=ACMR", base, head]);
  const parts = out.split("\0").filter(Boolean);
  const files: { path: string; from: string | null }[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) {
      const from = parts[i++] ?? "";
      const path = parts[i++] ?? "";
      files.push({ path, from: status.startsWith("R") ? from : null });
    } else {
      const path = parts[i++] ?? "";
      files.push({ path, from: status === "A" ? null : path });
    }
  }
  return files.filter((f) => CODE.test(f.path));
};

/**
 * The line check between two commits: the code files over LIMIT at HEAD that are new or
 * were at or under it at BASE (pushed), each with its line count at HEAD. A file over at
 * BASE is never named.
 */
export function lineCheck({
  repo,
  base,
  head,
  limit,
}: {
  repo: string;
  base: string;
  head: string;
  limit: number;
}): { pushed: { path: string; lines: number }[] } {
  const pushed: { path: string; lines: number }[] = [];
  for (const { path, from } of changed(repo, base, head)) {
    const lines = linesAt(repo, head, path);
    if (lines <= limit) continue;
    if (from === null || linesAt(repo, base, from) <= limit) pushed.push({ path, lines });
  }
  return { pushed };
}

/** Whether REPO runs the line check: its package.json has a lines:check script. */
export const runsLineCheck = (repo: string) => {
  const file = join(repo, "package.json");
  if (!existsSync(file)) return false;
  try {
    return Boolean(JSON.parse(readFileSync(file, "utf8"))?.scripts?.["lines:check"]);
  } catch (e) {
    console.error(`line-limit: no line check, ${file} can't be read: ${(e as Error).message}`);
    return false;
  }
};

export type BacklogRunner = (args: string[]) => {
  status: number | null;
  stdout: string;
  stderr: string;
};

/**
 * The landing's split items: for each code file BASE..HEAD new or pushed past LIMIT, one
 * `chore` "Split <path>: pushed past the line limit by <topic>", filed through RUN (the
 * backlog command's arguments), unless an open item's title already holds
 * `Split <path>` with the path whole: followed by `:`, whitespace or the title's end, so
 * `Split <path>.bak: …` is another file's split. A repo with no lines:check script gets nothing. Throws when RUN
 * fails, naming what was filed before it.
 */
export function fileSplits({
  repo,
  base,
  head,
  limit,
  topic,
  run,
}: {
  repo: string;
  base: string;
  head: string;
  limit: number;
  topic: string;
  run: BacklogRunner;
}): { filed: string[]; skipped: string[] } {
  const filed: string[] = [];
  const skipped: string[] = [];
  if (!runsLineCheck(repo)) return { filed, skipped };
  const pushed = lineCheck({ repo, base, head, limit }).pushed;
  if (!pushed.length) return { filed, skipped };
  const fail = (what: string, r: { stderr: string; status: number | null }) => {
    const so = filed.length ? ` (filed before it: ${filed.join(", ")})` : "";
    return new Error(`${what}: ${r.stderr.trim() || `exit ${r.status}`}${so}`);
  };
  const listed = run(["list", "--json"]);
  if (listed.status !== 0) throw fail("the backlog couldn't list its items", listed);
  let items: { title?: string; status?: string }[];
  try {
    items = JSON.parse(listed.stdout);
  } catch {
    throw fail("the backlog's list wasn't JSON", {
      stderr: listed.stdout.slice(0, 200),
      status: listed.status,
    });
  }
  // Loaded here: the line check runs in projects too, and only a landing files splits.
  const { isFinished }: typeof import("../../backlog/door.ts") = createRequire(import.meta.url)(
    "../../backlog/door.ts",
  );
  const open = items
    .filter((i) => !isFinished({ status: String(i.status) }))
    .map((i) => String(i.title ?? ""));
  for (const { path, lines } of pushed) {
    const split = new RegExp(`Split ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[:\\s]|$)`);
    if (open.some((t) => split.test(t))) {
      skipped.push(path);
      continue;
    }
    const note =
      `risa land filed this when ${topic} landed: ${path} is ${lines} lines, past the ${limit}-line ` +
      `limit (new, or at or under it before). Split it into modules with one job each.`;
    const r = run([
      "add",
      "chore",
      `Split ${path}: pushed past the line limit by ${topic}`,
      "--note",
      note,
      "--anyway",
    ]);
    if (r.status !== 0) throw fail(`the backlog couldn't file the split of ${path}`, r);
    filed.push(path);
  }
  return { filed, skipped };
}

/** The options after the subcommand: --name value pairs. */
const options = (argv: string[]) => {
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) opts[argv[i] ?? ""] = argv[i + 1] ?? "";
  return opts;
};

/** A file's line count on disk (a last line with no newline counts). */
const linesOnDisk = (repo: string, path: string) => {
  const text = readFileSync(join(repo, path), "utf8");
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};

/**
 * The line check of the working tree against BASE (RISA-2352): the tracked code files
 * changed since BASE, staged or not, and the untracked, non-ignored ones as new, each
 * counted from disk. The check form's alone; the landing reads commits (lineCheck).
 */
const worktreeCheck = ({ repo, base, limit }: { repo: string; base: string; limit: number }) => {
  const parts = git(repo, ["diff", "--name-status", "-z", "-M", "--diff-filter=ACMR", base])
    .split("\0")
    .filter(Boolean);
  const files: { path: string; from: string | null }[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++] ?? "";
    const from = status.startsWith("R") || status.startsWith("C") ? (parts[i++] ?? "") : null;
    const path = parts[i++] ?? "";
    files.push({ path, from: status.startsWith("R") ? from : status === "M" ? path : null });
  }
  for (const path of git(repo, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"))
    if (path) files.push({ path, from: null });
  const pushed: { path: string; lines: number }[] = [];
  for (const { path, from } of files) {
    if (!CODE.test(path)) continue;
    const lines = linesOnDisk(repo, path);
    if (lines <= limit) continue;
    if (from === null || linesAt(repo, base, from) <= limit) pushed.push({ path, lines });
  }
  return { pushed };
};

/**
 * The check form on REPO: HEAD against its merge-base with origin/TRUNK, else TRUNK (the
 * project's branches.trunk), and with uncommitted changes the working tree too, so a new
 * file not yet committed counts. `failed`: a file is pushed past LIMIT; `skipped`: neither
 * trunk ref exists (nothing read). Throws on a failed git call.
 */
export function checkRepo(
  repo: string,
  limit: number,
  trunk: string,
): { failed: boolean; pushed: { path: string; lines: number }[]; skipped: boolean } {
  const ref = firstRef(repo, [`origin/${trunk}`, trunk]);
  if (!ref) return { failed: false, pushed: [], skipped: true };
  const base = git(repo, ["merge-base", ref, "HEAD"]).trim();
  const dirty = git(repo, ["status", "--porcelain"]).trim() !== "";
  const { pushed } = dirty
    ? worktreeCheck({ repo, base, limit })
    : lineCheck({ repo, base, head: "HEAD", limit });
  return { failed: pushed.length > 0, pushed, skipped: false };
}

/** The check form's CLI on the current checkout: a warning per file, never a failure. */
const runCheck = () => {
  const { config } = loadConfigOrExit("lines check")!;
  const limit = lineLimit(config);
  const trunk = config.branches.trunk;
  const { pushed, skipped } = checkRepo(process.cwd(), limit, trunk);
  if (skipped) {
    console.log(`lines check: skipped, no origin/${trunk} or ${trunk} to compare HEAD with`);
    return 0;
  }
  for (const f of pushed)
    console.log(
      `${f.path}: ${f.lines} lines, past the ${limit}-line limit (a warning: risa land files its split)`,
    );
  if (!pushed.length) console.log(`lines check: no code file pushed past the ${limit}-line limit`);
  return 0;
};

/** The follow-ups form: the paths past the limit (new or pushed) between --base and --head. */
const runFollowUps = (argv: string[]) => {
  const opts = options(argv);
  const base = opts["--base"];
  const head = opts["--head"];
  if (!base || !head) {
    console.error("usage: line-limit.ts follow-ups --base <sha> --head <sha> [--repo <dir>]");
    return 2;
  }
  const repo = resolve(opts["--repo"] || process.cwd());
  const limit = lineLimit(loadConfigOrExit("lines check", { path: configIn(repo) ?? undefined })!.config);
  for (const f of lineCheck({ repo, base, head, limit }).pushed) console.log(f.path);
  return 0;
};

/** The file-splits form: the landing's split items (fileSplits). */
const runFileSplits = (argv: string[]) => {
  const opts = options(argv);
  const base = opts["--base"];
  const head = opts["--head"];
  const topic = opts["--topic"];
  if (!base || !head || !topic) {
    console.error(
      "usage: line-limit.ts file-splits --base <sha> --head <sha> --topic <topic> [--repo <dir>] [--backlog <the command's file>]",
    );
    return 2;
  }
  const repo = resolve(opts["--repo"] || process.cwd());
  if (!runsLineCheck(repo)) return 0;
  const backlog =
    opts["--backlog"] || join(dirname(new URL(import.meta.url).pathname), "../commands/backlog-front.ts");
  const run: BacklogRunner = (args) => {
    const r = spawnSync("node", [...TS_HOOK_ARGS, backlog, ...args], { cwd: repo, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? String(r.error ?? "") };
  };
  const limit = lineLimit(loadConfigOrExit("lines check", { path: configIn(repo) ?? undefined })!.config);
  try {
    const { filed, skipped } = fileSplits({ repo, base, head, limit, topic, run });
    for (const path of filed)
      console.log(`splits: filed the split of ${path} (pushed past the ${limit}-line limit)`);
    for (const path of skipped) console.log(`splits: ${path} already has an open split item`);
  } catch (e) {
    console.error(`splits: ${(e as Error).message}`);
    return 1;
  }
  return 0;
};

if (isMain(import.meta.url)) {
  const [cmd = "check", ...rest] = process.argv.slice(2);
  let code: number;
  try {
    if (cmd === "check") code = runCheck();
    else if (cmd === "follow-ups") code = runFollowUps(rest);
    else if (cmd === "file-splits") code = runFileSplits(rest);
    else {
      console.error(`line-limit.ts: unknown command ${cmd} (check, follow-ups, file-splits)`);
      code = 2;
    }
  } catch (e) {
    const err = e as { stderr?: string; status?: number | null; message?: string };
    // Only a failed git call (execFileSync's error) carries a status or stderr.
    const fromGit = err.status !== undefined || err.stderr !== undefined;
    console.error(
      fromGit
        ? `lines check: git failed: ${String(err.stderr || err.message || "").trim()}`
        : `lines check: ${err.message}`,
    );
    code = 2;
  }
  process.exit(code);
}
