// lib.sh's with_typegen_lock (RISA-1328): the project's typegen runs once at a time in
// one worktree, so a serve beside a landing's unsynced typecheck doesn't run two at once
// (react-router's typegen dies ENOTEMPTY then). On a sample repo in the OS temp dir with
// a worktree of its own, its own machine config, HOME and cache; the typegen is a stub
// that fails when another runs beside it.
// Tests ./shared/lib.sh
import { execFileSync, spawnSync } from "node:child_process";
import { lineWith } from "./test-support/line-with.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "./test-support/test-temp.mjs";

const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, TRUNK: _t, ...env } = process.env;

// Every wait, in the stub and the releaser, waits on the event it stands for, bounded
// (RISA-1444): WAIT seconds, a minute scaled for the machine's load (scaledWait), as
// GEN_TICKS tenths of a second. One that runs out says which event never came (a "ran
// out: …" line in the log) and fails the run with 8, never going on as if it had: a
// holder that went on after a fixed 30 s once dropped the lock before a loaded CI's
// second run had reached it, which then never waited (RISA-1430's "Target cannot be
// null"). Each run's group may take three waits and some, as a bound only.
const WAIT = Math.ceil(scaledWait(60_000) / 1000);
const LIMIT = 3 * WAIT + 30;

// The stub, timed by markers, not sleeps (CI's timing is anyone's). It first waits (a
// barrier): under the lock, until a run has said it waits for the lock (the "waiting"
// line in $GEN_DIR/err, where each run's stderr goes), so the holder keeps the lock until
// the other run is truly blocked on it; with GEN_HOLD (the bare runs), until both are in
// the stub itself (an in.* file each). Then it makes a busy folder in $GEN_DIR, failing
// when it is there. With GEN_HOLD it keeps the folder until the other run has hit it (an
// overlap line), so without the lock the overlap always happens. A line in the log per
// run.
//
// The locked barrier waits on the waiting line (RISA-1430, reopened): on a started.*
// marker, made before lib.sh is sourced, the first run could pass it, run and drop the
// lock while a loaded CI's second run was still loading lib.sh, which then took a free
// lock and never said it waited. The bare barrier is the stub's own for the same reason:
// on started.* alone one run could take the folder while the other was still loading
// lib.sh. The folder is in $GEN_DIR, not the run's working directory, so both runs make
// the same one whatever lib.sh leaves them in.
//
// The busy marker is a file made with noclobber (bash's own O_EXCL open), not a folder
// made with mkdir: on CI's ubuntu-26.04 the mkdir command (Rust coreutils) isn't
// exclusive, and both bare runs "made" one folder at once, each held it, never saw an
// overlap and ran out (RISA-1430; the lock had the same fault, see the shim test). The
// hold waits for an "overlap" line, whole, so another run's "ran out: the overlap" isn't
// taken for it.
const STUB =
  "t=${GEN_TICKS:-600}; i=0; " +
  'if [ -n "$GEN_HOLD" ]; then touch "$GEN_DIR/in.$$"; ' +
  'while [ "$(ls "$GEN_DIR" | grep -c "^in\\.")" -lt 2 ]; do ' +
  '[ $i -lt $t ] || { echo "ran out: both in the stub" >> "$GEN_LOG"; exit 8; }; sleep 0.1; i=$((i+1)); done; ' +
  'else while ! grep -q waiting "$GEN_DIR/err" 2>/dev/null; do ' +
  '[ $i -lt $t ] || { echo "ran out: a waiting line" >> "$GEN_LOG"; exit 8; }; sleep 0.1; i=$((i+1)); done; fi; ' +
  '(set -C; : > "$GEN_DIR/busy") 2>/dev/null || { echo overlap >> "$GEN_LOG"; exit 9; }; ' +
  'i=0; while [ -n "$GEN_HOLD" ] && ! grep -qx overlap "$GEN_LOG"; do ' +
  '[ $i -lt $t ] || { echo "ran out: the overlap" >> "$GEN_LOG"; rm -f "$GEN_DIR/busy"; exit 8; }; ' +
  "sleep 0.1; i=$((i+1)); done; " +
  'rm -f "$GEN_DIR/busy"; echo ran >> "$GEN_LOG"';

