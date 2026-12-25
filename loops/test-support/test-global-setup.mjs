// The Vitest global setup (vitest.config.mjs's globalSetup): it runs once, before any
// test file, and stops the whole run with machine.ts's one line on a git under
// GIT_FLOOR, so no fixture's `git init -b` ever falls back on an older git's ways.
// It also moves the run's temp files under one `risa-tests.noindex` folder in the OS
// temp folder: Spotlight skips a folder named `*.noindex`, so the thousands of fixture
// repos a run makes are not indexed and rescanned (RISA-1300). Vitest starts its workers
// after this runs, and they and the scripts they spawn inherit its TMPDIR, so their
// `os.tmpdir()`, `mktemp` and `${TMPDIR:-/tmp}` all land under it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitFloorLine } from "../config/machine.ts";
import { localTestPgUrl, pgClient } from "./test-db.mjs";
import { scaledWait } from "./test-limits.mjs";
import { dropCallerRepoVars, dropRealClis } from "./test-env.mjs";

/** The folder every test run's temp files go under, in the OS temp folder. */
export const NOINDEX_TEMP = "risa-tests.noindex";

/**
 * Throws the one line when the git on ENV's PATH is under the floor; returns otherwise.
 * @param {Record<string, string | undefined>} [env]
 */
export function checkGit(env = process.env) {
  const line = gitFloorLine(env);
  if (line) throw new Error(line);
}

/**
 * Makes `<base>/risa-tests.noindex` and points ENV's TMPDIR and RISA_TEST_TEMP at it; a BASE already
 * named so is kept, not nested. Returns the folder.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [base] the temp folder at start
 */
export function noindexTemp(env = process.env, base = tmpdir()) {
  const dir = basename(base) === NOINDEX_TEMP ? base : join(base, NOINDEX_TEMP);
  mkdirSync(dir, { recursive: true });
  env.TMPDIR = dir;
  // session.sh's session temp folders (RISA-2522) too, never the machine's ~/.risa/tmp; the
  // run's own temp dir stays named (RISA_TEST_TEMP) for record.ts liveDirRefusal, since a
  // stub claude under a test session gets a TMPDIR of its own.
  env.RISA_TMP_ROOT = join(dir, "risa-session-tmp");
  env.RISA_TEST_TEMP = dir;
  return dir;
}

export default async function setup() {
  // No git repository, job or check variable reaches a worker or anything the setup runs:
  // under `git bisect run` or a hook, a fixture's git would write the caller's repo
  // (RISA-3564), and under a check, a fixture's lease take beats into its lease-wait (RISA-3610).
  dropCallerRepoVars(process.env);
  checkGit();
  const temp = noindexTemp();
  // No real claude or codex on the workers' PATH and no inherited RISA_CLAUDE_BIN: a test
  // that spawns one unstubbed fails here as in CI, which has none (RISA-4106). Named as
  // test-temp.mjs's tempDir names its dirs, so a killed run's is swept.
  const shadow = mkdtempSync(join(temp, `real-clis-rt${process.pid}-`));
  dropRealClis(process.env, shadow);
  // The run's PGlite dumps (store/hub-db.ts connect's `cache`, RISA-4398): built once per run,
  // swept with the run's temp folders if it is killed.
  const pgliteCache = mkdtempSync(join(temp, `pglite-cache-rt${process.pid}-`));
  process.env.RISA_PGLITE_CACHE = pgliteCache;
  // A worker's wait on another's build of a dump, scaled for the load at the run's start (RISA-4424).
  process.env.RISA_PGLITE_CACHE_WAIT_MS = String(scaledWait(120_000));
  // The real-Postgres tests' server: this worktree's database on Risa's test Postgres
  // (test-db.mjs) when it runs and RISA_TEST_PG_URL is unset; the workers inherit it. The connect's
  // wait is scaled for the load (RISA-5250): past it the real-Postgres tests would skip unsaid.
  const url = await localTestPgUrl({
    root: fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, ""),
    client: (at) => pgClient(at, Math.ceil(scaledWait(3_000) / 1000)),
  });
  if (url) process.env.RISA_TEST_PG_URL = url;
  return () => {
    rmSync(shadow, { recursive: true, force: true });
    rmSync(pgliteCache, { recursive: true, force: true });
  };
}
