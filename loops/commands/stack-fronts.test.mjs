// ./stack.sh, ./gc.sh, ./reclaim.sh and new.sh's slot when a front fails (rewrite-workshop-20): a front's
// failure is never read as its answer. A word that throws, or ends well without its whole answer, ends the
// script: no hook that changes anything runs, nothing is leased, released or removed, and --if-up never reads
// a crash as "no stack". Each front is broken in the fixture's copy, a word at a time.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(2 * BASE.testTimeout) });

describe("stack.sh, gc.sh, reclaim.sh and a start's slot, a front failing", () => {
  const compileCache = useCompileCache();
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);
  const sh = (
    /** @type {string} */ script,
    /** @type {string[]} */ args,
    /** @type {Record<string, string>} */ more = {},
  ) => runNewSh(repo, { ...env, ...more }, args, `loops/commands/${script}`);
  /** The fixture's copy of FILE as CHANGE makes it, for RUN; then as it was. @template T @param {string} file @param {(text: string) => string} change @param {() => T} run */
  const broken = (file, change, run) => {
    const path = join(repo, "loops/commands", file);
    const was = readFileSync(path, "utf8");
    expect(change(was)).not.toBe(was);
    writeFileSync(path, change(was));
    try {
      return run();
    } finally {
      writeFileSync(path, was);
    }
  };
  /** WORD throws; every other word as it is. */
  const thrown = (/** @type {string} */ word) => (/** @type {string} */ text) =>
    text.replace(
      /^(#!.*\n)?/,
      `$1if (process.argv[2] === ${JSON.stringify(word)}) throw new Error("broken on purpose");\n`,
    );
  /** WORD ends well having written SAYS on its answer's descriptor. */
  const saying = (/** @type {string} */ word, /** @type {string} */ says) => (/** @type {string} */ text) =>
    text.replace(
      /^(#!.*\n)?/,
      `$1if (process.argv[2] === ${JSON.stringify(word)}) { (await import("node:fs")).writeSync(3, ${JSON.stringify(says)}); process.exit(0); }\n`,
    );
  /** WORD ends as CODE has it: Node's own exit for a module that never settles (13), a signal. */
  const dying = (/** @type {string} */ word, /** @type {string} */ code) => (/** @type {string} */ text) =>
    text.replace(/^(#!.*\n)?/, `$1if (process.argv[2] === ${JSON.stringify(word)}) { ${code} }\n`);
  const calls = () => {
    const log = join(root, "stack-state/calls");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  /** The hook's calls that change anything. */
  const acts = () => calls().filter((c) => /^stack (up|down|reset|leftovers remove)\b/.test(c));
  const leases = () =>
    existsSync(tree(".slots"))
      ? readdirSync(tree(".slots")).map(
          (n) => `${n}:${readFileSync(tree(`.slots/${n}/name`), "utf8").trim()}`,
        )
      : [];
  /** A stack's facts in worktree NAME on SLOT, leased by it. */
  const stacked = (/** @type {string} */ name, /** @type {string} */ slot) => {
    writeFileSync(tree(`${name}/.sample-stack`), `slot=${slot}\nproject=sample-loop${slot}\nweb_port=6173\n`);
    mkdirSync(tree(`.slots/${slot}`), { recursive: true });
    writeFileSync(tree(`.slots/${slot}/name`), `${name}\n`);
  };

  beforeAll(() => {
    root = tempDir("stack-fronts-");
    repo = join(root, "repo");
    for (const dir of ["home", "tmp"]) mkdirSync(join(root, dir));
    env = newShEnv(root, {
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      RISA_MAIN: repo,
      RISA_MACHINE_CONFIG: "",
      ...compileCache(root),
    });
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
    // own has a stack on its own slot; bare has none; t-1 is a slice merged into its topic, which landed.
    for (const name of ["own", "bare", "t"])
      git(repo, "worktree", "add", "-q", "-b", `prd/${name}`, tree(name), "dev");
    git(repo, "worktree", "add", "-q", "-b", "slice/t/1", tree("t-1"), "prd/t");
    writeFileSync(tree("t-1/one.txt"), "x\n");
    git(tree("t-1"), "add", "one.txt");
    git(tree("t-1"), "commit", "-q", "-m", "feat: one");
    git(tree("t"), "merge", "-q", "--no-ff", "-m", "merge: 1", "slice/t/1");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge: t", "prd/t");
    stacked("own", "3");
    mkdirSync(tree("bare/node_modules/.vite"), { recursive: true });
    mkdirSync(join(root, "stack-state"), { recursive: true });
    writeFileSync(join(root, "stack-state/leftovers"), "volume=old_data 10 dangling\n");
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => writeFileSync(join(root, "stack-state/calls"), ""));

  /** As it was laid: own's stack and lease, the slice, the cache and the leftover, and no hook that changes anything run. */
  const untouched = () => {
    expect(acts()).toEqual([]);
    expect(leases()).toEqual(["3:own"]);
    expect(existsSync(tree("own/.sample-stack"))).toBe(true);
    expect(existsSync(tree("t-1"))).toBe(true);
    expect(existsSync(tree("bare/node_modules/.vite"))).toBe(true);
  };

  it.for([
    ["first", "stack.sh", ["down", "own"]],
    ["first", "stack.sh", ["down", "own", "--if-up"]],
    ["first", "stack.sh", ["down", "bare", "--if-up"]],
    ["first", "stack.sh", ["up", "bare"]],
    ["first", "stack.sh", ["status", "own"]],
    ["up", "stack.sh", ["up", "bare"]],
    ["gc", "gc.sh", ["--yes"]],
    ["reclaim", "reclaim.sh", ["--yes"]],
  ])("%s throwing ends %s %j with nothing done", ([word, script, args]) => {
    const r = broken("stack-front.ts", thrown(/** @type {string} */ (word)), () =>
      sh(/** @type {string} */ (script), /** @type {string[]} */ (args)),
    );
    expect(r.status, r.out).toBe(1);
    expect(r.err).toContain("broken on purpose");
    untouched();
  });

  // A front's own crash is never an answer, whatever its exit: Node's 13, or a signal's.
  it.for(
    [
      ["stack-front.ts", "first", "stack.sh", ["down", "own", "--if-up"]],
      ["stack-front.ts", "first", "stack.sh", ["down", "bare", "--if-up"]],
      ["stack-front.ts", "first", "stack.sh", ["reset"]],
      ["stack-front.ts", "up", "stack.sh", ["up", "bare"]],
      ["stack-front.ts", "gc", "gc.sh", ["--yes"]],
      ["stack-front.ts", "reclaim", "reclaim.sh", ["--yes"]],
      ["slot-front.ts", "free", "new.sh", ["--stack", "prd", "kit"]],
    ].flatMap((row) => [
      [...row, "process.exit(13);", 13],
      [...row, 'process.kill(process.pid, "SIGKILL");', 137],
    ]),
  )("%s %s ending by itself ends %s %j with nothing done (%s)", ([file, word, script, args, code, exit]) => {
    const change = dying(/** @type {string} */ (word), /** @type {string} */ (code));
    const r = broken(/** @type {string} */ (file), change, () =>
      sh(/** @type {string} */ (script), /** @type {string[]} */ (args), { RISA_MAX_PRDS: "40" }),
    );
    // new.sh says the front's exit in its own line and ends with 1; the others end with the front's.
    expect(r.status, r.out).toBe(script === "new.sh" ? 1 : exit);
    if (script === "new.sh") expect(r.err).toContain(`slot-front.ts free kit: failed (exit ${exit})`);
    expect(r.out).not.toMatch(/Stack (up|down|reset) for|Cleaned up|Freed /);
    expect(existsSync(tree("kit"))).toBe(false);
    untouched();
  });

  it.for([
    ["first", "", "stack.sh", ["down", "own", "--if-up"], "stack"],
    ["first", "name=own\ndir=x\nbranch=prd/own\ndo=down\n", "stack.sh", ["down", "own"], "stack"],
    ["first", "name=own\ndir=x\nbranch=prd/own\ndo=reset\nproj=p\n", "stack.sh", ["reset"], "stack"],
    ["up", "slot=7\n", "stack.sh", ["up", "bare"], "stack"],
    ["gc", "remove=t-1\ndown=own\n", "gc.sh", ["--yes"], "gc"],
    ["reclaim", "kind=worktree\ntarget=t-1\nkb=1\nwhy=x\n", "reclaim.sh", ["--yes"], "reclaim"],
  ])(
    "%s ending well with %j and no more is not its answer: %s %j does nothing",
    ([word, says, script, args, who]) => {
      const change = saying(/** @type {string} */ (word), /** @type {string} */ (says));
      const r = broken("stack-front.ts", change, () =>
        sh(/** @type {string} */ (script), /** @type {string[]} */ (args)),
      );
      expect(r.status, r.out).toBe(1);
      expect(r.err).toContain(
        `${who}: stack-front.ts ${word} ended without its whole answer; nothing was done`,
      );
      untouched();
    },
  );

  it("the word after the down hook throwing ends stack down non-zero: the stack is down, its lease not given back unseen", () => {
    git(repo, "worktree", "add", "-q", "-b", "prd/gone", tree("gone"), "dev");
    stacked("gone", "4");
    const r = broken("stack-front.ts", thrown("downed"), () => sh("stack.sh", ["down", "gone"]));
    expect(r.status, r.out).toBe(1);
    expect(r.out).not.toContain("Stack down for gone");
    expect(acts()).toEqual(["stack down gone --base dev"]);
    expect(leases()).toEqual(["3:own", "4:gone"]);
    // The front whole again, down finishes it.
    expect(sh("stack.sh", ["down", "gone"]).status).toBe(0);
    expect(leases()).toEqual(["3:own"]);
  });

  it("a stack that won't come up, its slot's release failing: stack up says the front, never that the slot is back", () => {
    const r = broken("slot-front.ts", thrown("release"), () =>
      sh("stack.sh", ["up", "bare"], { SAMPLE_STACK_FAIL: "up:bare" }),
    );
    expect(r.status, r.out).toBe(1);
    expect(r.err).toContain("slot-front.ts release bare: failed (exit 1)");
    expect(r.err).not.toContain("stack up failed for bare");
    expect(sh("stack.sh", ["down", "bare"]).status).toBe(0);
    expect(leases()).toEqual(["3:own"]);
  });

  it.for([
    ["throwing", thrown("free"), "slot-front.ts free kit: failed (exit 1)"],
    ["ending well with no slot told", saying("free", ""), "slot-front.ts free kit: failed (exit 0)"],
  ])("a start's slot word %s makes nothing: no worktree, no branch, no lease", ([, change, line]) => {
    const r = broken("slot-front.ts", /** @type {(text: string) => string} */ (change), () =>
      sh("new.sh", ["--stack", "prd", "kit"], { RISA_MAX_PRDS: "40" }),
    );
    expect(r.status, r.out).toBe(1);
    expect(r.err).toContain(/** @type {string} */ (line));
    expect(existsSync(tree("kit"))).toBe(false);
    expect(git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/").split("\n")).not.toContain(
      "prd/kit",
    );
    untouched();
  });

  it("up with nowhere to tell its slot gives the lease back", () => {
    const front = join(repo, "loops/commands/stack-front.ts");
    // prettier-ignore
    const asked = ["up", "--loops", tree(""), "--name", "bare", "--dir", tree("bare"), "--prd-cmd", "risa", "--hooks", "stackStatus"];
    const r = runGroup("bash", ["-c", '"$@" 3>&-', "_", process.execPath, front, ...asked], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("stack-front.ts up failed");
    untouched();
  });

  // stack.sh sets no trap (it had none before the cut): a TERM ends it where it stands. Under Node are only
  // the status read and the slot probe, before the lease; a front left behind by its script finds nobody to
  // tell its slot to, and gives it back. The stackUp hook is the script's own call, never reached.
  it("TERM to stack up while the slot is probed: no lease, no stackUp call, no process left", async () => {
    const config = /** @type {string} */ (env.RISA_CONFIG);
    const was = readFileSync(config, "utf8");
    const raw = JSON.parse(was);
    const probing = join(root, "stack-state/probing");
    const slow = join(root, "slow-status.sh");
    writeFileSync(
      slow,
      `if [[ " $* " == *" --probe "* ]]; then : > "$SAMPLE_STACK_STATE/probing"; sleep 1; fi\nexec ${raw.hooks.stackStatus} "$@"\n`,
    );
    raw.hooks.stackStatus = `bash '${slow}'`;
    writeFileSync(config, JSON.stringify(raw));
    try {
      const child = spawnGroup("bash", [join(repo, "loops/commands/stack.sh"), "up", "bare"], {
        cwd: repo,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const ended = new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
      await vi.waitFor(() => expect(existsSync(probing)).toBe(true), { timeout: scaledWait(30_000) });
      const ps = () => runGroup("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n");
      // The script alone, as `kill <pid>` reaches it: the pid of the bash that runs stack.sh.
      const script = ps().find(
        (l) => l.includes(`${repo}/loops/commands/stack.sh up bare`) && !l.includes("risa-test-group"),
      );
      expect(script).toBeTruthy();
      process.kill(Number(/** @type {string} */ (script).trim().split(/\s+/)[0]), "SIGTERM");
      expect(await ended).not.toBe(0);
      await vi.waitFor(() => expect(ps().filter((l) => l.includes(`${repo}/loops`))).toEqual([]), {
        timeout: scaledWait(20_000),
      });
    } finally {
      writeFileSync(config, was);
    }
    untouched();
  });

  // A git read that fails is never "merged" or "not held" (gc and reclaim remove on those words): a worktree
  // whose .git is broken has no branch, so it is no slice; a slice whose PRD branch is gone isn't merged; a
  // trunk that can't be read is a wave not landed; an origin that can't be read is a run unknown. One read
  // fails the other way, as the shell's did: a `git status` that fails reads as no change (dirtyOf), which
  // frees nothing by itself, since only a merged slice goes and rm.sh checks the worktree again.
  it("a git read that fails never makes a worktree one to remove", () => {
    git(repo, "worktree", "add", "-q", "-b", "prd/torn", tree("torn"), "dev");
    writeFileSync(tree("torn/.git"), "gitdir: /no/such/place\n");
    git(repo, "branch", "-q", "v-base", "dev");
    git(repo, "worktree", "add", "-q", "-b", "slice/v/1", tree("v-1"), "v-base");
    const front = join(repo, "loops/commands/stack-front.ts");
    const gcWith = (/** @type {string} */ trunk) =>
      runGroup(
        "bash",
        // prettier-ignore
        ["-c", '"$@" 3>&1 >&2', "_", process.execPath, front, "gc", "--loops", tree(""), "--trunk", trunk, "--limit", "86400", "--", ...["own", "bare", "t", "t-1", "torn", "v-1"].map(tree)],
        { cwd: repo, env, encoding: "utf8" },
      );
    try {
      // Neither is read as merged: a merged one has a line, to go or to stay. t-1, merged and landed, stays here
      // too: the reader of its topic's runs (ci/outstanding.mjs) isn't in this copy, and a reader that fails is no answer.
      const listed = sh("gc.sh", ["--list"]);
      expect(listed.status, listed.err).toBe(0);
      expect(listed.out).toContain(
        "keep        t-1 (merged, but GitHub can't be read, so its wave's run is unknown)",
      );
      expect(listed.out).not.toMatch(/torn|v-1/);
      const reclaimed = sh("reclaim.sh", ["--list"]);
      expect(reclaimed.status, reclaimed.err).toBe(0);
      expect(reclaimed.out).toContain("t-1: merged, but GitHub can't be read, so its wave's run is unknown");
      expect(reclaimed.out).not.toMatch(/torn|v-1/);
      // The trunk unread: the slice's wave hasn't landed, and it is told to stay.
      const unlanded = gcWith("no-such-trunk");
      expect([unlanded.status, unlanded.stdout]).toEqual([0, "checked=1\n"]);
      expect(unlanded.stderr).toContain("keep        t-1 (merged, but its wave hasn't landed)");
      expect(unlanded.stderr).not.toMatch(/torn|v-1/);
    } finally {
      runGroup("git", ["-C", repo, "worktree", "remove", "--force", tree("v-1")]);
      runGroup("rm", ["-rf", tree("torn")]);
      runGroup("git", ["-C", repo, "worktree", "prune"]);
    }
    untouched();
  });

  // Held, today's answer kept (RISA-3205): a stack hook runs from the main checkout, so one only a worktree's
  // own branch has isn't found there.
  it("asks the stack hook from the main checkout, whichever worktree the word is run in", () => {
    const config = /** @type {string} */ (env.RISA_CONFIG);
    const was = readFileSync(config, "utf8");
    const raw = JSON.parse(was);
    raw.hooks.stackStatus = `bash -c 'pwd > "$SAMPLE_STACK_STATE/asked-from"' _`;
    writeFileSync(config, JSON.stringify(raw));
    try {
      const r = runGroup("bash", [join(repo, "loops/commands/stack.sh"), "reset"], {
        cwd: tree("bare"),
        env,
        encoding: "utf8",
      });
      expect([r.status, r.stderr]).toEqual([1, "stack reset: bare has no stack\n"]);
    } finally {
      writeFileSync(config, was);
    }
    expect(readFileSync(join(root, "stack-state/asked-from"), "utf8").trim()).toBe(realpathSync(repo));
    untouched();
  });

  it("a start's slot refused ends it with 1 and the front's line, nothing made", () => {
    const r = sh("new.sh", ["--slot", "3", "--stack", "prd", "kit"], { RISA_MAX_PRDS: "40" });
    expect([r.status, r.err.trim().split("\n").at(-1)]).toEqual([1, "slot 3 is taken (pnpm prd status)"]);
    expect(existsSync(tree("kit"))).toBe(false);
    untouched();
  });
});