/** The mkdir command's own path, for the shim to call. */
const MKDIR = execFileSync("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).trim();

/** A mkdir like ubuntu-26.04's when two run at once: one that "makes" a folder already
 * there (the create fails, the folder is there, it calls that made), in DIR/bin; that
 * folder, for PATH. */
function nonExclusiveMkdir(/** @type {string} */ dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "mkdir"),
    `#!/bin/sh\nfor a; do last=$a; done\n"${MKDIR}" "$@" 2>/dev/null || [ -d "$last" ]\n`,
  );
  chmodSync(join(bin, "mkdir"), 0o755);
  return bin;
}

// The file's one sample repo, its typegen the stub, with a worktree at .loops/w: built once, as a
// run leaves nothing in it but its lock, which fixture() clears.
/** @type {{ main: string, wt: string, machine: string, lock: string }} */
let repo;
beforeAll(() => {
  const tmp = realpathSync(tempDir("typegen-lock-repo-"));
  const main = join(tmp, "repo");
  const config = makeRepo(main);
  config.commands.typegen = STUB;
  writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
  const git = (/** @type {string[]} */ ...a) => execFileSync("git", ["-C", main, ...a], { stdio: "pipe" });
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--no-verify",
    "-am",
    "chore: stub typegen",
  );
  const wt = join(main, ".loops", "w");
  git("worktree", "add", "-q", "-b", "w", wt);
  const machine = join(tmp, "machine.json");
  const lock = join(main, ".git", "worktrees", "w", `${config.name}-typegen.lock`);
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  repo = { main, wt, machine, lock };
});
afterAll(() => removeTemp(dirname(repo.main)));

/** The repo with no lock left in it, and a case's own log, markers and environment. */
function fixture() {
  const { main, wt, machine, lock } = repo;
  for (const d of [lock, `${lock}.takeover`]) rmSync(d, { recursive: true, force: true });
  const tmp = realpathSync(testTempDir("typegen-lock-"));
  for (const d of ["home", "cache"]) mkdirSync(join(tmp, d));
  const log = join(tmp, "gen.log");
  writeFileSync(log, "");
  const gen = join(tmp, "gen");
  mkdirSync(gen);
  const runEnv = {
    ...env,
    HOME: join(tmp, "home"),
    TMPDIR: join(tmp, "cache"),
    RISA_MACHINE_CONFIG: machine,
    GEN_LOG: log,
    GEN_DIR: gen,
    GEN_TICKS: String(WAIT * 10),
  };
  return { tmp, main, wt, log, lock, gen, runEnv };
}

/** One typegen under the lock (bare: without it), from the worktree, as a bash line; its
 * stderr goes to $GEN_DIR/err (the stub's barrier reads it). Each run first notes its pid and the lock it would take
 * in $GEN_DIR/trace, for a failure's message. */
const oneRun = (/** @type {string} */ main, bare = false) =>
  `bash -c 'source "${main}/loops/shared/lib.sh" && ` +
  `echo "$BASHPID $(git rev-parse --absolute-git-dir)/$project_name-typegen.lock" >> "$GEN_DIR/trace" && ` +
  `${bare ? "" : 'with_typegen_lock "$PWD" '}run_project typegen' 2>> "$GEN_DIR/err"`;

