// landing/land.sh on an unsynced tip, the worktree's state: restored after a refusal or an
// interrupt, a merge a killed landing left, a lease, dirty or missing (test-support/land-unsynced-fixture.mjs).
// The cases run concurrently, each on its own copy of the prepared repo (RISA-3881).
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

import { loadConfig, sharedNames } from "./config/config.ts";
import { runShort, spawnGroup } from "./test-support/test-temp.mjs";
import { secs } from "./test-support/scaled-secs.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { OWN, useUnsyncedCases } from "./test-support/land-unsynced-fixture.mjs";
import { lineWith } from "./test-support/line-with.ts";

// A landing's limit: a case that lands runs near the default even on an idle machine.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

const unsynced = useUnsyncedCases();
const LAND = ["loops/landing/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t"];
const wt = (c) => join(c.repo, ".loops", "throwaway-x");
const gitDir = (c) => c.inWt("rev-parse", "--absolute-git-dir");
// The landing's merge marker, named from the case's own config: this process's config is
// the checkout's, whose marker no case ever writes.
const markerOf = (c) =>
  join(gitDir(c), sharedNames(loadConfig({ path: c.env().RISA_CONFIG }).config).unsyncedMerge);
// How a landing told to stop ends by itself: one killed at its limit leaves its marker too.
const STOPPED = { code: 143, signal: null };
const endOf = (/** @type {import("node:child_process").ChildProcess} */ child) =>
  new Promise((done) => child.on("exit", (code, signal) => done({ code, signal })));
// The landing's typecheck of the merge alone, as a landing starts it: its exits are what
// tip-gate.test.mjs's typecheckMerge reads.
const typecheck = (c, extra = {}) =>
  c.run(
    "bash",
    ["loops/landing/unsynced.sh", "typecheck", wt(c), c.inWt("rev-parse", "HEAD"), c.git("rev-parse", "dev")],
    { env: c.env(extra) },
  );
// A merge a killed landing left: its marker names a pid that isn't running.
const leftover = (c) => {
  const tip = c.inWt("rev-parse", "HEAD");
  const dev = c.git("rev-parse", "dev");
  c.inWt("merge", "--no-commit", "--no-ff", "-q", dev);
  writeFileSync(markerOf(c), `${tip} ${dev} 999999\nnever\n`);
};

