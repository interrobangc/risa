// ./stack.sh, ./gc.sh and ./reclaim.sh, the words and endings no other file runs through the scripts
// (rewrite-workshop-20: each was a run of the comparison with the release before the cut, and stays here on the
// new code alone): the name's refusals, a word it doesn't have, a hook that fails with its lease kept or given
// back, --if-up where there is a lease or a stack but not both, a config with no stack hooks, every slot taken,
// an option gc and reclaim don't have, and a gc that couldn't remove everything. One repository, in order.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv } from "../test-support/new-sh-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

vi.setConfig({ testTimeout: scaledWait(2 * BASE.testTimeout) });

describe("stack.sh, gc.sh and reclaim.sh, word by word", () => {
  const compileCache = useCompileCache();
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  /** The same, on a config that sets no stack hook. @type {Record<string, string | undefined>} */
  let hookless = {};
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);
  /** @param {string} script @param {string[]} args @param {{ env?: Record<string, string | undefined>, cwd?: string }} [at] */
  const sh = (script, args, at = {}) => {
    const r = runGroup("bash", [join(repo, "loops/commands", script), ...args], {
      cwd: at.cwd ?? repo,
      env: at.env ?? env,
      encoding: "utf8",
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const stack = (/** @type {string[]} */ args, /** @type {Parameters<typeof sh>[2]} */ at) =>
    sh("stack.sh", args, at);
  const failing = (/** @type {string} */ what) => ({ env: { ...env, SAMPLE_STACK_FAIL: what } });
  const calls = () => {
    const log = join(root, "stack-state/calls");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  };
  /** The hook's calls that change anything. */
  const acts = () => calls().filter((c) => /^stack (up|down|reset|leftovers remove)\b/.test(c));
  const leases = () =>
    existsSync(tree(".slots"))
      ? readdirSync(tree(".slots"))
          .sort((a, b) => Number(a) - Number(b))
          .map((n) => `${n}:${readFileSync(tree(`.slots/${n}/name`), "utf8").trim()}`)
      : [];
  const lease = (/** @type {string} */ slot, /** @type {string} */ name) => {
    mkdirSync(tree(`.slots/${slot}`), { recursive: true });
    writeFileSync(tree(`.slots/${slot}/name`), `${name}\n`);
  };
  /** A stack's facts in worktree NAME on SLOT. */
  const stacked = (/** @type {string} */ name, /** @type {string} */ slot) =>
    writeFileSync(tree(`${name}/.sample-stack`), `slot=${slot}\nproject=sample-loop${slot}\nweb_port=6173\n`);

  /** Slice N of TOPIC with a commit, merged into its PRD branch in that branch's worktree. */
  const merged = (/** @type {string} */ topic, /** @type {string} */ n) => {
    const name = `${topic}-${n}`;
    git(repo, "worktree", "add", "-q", "-b", `slice/${topic}/${n}`, tree(name), `prd/${topic}`);
    writeFileSync(tree(`${name}/work-${name}.txt`), "x\n");
    git(tree(name), "add", ".");
    git(tree(name), "commit", "-q", "-m", `feat: ${n}`);
    git(tree(topic), "merge", "-q", "--no-ff", "-m", `merge: ${n}`, `slice/${topic}/${n}`);
  };

  beforeAll(() => {
    root = tempDir("stack-words-");
    repo = join(root, "repo");
    for (const dir of ["home", "tmp", "stack-state", "bare-config"]) mkdirSync(join(root, dir));
    env = newShEnv(root, {
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      RISA_MAIN: repo,
      RISA_MACHINE_CONFIG: "",
      ...compileCache(root),
    });
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
    // The reader of a topic's runs, which gc asks of a merged, landed slice.
    mkdirSync(join(repo, "ci"), { recursive: true });
    for (const f of ["outstanding.mjs", "tier-data.mjs"])
      copyFileSync(join(import.meta.dirname, "../../ci", f), join(repo, "ci", f));
    const raw = JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8"));
    for (const hook of Object.keys(raw.hooks)) if (hook.startsWith("stack")) delete raw.hooks[hook];
    writeFileSync(join(root, "bare-config/risa.json"), JSON.stringify(raw));
    hookless = { ...env, RISA_CONFIG: join(root, "bare-config/risa.json") };
    // plain and fails have nothing; own a stack on its own slot; lone a stack and no lease; stale a lease and
    // no stack; lent's lease is another's; slot 1 is in use outside the tool.
    for (const name of ["plain", "fails", "own", "lone", "stale", "lent", "u"])
      git(repo, "worktree", "add", "-q", "-b", `prd/${name}`, tree(name), "dev");
    stacked("own", "3");
    lease("3", "own");
    stacked("lone", "5");
    lease("2", "stale");
    lease("4", "other");
    writeFileSync(join(root, "stack-state/busy-slots"), "1\n");
    // u-1 and u-2 are merged into their topic, which landed; u-2 has a change not committed.
    for (const n of ["1", "2"]) merged("u", n);
    git(repo, "merge", "-q", "--no-ff", "-m", "merge: u", "prd/u");
    writeFileSync(tree("u-2/loose.txt"), "x\n");
    // x-1 and y-1 are merged and landed as u-1 is, and gc would remove them: then x-1's .git is broken, and
    // y-1's PRD branch is deleted.
    for (const topic of ["x", "y"]) {
      git(repo, "worktree", "add", "-q", "-b", `prd/${topic}`, tree(topic), "dev");
      merged(topic, "1");
      git(repo, "merge", "-q", "--no-ff", "-m", `merge: ${topic}`, `prd/${topic}`);
    }
    writeFileSync(tree("x-1/.git"), "gitdir: /no/such/place\n");
    git(repo, "worktree", "remove", "--force", tree("y"));
    git(repo, "branch", "-q", "-D", "prd/y");
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => writeFileSync(join(root, "stack-state/calls"), ""));

  const LAID = ["2:stale", "3:own", "4:other"];

  it("refuses with no name outside a worktree, a name with no folder and a word it doesn't have, touching nothing", () => {
    for (const [args, line] of /** @type {[string[], RegExp][]} */ ([
      [[], /give a worktree name/],
      [["up"], /give a worktree name/],
      [["status", "gone"], /no worktree at .*\/gone/],
      [["restart", "own"], /stack\.sh up \[name\]/],
    ])) {
      const r = stack(args);
      expect([r.status, r.out], args.join(" ")).toEqual([1, ""]);
      expect(r.err).toMatch(line);
    }
    expect(calls().filter((c) => !/^stack status\b/.test(c))).toEqual([]);
    expect(leases()).toEqual(LAID);
  });

  it("prints the usage for --help alone, asking no hook", () => {
    const r = stack(["--help"]);
    expect([r.status, r.err]).toEqual([0, ""]);
    expect(r.out).toMatch(/stack\.sh up \[name\]/);
    expect(calls()).toEqual([]);
  });

  it("status reads the worktree it is run in, and ready fails for a worktree with a lease and no stack", () => {
    const here = stack(["status"], { cwd: tree("own") });
    expect(here.status, here.err).toBe(0);
    expect(here.out).toMatch(/^project=sample-loop3$/m);
    const ready = stack(["ready", "stale"]);
    expect(ready.status).not.toBe(0);
    expect(acts()).toEqual([]);
    expect(leases()).toEqual(LAID);
  });

  it("up takes the lowest slot neither leased nor in use outside, and says how to be done with it", () => {
    const r = stack(["up", "plain"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^Stack up for plain \(slot 5, /m);
    expect(r.out).toMatch(/^ {2}done with it \S.* stack down plain$/m);
    expect(leases()).toEqual([...LAID, "5:plain"]);
    expect(stack(["down", "plain"]).status).toBe(0);
    expect(leases()).toEqual(LAID);
  });

  it("an up hook that fails gives the new lease back, with a stackStatus hook and with no stack hooks at all", () => {
    const r = stack(["up", "fails"], failing("up:fails"));
    expect([r.status, r.err.trim().split("\n").at(-1)]).toEqual([
      1,
      lineWith(/\bstack up failed\b.*\bfails\b/),
    ]);
    expect(acts()).toEqual(["stack up fails --slot 5 --base dev"]);
    expect(leases()).toEqual(LAID);
    const bare = stack(["up", "fails"], { env: hookless });
    expect([bare.status, bare.err.trim().split("\n").at(-1)]).toEqual([
      1,
      lineWith(/\bstack up failed\b.*\bfails\b/),
    ]);
    expect(acts()).toEqual(["stack up fails --slot 5 --base dev"]);
    expect(leases()).toEqual(LAID);
  });

  it("a down hook that fails ends down with 1, the lease kept", () => {
    const r = stack(["down", "own"], failing("down:own"));
    expect([r.status, r.out, r.err.trim().split("\n").at(-1)]).toEqual([
      1,
      "",
      lineWith(/\bstack down failed\b.*\bown\b/),
    ]);
    expect(leases()).toEqual(LAID);
    expect(existsSync(tree("own/.sample-stack"))).toBe(true);
  });

  it("reset takes --if-up for nothing, and says what it reset", () => {
    const none = stack(["reset", "--if-up"], { cwd: tree("fails") });
    expect([none.status, none.out, none.err]).toEqual([
      1,
      "",
      lineWith(/^stack reset: fails\b.*\bno stack\b/),
    ]);
    expect(acts()).toEqual([]);
    const r = stack(["reset"], { cwd: tree("own") });
    expect([r.status, r.out]).toEqual([0, "Stack reset for own (sample-loop3)\n"]);
    expect(acts()).toEqual(["stack reset own --base dev"]);
    expect(leases()).toEqual(LAID);
  });

  it("with no stack hooks: down --if-up is quiet and leaves another's lease, and reset has no stack to reset", () => {
    const down = stack(["down", "lent", "--if-up"], { env: hookless });
    expect([down.status, down.out, down.err]).toEqual([0, "", ""]);
    const reset = stack(["reset"], { cwd: tree("own"), env: hookless });
    expect([reset.status, reset.err]).toEqual([1, lineWith(/^stack reset: own\b.*\bno stack\b/)]);
    expect(calls()).toEqual([]);
    expect(leases()).toEqual(LAID);
  });

  it("down --if-up, the flag before the name: a lease with no stack is given back quietly", () => {
    const r = stack(["down", "--if-up", "stale"]);
    expect([r.status, r.out, r.err]).toEqual([0, "", ""]);
    expect(leases()).toEqual(["3:own", "4:other"]);
  });

  it("down --if-up takes down a stack that holds no lease, and says so", () => {
    const r = stack(["down", "lone", "--if-up"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^Stack down for lone\b/m);
    expect(acts()).toEqual(["stack down lone --base dev"]);
    expect(existsSync(tree("lone/.sample-stack"))).toBe(false);
    expect(leases()).toEqual(["3:own", "4:other"]);
  });

  it("gc and reclaim refuse an option they don't have, reading nothing", () => {
    for (const who of ["gc", "reclaim"]) {
      const r = sh(`${who}.sh`, ["--bogus"]);
      expect([r.status, r.out, r.err]).toEqual([1, "", `${who}: unknown option --bogus (--list, --yes)\n`]);
    }
    expect(calls()).toEqual([]);
  });

  it("gc -n lists and changes nothing; --yes says what it couldn't remove and ends with 1", () => {
    const n = sh("gc.sh", ["-n"]);
    expect(n.status, n.err).toBe(0);
    expect(n.out).toMatch(/^remove {6}u-1\b.*\bslice\/u\/1\b.*\bprd\/u\b/m);
    expect(n.out).toMatch(/^remove {6}u-2\b.*\bslice\/u\/2\b.*\bprd\/u\b/m);
    // A merged slice whose git reads fail is never one to remove: with a broken .git it has no branch, so it
    // is no slice; with its PRD branch gone it can't be read as merged. Neither has a line, to go or to stay.
    // (A `git status` that fails reads as no change, as the shell's did: only a merged slice goes, and rm.sh
    // checks the worktree again.)
    expect(n.out).not.toMatch(/x-1|y-1/);
    expect([existsSync(tree("u-1")), existsSync(tree("u-2"))]).toEqual([true, true]);
    // rm.sh refuses the one with a change not committed (gc reads no dirt: rm.sh does).
    const r = sh("gc.sh", ["--yes"]);
    expect(r.status, r.out + r.err).toBe(1);
    expect(r.err).toContain("kept u-2 (see above)\n");
    expect(r.err.trim().split("\n").at(-1)).toMatch(/\b1 of 2\b/);
    expect([existsSync(tree("u-1")), existsSync(tree("u-2"))]).toEqual([false, true]);
    expect([existsSync(tree("x-1")), existsSync(tree("y-1"))]).toEqual([true, true]);
    expect(leases()).toEqual(["3:own", "4:other"]);
  });

  it("--yes keeps a merged slice its wave still needs: not landed, and landed with an origin that can't be read", () => {
    // u-3 merged and landed, u-4 merged after the landing; the origin is a path with no repository.
    merged("u", "3");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge: u again", "prd/u");
    merged("u", "4");
    git(repo, "remote", "add", "origin", join(root, "no-such-remote"));
    try {
      const cleaned = sh("gc.sh", ["--yes"]);
      expect(cleaned.status, cleaned.err).toBe(0);
      expect(cleaned.out).toEqual(lineWith(/^keep +u-3 /, "GitHub can't be read"));
      expect(cleaned.out).toEqual(lineWith(/^keep +u-4 /, "hasn't landed"));
      const freed = sh("reclaim.sh", ["--yes"]);
      expect(freed.status, freed.err).toBe(0);
      expect(freed.out).toEqual(lineWith("u-3: ", "GitHub can't be read"));
      expect(freed.out).toEqual(lineWith("u-4: ", "hasn't landed"));
      // The two whose git reads fail (the case above).
      expect(freed.out).not.toMatch(/x-1|y-1/);
      expect(["u-2", "u-3", "u-4", "x-1", "y-1"].filter((name) => !existsSync(tree(name)))).toEqual([]);
      expect(git(repo, "branch", "--list", "slice/u/3", "slice/u/4").split("\n")).toHaveLength(2);
    } finally {
      git(repo, "remote", "remove", "origin");
    }
  });

  it("up with every slot taken refuses, leasing none", () => {
    for (let n = 1; n <= 19; n++) if (!existsSync(tree(`.slots/${n}`))) lease(String(n), `w${n}`);
    const before = leases();
    try {
      const r = stack(["up", "plain"]);
      expect([r.status, r.out, r.err.trim().split("\n").at(-1)]).toEqual([
        1,
        "",
        lineWith(/\b19\b.*\btaken\b/),
      ]);
      expect(acts()).toEqual([]);
      expect(leases()).toEqual(before);
    } finally {
      for (let n = 1; n <= 19; n++)
        if (readFileSync(tree(`.slots/${n}/name`), "utf8") === `w${n}\n`)
          rmSync(tree(`.slots/${n}`), { recursive: true });
    }
  });
});