/** FILE's text, or nothing when it isn't there. */
const textOf = (/** @type {string} */ file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

/** What the runs wrote to stderr. */
const errOf = (/** @type {string} */ gen) => textOf(join(gen, "err"));

/** Everything a failure needs: the runs' stderr, the log, the trace and the markers. */
const factsOf = (/** @type {string} */ gen, /** @type {string} */ log) =>
  `stderr:\n${errOf(gen)}\nlog:\n${textOf(log)}\ntrace:\n${textOf(join(gen, "trace"))}\n` +
  `in ${gen}: ${existsSync(gen) ? readdirSync(gen).join(" ") : "(gone)"}`;

describe("with_typegen_lock", () => {
  /** Two locked typegens started at once; with SHIM, under a mkdir that isn't exclusive. */
  function oneAfterTheOther(shim = false) {
    const { tmp, main, wt, log, lock, gen, runEnv } = fixture();
    const env = shim ? { ...runEnv, PATH: `${nonExclusiveMkdir(tmp)}:${runEnv.PATH}` } : runEnv;
    const r = runGroup(
      "bash",
      ["-c", `${oneRun(main)} & a=$!; ${oneRun(main)} & b=$!; wait $a; ra=$?; wait $b; echo "$ra $?"`],
      { cwd: wt, encoding: "utf8", env, limit: LIMIT },
    );
    const facts = factsOf(gen, log);
    expect(r.stdout.trim(), facts).toBe("0 0");
    expect(readFileSync(log, "utf8"), facts).toBe("ran\nran\n");
    // The second says it waits, once.
    expect(errOf(gen).match(/waiting for the typegen\b/g) ?? [], facts).toHaveLength(1);
    expect(existsSync(lock), facts).toBe(false);
  }

  it("runs two typegens started at once in one worktree one after the other", () => oneAfterTheOther());

  // CI's ubuntu-26.04 mkdir let both runs take the lock at once (RISA-1430); the shim
  // makes every second mkdir of one folder "succeed": the old lock mostly let both in here.
  it("still runs them one after the other where the mkdir command isn't exclusive", () =>
    oneAfterTheOther(true));

  it("without the lock the stub fails on the overlap (the fault it guards)", () => {
    const { main, wt, log, gen, runEnv } = fixture();
    const r = runGroup("bash", ["-c", `${oneRun(main, true)} & ${oneRun(main, true)} & wait`], {
      cwd: wt,
      encoding: "utf8",
      env: { ...runEnv, GEN_HOLD: "1" },
      limit: LIMIT,
    });
    const facts = factsOf(gen, log);
    expect(r.status, facts).toBe(0);
    // The one that found the folder taken says so, then the holder runs.
    expect(readFileSync(log, "utf8"), facts).toBe("overlap\nran\n");
  });

  it("takes over a lock left by a dead pid", () => {
    const { main, wt, log, lock, gen, runEnv } = fixture();
    const gone = spawnSync("true").pid;
    mkdirSync(lock);
    writeFileSync(join(lock, "holder"), `${gone}\nMon Jan  1 00:00:00 2001\n`);
    // Its own waiting line is what lets the stub's barrier by.
    const r = runGroup("bash", ["-c", oneRun(main)], {
      cwd: wt,
      encoding: "utf8",
      env: runEnv,
      limit: LIMIT,
    });
    const facts = factsOf(gen, log);
    expect(r.status, facts).toBe(0);
    expect(errOf(gen), facts).toContain(`(pid ${gone};`);
    expect(readFileSync(log, "utf8"), facts).toBe("ran\n");
    expect(existsSync(lock), facts).toBe(false);
  });

  it("waits on a live holder's lock, however old", () => {
    const { main, wt, log, lock, gen, runEnv } = fixture();
    // This test's own process holds it; the releaser frees it once the run says it
    // waits (noting "early" when the typegen ran before that), or once its wait runs out
    // (noting that), so the run never hangs on it.
    mkdirSync(lock);
    const started = execFileSync("ps", ["-p", String(process.pid), "-o", "lstart="], {
      encoding: "utf8",
    }).trim();
    writeFileSync(join(lock, "holder"), `${process.pid}\n${started.replace(/\s+/g, " ")}\n`);
    const r = runGroup(
      "bash",
      [
        "-c",
        `err="${gen}/err"; : > "$err"; ` +
          `(i=0; until grep -q waiting "$err"; do ` +
          `[ $i -lt ${WAIT * 10} ] || { echo "ran out: a waiting line" >> "${log}"; break; }; ` +
          `sleep 0.1; i=$((i+1)); done; ` +
          `[ -s "${log}" ] && echo early >> "${log}"; rm -rf "${lock}") & ${oneRun(main)} 2>> "$err"; wait`,
      ],
      { cwd: wt, encoding: "utf8", env: runEnv, limit: LIMIT },
    );
    const facts = factsOf(gen, log);
    expect(r.status, facts).toBe(0);
    expect(readFileSync(log, "utf8"), facts).toBe("ran\n");
    expect(errOf(gen), facts).toContain(`(pid ${process.pid};`);
  });

  it("waits quietly on a lock whose holder file isn't written yet", () => {
    const { main, wt, log, lock, gen, runEnv } = fixture();
    // The lock folder is there with no holder; the releaser drops it once the run says
    // it waits, so the run takes it free and runs.
    mkdirSync(lock);
    const r = runGroup(
      "bash",
      [
        "-c",
        `err="${gen}/err"; : > "$err"; ` +
          `(i=0; until grep -q waiting "$err"; do ` +
          `[ $i -lt ${WAIT * 10} ] || { echo "ran out: a waiting line" >> "${log}"; break; }; ` +
          `sleep 0.1; i=$((i+1)); done; rm -rf "${lock}") & ${oneRun(main)}; wait`,
      ],
      { cwd: wt, encoding: "utf8", env: runEnv, limit: LIMIT },
    );
    const facts = factsOf(gen, log);
    expect(r.status, facts).toBe(0);
    expect(errOf(gen), facts).not.toContain("No such file or directory");
    expect(errOf(gen), facts).toEqual(lineWith(/\bholder\b.*\bnot recorded\b/));
    expect(errOf(gen), facts).not.toContain("pid ;");
    expect(readFileSync(log, "utf8"), facts).toBe("ran\n");
  });

  // The guard a dead lock is taken over under. Its owner file is a minute old, so it looks a
  // crashed taker's by age.
  const gonePid = () => runGroup("bash", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
  /** The guard's bash LINE on a dead lock guarded by OWNER's old guard; what it printed. */
  function onOldGuard(/** @type {string} */ owner, /** @type {string} */ line) {
    const { main, wt, lock, runEnv } = fixture();
    const guard = `${lock}.takeover`;
    for (const d of [lock, guard]) mkdirSync(d);
    writeFileSync(join(lock, "holder"), `${gonePid()}\nMon Jan  1 00:00:00 2001\n`);
    writeFileSync(join(guard, owner), "");
    const old = Date.now() / 1000 - 60;
    for (const p of [join(guard, owner), guard]) utimesSync(p, old, old);
    const r = runGroup("bash", ["-c", `source "${main}/loops/shared/lib.sh"; ${line}`], {
      cwd: wt,
      encoding: "utf8",
      env: { ...runEnv, LOCK: lock, GUARD: guard },
      limit: LIMIT,
    });
    return { out: r.stdout.trim(), left: existsSync(guard) ? readdirSync(guard) : [] };
  }

  it("leaves a live taker's guard standing, however old it looks (RISA-1286)", () => {
    const owner = `owner.${process.pid}.live`;
    const take = '_take_dead_typegen_lock "$LOCK" $$ && echo taken || echo waits';
    expect(onOldGuard(owner, take)).toEqual({ out: "waits", left: [owner] });
  });

  it("judges a guard's age by the file clock, not a `date` that runs ahead of it (RISA-1210)", () => {
    const owner = `owner.${gonePid()}.gone`;
    const ahead = "date() { echo $(($(command date +%s) + 60)); }; ";
    const line = `${ahead}touch "$GUARD"/owner.*; _clear_stale_guard "$GUARD"`;
    expect(onOldGuard(owner, line)).toEqual({ out: "", left: [owner] });
  });

  it("removes a crashed taker's guard, never the fresh one another waiter made meanwhile (RISA-1211)", () => {
    const owner = `owner.${gonePid()}.gone`;
    expect(onOldGuard(owner, '_clear_stale_guard "$GUARD"')).toEqual({ out: "", left: [] });
    const race = '_typegen_lock_guard_stale() { rm -rf "$GUARD"; _take_guard "$GUARD"; }; ';
    const { out, left } = onOldGuard(owner, `${race}_clear_stale_guard "$GUARD"`);
    expect(out).toMatch(/^owner\.\d+\.\d+$/);
    expect(left).toEqual([out]);
  });
});
