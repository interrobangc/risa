// line-limit.mjs: the line check (RISA-2326). A code file (.mjs, .js, .ts, .sh, tests
// included) a change adds over the line limit fails it; one the change takes from at or
// under the limit to over it is a warning, a split owed (risa land files it); one already
// over at the base is never named. Markdown and JSON keep their own budgets.
//   node loops/line-limit.mjs [check]
//     HEAD against its merge-base with origin/main, else main (one skip line with
//     neither); the limit is checks.lineLimit (600 when unset). Exit 1 on a failure.
//   node loops/line-limit.mjs follow-ups --base <sha> --head <sha> [--repo <dir>]
//     the pushed-past paths between BASE and HEAD, one a line (the landing's input).
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { configIn, lineLimit, loadConfigOrExit } from "./config.mjs";
import { isMain } from "./is-main.mjs";

const CODE = /\.(mjs|js|ts|sh)$/;

/** git ARGS in REPO, its stdout; throws on a failure. */
const git = (/** @type {string} */ repo, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/** A blob's line count at REF (a last line with no newline counts). */
const linesAt = (/** @type {string} */ repo, /** @type {string} */ ref, /** @type {string} */ path) => {
  const text = git(repo, ["cat-file", "blob", `${ref}:${path}`]);
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};

/**
 * The code files changed between BASE and HEAD: each head path with its base path
 * (a rename's old path; null for a new file).
 * @param {string} repo @param {string} base @param {string} head
 * @returns {{ path: string, from: string | null }[]}
 */
const changed = (repo, base, head) => {
  const out = git(repo, ["diff", "--name-status", "-z", "-M", "--diff-filter=ACMR", base, head]);
  const parts = out.split("\0").filter(Boolean);
  const files = [];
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
 * The line check between two commits: the new code files over LIMIT (failed) and the
 * existing ones at or under it at BASE and over it at HEAD (pushed), each with its
 * line count at HEAD. A file over at BASE is never named.
 * @param {{ repo: string, base: string, head: string, limit: number }} opts
 * @returns {{ failed: { path: string, lines: number }[], pushed: { path: string, lines: number }[] }}
 */
export function lineCheck({ repo, base, head, limit }) {
  const failed = [];
  const pushed = [];
  for (const { path, from } of changed(repo, base, head)) {
    const lines = linesAt(repo, head, path);
    if (lines <= limit) continue;
    if (from === null) failed.push({ path, lines });
    else if (linesAt(repo, base, from) <= limit) pushed.push({ path, lines });
  }
  return { failed, pushed };
}

/** The first ref of REFS that names a commit in REPO, else null. */
const firstRef = (/** @type {string} */ repo, /** @type {string[]} */ refs) => {
  for (const ref of refs) {
    try {
      git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return ref;
    } catch {
      // Not here; the next.
    }
  }
  return null;
};

/** The options after the subcommand: --name value pairs. */
const options = (/** @type {string[]} */ argv) => {
  const opts = /** @type {Record<string, string>} */ ({});
  for (let i = 0; i < argv.length; i += 2) opts[argv[i] ?? ""] = argv[i + 1] ?? "";
  return opts;
};

/** The check form: HEAD against the trunk's merge-base in the current checkout. */
const runCheck = () => {
  const repo = process.cwd();
  const trunk = firstRef(repo, ["origin/main", "main"]);
  if (!trunk) {
    console.log("lines check: skipped, no origin/main or main to compare HEAD with");
    return 0;
  }
  const base = git(repo, ["merge-base", trunk, "HEAD"]).trim();
  const limit = lineLimit(loadConfigOrExit("lines check").config);
  const { failed, pushed } = lineCheck({ repo, base, head: "HEAD", limit });
  for (const f of failed) console.log(`${f.path}: ${f.lines} lines, a new file over the ${limit}-line limit`);
  for (const f of pushed)
    console.log(
      `${f.path}: ${f.lines} lines, pushed past the ${limit}-line limit (a warning: risa land files its split)`,
    );
  if (!failed.length && !pushed.length)
    console.log(`lines check: no code file pushed past the ${limit}-line limit`);
  return failed.length ? 1 : 0;
};

/** The follow-ups form: the pushed-past paths between --base and --head. */
const runFollowUps = (/** @type {string[]} */ argv) => {
  const opts = options(argv);
  const base = opts["--base"];
  const head = opts["--head"];
  if (!base || !head) {
    console.error("usage: line-limit.mjs follow-ups --base <sha> --head <sha> [--repo <dir>]");
    return 2;
  }
  const repo = resolve(opts["--repo"] || process.cwd());
  const limit = lineLimit(loadConfigOrExit("lines check", { path: configIn(repo) ?? undefined }).config);
  for (const f of lineCheck({ repo, base, head, limit }).pushed) console.log(f.path);
  return 0;
};

if (isMain(import.meta.url)) {
  const [cmd = "check", ...rest] = process.argv.slice(2);
  let code;
  try {
    if (cmd === "check") code = runCheck();
    else if (cmd === "follow-ups") code = runFollowUps(rest);
    else {
      console.error(`line-limit.mjs: unknown command ${cmd} (check, follow-ups)`);
      code = 2;
    }
  } catch (e) {
    const err = /** @type {{ stderr?: string, message?: string }} */ (e);
    console.error(`lines check: git failed: ${String(err.stderr || err.message || "").trim()}`);
    code = 2;
  }
  process.exit(code);
}
