// The frozen files' check (fleet-backlog slice 6). After the move a project's backlog and
// archive files stay in the inbox store, frozen: the switch file (backlog-home.mjs ON_HUB)
// holds a sha256 of each as copied. An older release left on some machine may still write
// them; a command that has just fetched the store for a reason of its own compares the
// clone's two files with those hashes (frozenDrift), and the main checkout's
// `.loops/.backlog-frozen-told` marks each changed hash already told, so the project's
// backlog session hears of each once. Nothing here fetches or writes the store.
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { planningStore } from "../loops/config/config.mjs";
import { onHub, switchPath } from "./backlog-home.mjs";
import { TRACKING, storeFor } from "./inbox-store.mjs";

/** The sha256 of TEXT (hex), null for no file. @param {string | null} text */
export const hashOf = (text) => (text === null ? null : createHash("sha256").update(text).digest("hex"));

/**
 * @typedef {{ sha: string, subject: string, files: ("backlog" | "archive")[] }} FrozenCommit
 * @typedef {{ backlog: string | null, archive: string | null, changed: ("backlog" | "archive")[],
 *   commits: FrozenCommit[] }} Drift
 */

/**
 * Whether the store clone's frozen files differ from the switch file's hashes: null when
 * they match, the project has no switch file (or no planning store), or the switch records
 * no hashes; else the clone's hashes (`backlog`, `archive`: sha256, null for no file), which
 * of the two `changed`, and the store commits since the switch file's own last commit that
 * touched them, oldest first. Reads the clone's last fetched copy: no fetch of its own.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined> }} [opts]
 * @returns {Drift | null}
 */
export function frozenDrift(config, { env = process.env } = {}) {
  const planning = planningStore(config);
  if (!planning) return null;
  const sw = onHub(config, { fetch: false, env });
  if (!sw || typeof sw.backlog !== "string") return null;
  const st = storeFor(planning.repo, { env });
  const now = {
    backlog: hashOf(st.read(planning.backlog, { fetch: false })),
    archive: hashOf(st.read(planning.archive, { fetch: false })),
  };
  /** @type {("backlog" | "archive")[]} */
  const changed = [];
  if (now.backlog !== sw.backlog) changed.push("backlog");
  if (now.archive !== (sw.archive ?? null)) changed.push("archive");
  if (!changed.length) return null;
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", ["-C", st.dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const since = git([
    "log",
    "-1",
    "--format=%H",
    TRACKING,
    "--",
    /** @type {string} */ (switchPath(config)),
  ]).trim();
  const range = since ? `${since}..${TRACKING}` : TRACKING;
  const files = { [planning.backlog]: "backlog", [planning.archive]: "archive" };
  /** @type {FrozenCommit[]} */
  const commits = [];
  const log = git([
    "log",
    "--reverse",
    "--format=%x00%H %s",
    "--name-only",
    range,
    "--",
    ...Object.keys(files),
  ]);
  for (const block of log.split("\0").filter((b) => b.trim())) {
    const [head, ...names] = block.split("\n");
    const sha = head.split(" ", 1)[0];
    commits.push({
      sha,
      subject: head.slice(sha.length + 1),
      files: names.flatMap((n) => (files[n] ? [/** @type {"backlog" | "archive"} */ (files[n])] : [])),
    });
  }
  return { ...now, changed, commits };
}

/** The mark file: one told hash a line. @param {string} main the main checkout */
const markFile = (main) => join(main, ".loops", ".backlog-frozen-told");

/**
 * The changed hashes already told in MAIN's checkout.
 * @param {string} main the main checkout @returns {Set<string>}
 */
export function toldMark(main) {
  try {
    return new Set(readFileSync(markFile(main), "utf8").split("\n").filter(Boolean));
  } catch (e) {
    if (/** @type {any} */ (e).code === "ENOENT") return new Set();
    throw e;
  }
}

/**
 * Mark HASH told in MAIN's checkout.
 * @param {string} main the main checkout @param {string} hash
 */
export function markTold(main, hash) {
  mkdirSync(join(main, ".loops"), { recursive: true });
  appendFileSync(markFile(main), `${hash}\n`);
}

/** The most commits a drift message names by sha; the doctor lists them all. */
export const MESSAGE_SHAS = 5;

/**
 * The message telling the backlog session that the frozen FILE (in the store REPO) changed:
 * the count of COMMITS, the first MESSAGE_SHAS short shas, and the doctor (CMD: the backlog
 * command) for the full list. Short however many commits there are: under messages.mjs
 * MAX_TEXT for any repo URL a config takes (RISA-1919).
 * @param {{ repo: string, file: string, commits: FrozenCommit[], cmd?: string }} opts
 */
export function driftMessage({ repo, file, commits, cmd = "risa backlog" }) {
  const n = commits.length;
  const shas = commits.slice(0, MESSAGE_SHAS).map((c) => c.sha.slice(0, 7));
  const named = n
    ? `: ${n} store commit${n === 1 ? "" : "s"} (${shas.join(", ")}${n > shas.length ? ", …" : ""})`
    : "";
  return `backlog: the frozen git copy of ${repo} ${file} changed after the move (an older release wrote it)${named}; see ${cmd} doctor, apply it to the hub by hand, then ${cmd} to-hub --refreeze`;
}