describe.concurrent("landing/land.sh on an unsynced tip", () => {
  // RISA-1200: with the branch's worktree gone, the refusal names what to run from
  // the main checkout, never a command in the missing folder.
  describe("with no worktree, --local", () => {
    const branch = (c) => {
      c.git("checkout", "-qb", "prd/throwaway-x");
      c.commit({ [OWN]: "own" }, "work");
      c.git("checkout", "-q", "dev");
    };
    const refused = async (expect, c) => {
      const r = await c.run("bash", [...LAND, "--local"], { env: c.env({ RISA_UNSYNCED: "off" }) });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toEqual(lineWith("moved", "prd/throwaway-x", "RISA_UNSYNCED=off", "worktree is gone"));
      expect(r.stderr).not.toContain(".loops/throwaway-x");
      expect(existsSync(wt(c))).toBe(false);
      return r.stderr;
    };

    it("points a Markdown tail past the last landing at rm", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      branch(c);
      c.git("merge", "-q", "--no-ff", "-m", "feat(throwaway-x): land", "prd/throwaway-x");
      c.git("checkout", "-q", "prd/throwaway-x");
      c.commit({ "docs/after.md": "status" }, "docs(throwaway-x): after");
      c.git("checkout", "-q", "dev");
      c.toDev({ "web/dev.ts": "d" });
      expect(await refused(expect, c)).toEqual(
        lineWith("Markdown", new RegExp(`\`cd ${c.repo} && [^&\`]+ rm throwaway-x\``)),
      );
    });
  });

  it("restores the worktree after an interrupt", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    const hung = join(c.root, "hung");
    const child = spawnGroup("bash", [...LAND, "--no-review", "--by-user"], {
      cwd: c.repo,
      stdio: "ignore",
      env: c.env({ PNPM_HANG: hung }),
      limit: secs(120),
      onFinished: context.onTestFinished,
    });
    const gone = endOf(child);
    await expect.poll(() => existsSync(hung), { timeout: scaledWait(30_000) }).toBe(true);
    const marker = markerOf(c);
    expect(existsSync(marker)).toBe(true);
    child.kill("SIGTERM");
    expect(await gone).toEqual(STOPPED);
    await expect.poll(() => existsSync(marker), { timeout: scaledWait(5_000) }).toBe(false);
    c.atTip(expect);
  });

  // run_phase kills what a stopped phase left after 5 s, and tells it to stop twice. The last case
  // holds land.sh's own TERM back until the lease has ended, as a busy machine can (RISA-5643).
  it.for([
    [
      "TERM, to the script",
      (/** @type {import("node:child_process").ChildProcess} */ child) => child.kill("SIGTERM"),
      false,
    ],
    [
      "Ctrl-C, to every process",
      (/** @type {{ pid?: number }} */ child) => process.kill(-Number(child.pid), "SIGINT"),
      false,
    ],
    [
      "Ctrl-C, the script's own TERM late",
      (/** @type {{ pid?: number }} */ child) => process.kill(-Number(child.pid), "SIGINT"),
      true,
    ],
  ])("has the worktree back when it ends on %s, however slow git is", async ([, stop, late], context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    const hung = join(c.root, "hung");
    const real = (/** @type {string} */ name) =>
      runShort("which", [name], { encoding: "utf8" }).stdout.trim();
    const stub = (/** @type {string} */ name, /** @type {string} */ first) => {
      const file = join(c.root, "bin", name);
      writeFileSync(file, `#!/usr/bin/env bash\n${first}\nexec ${real(name)} "$@"\n`);
      chmodSync(file, 0o755);
    };
    stub("git", `[[ "$*" != *"merge --abort" ]] || sleep 20`);
    // land.sh lists a phase's processes before it sends its TERM: that waits for the lease's end,
    // then a second for the phase to have read it, and says what it saw (pgrep's 1: none left).
    const lease = `lease.sh run check .*${wt(c)}`;
    const saw = join(c.root, "lease-seen");
    if (late)
      stub(
        "pgrep",
        `if [[ $(ps -o command= -p $PPID) == *landing/land.sh* && ! -e "${saw}" ]]; then\n` +
          `  for ((n = 0, rc = 0; n < 100 && rc == 0; n++)); do\n` +
          `    ${real("pgrep")} -f '${lease}' >/dev/null 2>>"${saw}.err"; rc=$?\n` +
          `    ((rc)) || sleep 0.1\n  done\n  sleep 1; echo "$rc" > "${saw}"\nfi`,
      );
    const child = spawnGroup("bash", [...LAND, "--no-review", "--by-user"], {
      cwd: c.repo,
      stdio: "ignore",
      env: c.env({ PNPM_HANG: hung }),
      limit: secs(120),
      onFinished: context.onTestFinished,
    });
    const gone = endOf(child);
    await expect.poll(() => existsSync(hung), { timeout: scaledWait(30_000) }).toBe(true);
    const marker = markerOf(c);
    if (late) expect(runShort("pgrep", ["-f", lease]).status, "the lease, before the stop").toBe(0);
    stop(child);
    expect(await gone).toEqual(STOPPED);
    if (late) {
      expect(readFileSync(`${saw}.err`, "utf8")).toBe("");
      expect(readFileSync(saw, "utf8").trim(), "the lease, before land.sh's TERM").toBe("1");
    }
    expect(existsSync(marker)).toBe(false);
    c.atTip(expect);
  });

  // RISA-1513: the restore after the typecheck reset the worktree hard, wiping
  // edits made there while it ran.
  it("keeps an edit made in the worktree during the typecheck, and undoes the merge", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    const r = await typecheck(c, {
      PNPM_FAIL: "1",
      PNPM_ON_TYPECHECK: `echo edited > ${JSON.stringify(join(wt(c), OWN))}`,
    });
    expect(r.status, r.stderr).toBe(4);
    expect(readFileSync(join(wt(c), OWN), "utf8")).toBe("edited\n");
    expect(c.inWt("diff", "--name-only")).toBe(OWN);
    expect(c.inWt("rev-parse", "HEAD")).toBe(c.git("rev-parse", "prd/throwaway-x"));
    expect(existsSync(join(wt(c), "web/dev.ts"))).toBe(false);
    expect(existsSync(join(gitDir(c), "MERGE_HEAD"))).toBe(false);
  });

  it("lands nothing on a failing typecheck with no CI tier, and saves and names an edit to a file the merge brought", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    const r = await c.go({
      PNPM_FAIL: "1",
      PNPM_ON_TYPECHECK: `echo edited > ${JSON.stringify(join(wt(c), "web/dev.ts"))}`,
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("doesn't typecheck");
    expect(r.stderr).toContain("pnpm prd sync");
    expect(r.stdout).not.toContain("It would push");
    const said = /put back.*web\/dev\.ts.*?(\/\S+\.patch)/.exec(r.stderr);
    expect(said, r.stderr).not.toBeNull();
    expect(readFileSync(said?.[1] ?? "", "utf8")).toContain("+edited");
    c.atTip(expect);
  });

  it("aborts a leftover marked merge at the next land", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    leftover(c);
    const r = await c.go();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toEqual(lineWith("aborted", "temporary merge"));
    c.atTip(expect);
  });

  it("aborts a leftover marked merge at the next sync", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    leftover(c);
    const r = await c.syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toEqual(lineWith("aborted", "temporary merge"));
    expect(r.stdout).toEqual(lineWith("Merged", "dev", "prd/throwaway-x"));
  });

  it("the merge's typecheck stops at a held lease, an unclean worktree and a conflict, and leaves the worktree as it was", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    // No path is on both sides, so only the merge can see the conflict: a directory on
    // one side and a file on the other.
    c.started({ "loops/thing/one.sh": "1" });
    c.toDev({ "loops/thing": "a file" });
    const lease = join(c.root, "leases", "browser", "1");
    mkdirSync(lease, { recursive: true });
    writeFileSync(
      join(lease, "name"),
      `kind=browser\nworktree=throwaway-x\ncheck=x\npid=${process.pid}\ncmd=\nstarted=${Math.floor(Date.now() / 1000)}\n`,
    );
    const held = await typecheck(c);
    expect(held.status, held.stderr).toBe(5);
    expect(held.stderr).toContain("browser lease");
    c.atTip(expect);
    rmSync(lease, { recursive: true });

    const stray = join(wt(c), "stray.txt");
    writeFileSync(stray, "x");
    expect((await typecheck(c)).status).toBe(6);
    expect(readFileSync(stray, "utf8")).toBe("x");
    rmSync(stray);

    expect((await typecheck(c)).status).toBe(3);
    expect(c.steps()).toEqual([]);
    expect(existsSync(markerOf(c))).toBe(false);
    c.atTip(expect);
  });

  it("refuses a dirty worktree, and leaves a merge there that isn't the marked one alone", async (context) => {
    const { expect } = context;
    const c = unsynced(context);
    c.started();
    c.toDev({ "web/dev.ts": "d" });
    leftover(c);
    writeFileSync(markerOf(c), `${"0".repeat(40)} ${"1".repeat(40)} 999999\nnever\n`);
    writeFileSync(join(wt(c), "stray.txt"), "x");
    const r = await c.go();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toEqual(lineWith(".loops/throwaway-x", "left alone"));
    expect(r.stderr).toContain("uncommitted changes");
    expect(existsSync(join(gitDir(c), "MERGE_HEAD"))).toBe(true);
    expect(readFileSync(join(wt(c), "stray.txt"), "utf8")).toBe("x");
  });
});
