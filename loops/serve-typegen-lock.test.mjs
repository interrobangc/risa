// lib.sh's with_typegen_lock (RISA-1328): the project's typegen runs once at a time in
// one worktree, so a serve beside a landing's unsynced typecheck doesn't run two at once
// (react-router's typegen dies ENOTEMPTY then). On a sample repo in the OS temp dir with
// a worktree of its own, its own machine config, HOME and cache; the typegen is a stub
// that fails when another runs beside it.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, TRUNK: _t, ...env } = process.env;

// The stub, timed by markers, not sleeps (CI's timing is anyone's): it first waits
// (a barrier) until two runs have started (a started.* file in $GEN_DIR each, made
// before the run takes the lock), then makes a busy folder, failing when it is there.
// With GEN_HOLD it keeps the folder until the other run has hit it (an overlap line),
// so that without the lock the overlap always happens. A line in the log per run; each
// wait gives up after 30 s.
const STUB =
  'i=0; while [ "$(ls "$GEN_DIR" | grep -c ^started)" -lt 2 ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; ' +
  'mkdir gen.busy 2>/dev/null || { echo overlap >> "$GEN_LOG"; exit 9; }; ' +
  'i=0; while [ -n "$GEN_HOLD" ] && ! grep -q overlap "$GEN_LOG" && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; ' +
  'rmdir gen.busy; echo ran >> "$GEN_LOG"';

/** A sample repo whose typegen is the stub, with a worktree at .loops/w; its paths. */
function fixture() {
  const tmp = realpathSync(testTempDir("typegen-lock-"));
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
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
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
  };
  const lock = join(main, ".git", "worktrees", "w", `${config.name}-typegen.lock`);
  return { main, wt, log, lock, gen, runEnv };
}

/** One typegen under the lock (bare: without it), from the worktree, as a bash line; its
 * started marker is made before the lock is taken. */
const oneRun = (/** @type {string} */ main, bare = false) =>
  `bash -c 'touch "$GEN_DIR/started.$$"; source "${main}/loops/lib.sh" && ` +
  `${bare ? "" : 'with_typegen_lock "$PWD" '}run_project typegen'`;

describe("with_typegen_lock", () => {
  it("runs two typegens started at once in one worktree one after the other", () => {
    const { main, wt, log, lock, runEnv } = fixture();
    const r = runGroup(
      "bash",
      ["-c", `${oneRun(main)} & a=$!; ${oneRun(main)} & b=$!; wait $a; ra=$?; wait $b; echo "$ra $?"`],
      { cwd: wt, encoding: "utf8", env: runEnv, limit: 60 },
    );
    expect(r.stdout.trim()).toBe("0 0");
    expect(readFileSync(log, "utf8")).toBe("ran\nran\n");
    // The second says it waits, once.
    expect(r.stderr.match(/waiting for the typegen already running in/g)).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  });

  it("without the lock the stub fails on the overlap (the fault it guards)", () => {
    const { main, wt, log, runEnv } = fixture();
    const bare = oneRun(main, true);
    const r = runGroup("bash", ["-c", `${bare} & ${bare} & wait`], {
      cwd: wt,
      encoding: "utf8",
      env: { ...runEnv, GEN_HOLD: "1" },
      limit: 60,
    });
    expect(r.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("overlap");
  });

  it("takes over a lock left by a dead pid", () => {
    const { main, wt, log, lock, gen, runEnv } = fixture();
    writeFileSync(join(gen, "started.other"), ""); // one run: the barrier's other half
    const gone = spawnSync("true").pid;
    mkdirSync(lock);
    writeFileSync(join(lock, "holder"), `${gone}\nMon Jan  1 00:00:00 2001\n`);
    const r = runGroup("bash", ["-c", oneRun(main)], { cwd: wt, encoding: "utf8", env: runEnv, limit: 60 });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`(pid ${gone};`);
    expect(readFileSync(log, "utf8")).toBe("ran\n");
    expect(existsSync(lock)).toBe(false);
  });

  it("waits on a live holder's lock, however old", () => {
    const { main, wt, log, lock, gen, runEnv } = fixture();
    writeFileSync(join(gen, "started.other"), "");
    // This test's own process holds it; the releaser frees it once the run says it
    // waits, noting "early" when the typegen ran before that.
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
          `(i=0; until grep -q waiting "$err" || [ $i -ge 300 ]; do sleep 0.1; i=$((i+1)); done; ` +
          `[ -s "${log}" ] && echo early >> "${log}"; rm -rf "${lock}") & ${oneRun(main)} 2>> "$err"; wait`,
      ],
      { cwd: wt, encoding: "utf8", env: runEnv, limit: 60 },
    );
    expect(r.status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("ran\n");
  });
});
