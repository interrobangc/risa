// The landing's own worktree (landing-tree.ts) on real git repos in temp folders: a builder's worktree,
// what a killed landing left, and an owner that lives.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { nameWriter } from "../shared/processes.ts";
import {
  alive,
  copyFixture,
  removeTemp,
  runGroup,
  runShort,
  spawnGroup,
  tempDir,
} from "../test-support/test-temp.mjs";
import { Groups } from "./check-groups.ts";
import {
  TreeRefused,
  dropHeldRef,
  holdLanding,
  holdTree,
  landingLive,
  openTree,
  releaseTree,
  treeOf,
} from "./landing-tree.ts";

const BRANCH = "prd/t";
const LANDING = `landing/${BRANCH}`;
const REF = "refs/heads/landing/prd/t";
/** @type {string} */ let at;
/** @type {string} */ let main;
/** @type {string} */ let home;
/** @type {NodeJS.ProcessEnv} */ let env;
/** @type {string[]} */ let said;

const run = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...a) => {
  const r = run(dir, ...a);
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (/** @type {string} */ dir, /** @type {string} */ file, /** @type {string} */ text) =>
  writeFileSync(join(dir, file), text);
const commit = (/** @type {string} */ dir, /** @type {string} */ file, /** @type {string} */ text) => {
  write(dir, file, text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `change ${file}`);
  return git(dir, "rev-parse", "HEAD");
};
const head = () => git(home, "rev-parse", "HEAD");
const tree = () => treeOf(main, home);
const marks = () => join(main, ".loops/.landing-trees");
const branchAt = () => run(main, "rev-parse", "--verify", "--quiet", REF).stdout.trim();

const open = async (more = {}) =>
  openTree({
    ...{ main, home, branch: BRANCH, env, groups: new Groups(500) },
    hold: holdLanding({ main, home, branch: BRANCH, say: (l) => void said.push(l) }),
    ...{ log: join(at, "install.log"), tail: (/** @type {string} */ f) => readFileSync(f, "utf8") },
    ...{ say: (/** @type {string} */ l) => void said.push(l) },
    ...more,
  });
const refusal = async (more = {}) => {
  const e = await open(more).then(
    () => null,
    (/** @type {unknown} */ err) => err,
  );
  expect(e).toBeInstanceOf(TreeRefused);
  return /** @type {Error} */ (e).message;
};

/** The repo with the builder's worktree, made once and copied for each case. */
let template = "";
beforeAll(() => {
  // Resolved, as git writes its paths: copyFixture finds them by this name.
  template = realpathSync(tempDir("landing-tree-repo-"));
  main = join(template, "repo");
  home = join(main, ".loops/t");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "dev");
  write(main, ".gitignore", ".loops/\n");
  commit(main, "one.txt", "one\n");
  git(main, "add", ".gitignore");
  git(main, "commit", "-q", "-m", "ignore");
  git(main, "worktree", "add", "-q", "-b", BRANCH, home, "dev");
  commit(home, "two.txt", "two\n");
});

beforeEach(() => {
  at = copyFixture(template, "landing-tree-", ["repo"]);
  main = join(at, "repo");
  home = join(main, ".loops/t");
  env = { ...process.env, RISA_CONFIG: join(at, "risa.json"), RISA_MAIN: main };
  env.RISA_LEASE_ROOT = join(at, "leases");
  hooks({});
  said = [];
});
afterEach(() => removeTemp(at));

/** The fixture's config with HOOKS alone, its packages installed by INSTALL. */
const configText = (/** @type {Record<string, string>} */ named, install = "true") => {
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  return JSON.stringify({ ...raw, hooks: named, commands: { ...raw.commands, install } });
};
const hooks = (/** @type {Record<string, string>} */ named, install = "true") =>
  writeFileSync(join(at, "risa.json"), configText(named, install));
const testDb = (/** @type {string} */ text) => {
  const file = join(at, "test-db.sh");
  writeFileSync(file, text);
  hooks({ testDb: `bash ${file}` });
};

/** Waits until WHAT holds; past the limit it fails. */
const until = async (/** @type {() => boolean} */ what) => {
  const end = Date.now() + scaledWait(20_000);
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** A process of its own that opens the tree, starts `sleep` in it as a check or a `land`, and is then killed: the sleep's pid. */
async function killed(/** @type {boolean} */ land) {
  const driver = join(at, "driver.mjs");
  const module = (/** @type {string} */ f) => JSON.stringify(join(import.meta.dirname, f));
  writeFileSync(
    driver,
    `import { writeFileSync, readFileSync } from "node:fs";
import { Groups } from ${module("check-groups.ts")};
import { holdLanding, openTree } from ${module("landing-tree.ts")};
const [o, land, pidFile] = [JSON.parse(process.argv[2]), process.argv[3] === "land", process.argv[4]];
const groups = new Groups(500);
const hold = holdLanding(o);
const tree = await openTree({ ...o, hold, env: process.env, groups, tail: (f) => readFileSync(f, "utf8"), say: () => {} });
void groups.run("sleep", ["600"], { cwd: tree.dir, env: process.env, land, onStart: (pid) => writeFileSync(pidFile, String(pid)) });
`,
  );
  const o = { main, home, branch: BRANCH, log: join(at, "install.log") };
  const pidFile = join(at, "kid");
  const args = [driver, JSON.stringify(o), land ? "land" : "check", pidFile];
  const child = spawnGroup(process.execPath, args, { env, stdio: "inherit" });
  const ended = new Promise((resolve) => child.on("exit", resolve));
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "");
  child.kill("SIGKILL");
  await ended;
  return Number(readFileSync(pidFile, "utf8"));
}

describe("opening", () => {
  it("at the commit given, beside a dirty home whose files, index and HEAD stay as they are", async () => {
    const from = head();
    write(home, "two.txt", "edited\n");
    write(home, "new.txt", "new\n");
    git(home, "add", "new.txt");
    const before = git(home, "status", "--porcelain");
    const t = await open();
    expect(git(t.dir, "rev-parse", "HEAD")).toBe(from);
    expect(git(t.dir, "branch", "--show-current")).toBe("landing/prd/t");
    expect(readFileSync(join(t.dir, "two.txt"), "utf8")).toBe("two\n");
    await t.close();
    expect([head(), git(home, "status", "--porcelain")]).toEqual([from, before]);
    expect(existsSync(t.dir)).toBe(false);
    expect(branchAt()).toBe("");
    expect(readdirSync(marks())).toEqual([]);
  });

  it("clears a leftover with a half-made merge", async () => {
    commit(main, "two.txt", "another two\n");
    git(main, "worktree", "add", "-q", "-b", "landing/prd/t", tree(), BRANCH);
    expect(run(tree(), "merge", "dev").status).not.toBe(0);
    const t = await open();
    expect(git(t.dir, "status", "--porcelain")).toBe("");
    await t.close();
  });

  it("refuses beside a live owner, and of two calls at once one; a later process with the owner's pid is none", async () => {
    const [a, b] = await Promise.allSettled([open(), open()]);
    expect([a.status, b.status]).toEqual(["fulfilled", "rejected"]);
    expect(await refusal()).toContain(String(process.pid));
    await /** @type {any} */ (a).value.close();
    // This process, younger than the file by an hour: another had the number.
    const mark = join(marks(), `t.${process.pid}`);
    writeFileSync(mark, "");
    runGroup("touch", ["-t", "202001010000", mark]);
    expect(landingLive(main, home)).toBeNull();
    await (await open()).close();
  });

  it("with the owner killed: its check still running is ended and the tree cleared", async () => {
    const kid = await killed(false);
    expect(alive(kid)).toBe(true);
    const t = await open();
    expect(alive(kid)).toBe(false);
    await t.close();
  });

  it("with the owner killed: what it left goes with the home too, its check ended first", async () => {
    const pid = await killed(false);
    expect([alive(pid), existsSync(tree())]).toEqual([true, true]);
    await holdTree({ main, home, branch: BRANCH }, process.pid, { env, say: (l) => void said.push(l) });
    releaseTree(main, home);
    expect([alive(pid), existsSync(tree()), readdirSync(marks())]).toEqual([false, false, []]);
  });

  it("with the owner killed: its `land` still running refuses, and is left running", async () => {
    const kid = await killed(true);
    expect(await refusal()).toContain(`pid ${kid}`);
    expect([alive(kid), existsSync(tree()), landingLive(main, home)?.land]).toEqual([true, true, true]);
    process.kill(kid);
    await until(() => !alive(kid));
    await (await open()).close();
  });

  it("merges a kept landing branch in; one that conflicts refuses and stays where it was", async () => {
    git(main, "branch", "landing/prd/t", BRANCH);
    git(main, "worktree", "add", "-q", tree(), "landing/prd/t");
    commit(tree(), "made.txt", "made\n");
    git(main, "worktree", "remove", "--force", tree());
    commit(home, "three.txt", "three\n");
    const t = await open();
    expect(readFileSync(join(t.dir, "made.txt"), "utf8")).toBe("made\n");
    expect(existsSync(join(t.dir, "three.txt"))).toBe(true);
    const kept = branchAt();
    await t.close();
    // Handed back: nothing is kept.
    expect([head(), branchAt()]).toEqual([kept, ""]);

    git(main, "worktree", "add", "-q", "-b", "landing/prd/t", tree(), BRANCH);
    const theirs = commit(tree(), "two.txt", "theirs\n");
    git(main, "worktree", "remove", "--force", tree());
    commit(home, "two.txt", "ours\n");
    expect(await refusal()).toContain(`risa sync\` in ${home}`);
    expect([branchAt(), existsSync(tree()), landingLive(main, home)]).toEqual([theirs, false, null]);
  });

  it("a failed install's own children are ended before the tree goes", async () => {
    const kid = join(at, "kid");
    hooks({}, `sleep 600 & echo $! > ${kid}; exit 3`);
    await refusal();
    expect(alive(Number(readFileSync(kid, "utf8")))).toBe(false);
    expect(existsSync(tree())).toBe(false);
  });

  it("a check whose starter is killed before it is marked never runs", async () => {
    const [driver, ran] = [join(at, "early.mjs"), join(at, "ran")];
    writeFileSync(
      driver,
      `import { Groups } from ${JSON.stringify(join(import.meta.dirname, "check-groups.ts"))};
const groups = new Groups(500);
groups.watch({ started: () => process.kill(process.pid, "SIGKILL"), ended() {}, stopped: async () => {} });
await groups.run("touch", [${JSON.stringify(ran)}], { cwd: ${JSON.stringify(at)}, env: process.env });
`,
    );
    const r = runGroup(process.execPath, [driver], { env, encoding: "utf8" });
    expect(r.signal).toBe("SIGKILL");
    expect(existsSync(ran)).toBe(false);
  });

  it("what an install commits is dropped, and what it left running is ended", async () => {
    const strays = "git commit -q --allow-empty -m stray";
    hooks({}, `${strays}; (sleep 1; ${strays}) > /dev/null 2>&1 & git commit -q --allow-empty -m stray`);
    const t = await open();
    await new Promise((r) => setTimeout(r, 1500));
    expect([git(t.dir, "rev-parse", "HEAD"), git(t.dir, "branch", "--show-current")]).toEqual([
      head(),
      LANDING,
    ]);
    await t.close();
  });

  it("a failed install refuses with its last lines, and leaves no tree", async () => {
    hooks({}, "echo 'no such package' >&2; exit 3");
    expect(await refusal()).toContain("no such package");
    expect([existsSync(tree()), branchAt(), readdirSync(marks())]).toEqual([false, "", []]);
  });
});

describe("handing back", () => {
  it("a home that stayed at the commit is moved up, an uncommitted edit elsewhere kept", async () => {
    const t = await open();
    const added = commit(t.dir, "made.txt", "made\n");
    write(home, "two.txt", "edited\n");
    await t.close();
    expect(head()).toBe(added);
    expect(readFileSync(join(home, "two.txt"), "utf8")).toBe("edited\n");
    expect(said).toEqual([]);
  });

  const notMoved = async (/** @type {() => unknown} */ meanwhile) => {
    const t = await open();
    const added = commit(t.dir, "two.txt", "made\n");
    await meanwhile();
    const [before, dirty] = [head(), git(home, "status", "--porcelain")];
    await t.close();
    expect([head(), git(home, "status", "--porcelain"), branchAt()]).toEqual([before, dirty, added]);
    expect(said.join("\n")).toContain("risa sync");
    expect(existsSync(t.dir)).toBe(false);
  };

  it("one with a commit of its own isn't, and the landing's branch is kept", () =>
    notMoved(() => commit(home, "three.txt", "three\n")));

  it("nor is one with an uncommitted edit to a file the landing changed", () =>
    notMoved(() => write(home, "two.txt", "edited\n")));

  it("nor one that holds a check lease", async () => {
    const held = join(at, "held");
    const lease = join(import.meta.dirname, "../lease.sh");
    const env_ = { ...env, RISA_LOAD_GATE: "off" };
    /** @type {any} */ let child;
    await notMoved(async () => {
      const args = ["run", "check", "--", "bash", "-c", `touch ${held}; sleep 600`];
      child = spawnGroup(lease, args, { cwd: home, env: env_, stdio: "ignore" });
      await until(() => existsSync(held));
    });
    child.kill("SIGTERM");
  });
});

describe("the databases a landing check made", () => {
  it("go with the tree by its folder's name, at a close and at a leftover's clean-up", async () => {
    testDb(`echo "$*" >> ${join(at, "dropped")}\n`);
    git(main, "worktree", "add", "-q", "--detach", tree(), BRANCH);
    const t = await open();
    const dropped = () => readFileSync(join(at, "dropped"), "utf8").trim().split("\n");
    expect(dropped()).toEqual(["drop .land-t"]);
    await t.close();
    expect(dropped()).toEqual(["drop .land-t", "drop .land-t"]);
  });

  it("whose command isn't there is a drop that failed, never no hook", async () => {
    hooks({ testDb: "no-such-command-here" });
    await (await open()).close();
    expect(said.join("\n")).toContain("exit 127");
    expect(existsSync(tree())).toBe(false);
  });

  it("that can't be dropped are said, and the tree still goes", async () => {
    testDb("echo 'no server' >&2; exit 1\n");
    const t = await open();
    await t.close();
    expect(said.join("\n")).toContain("no server");
    expect(existsSync(t.dir)).toBe(false);
  });
});

describe("a config found in the checkouts", () => {
  /** The config committed in the tree's commit, as the shell that started the landing found it in HOME. */
  const found = (/** @type {string} */ text) => {
    commit(home, "risa.json", text);
    env.RISA_CONFIG = env.RISA_CONFIG_FOUND = join(home, "risa.json");
  };

  it("is the commit's for the install and the databases' drop, though the builder's is half written", async () => {
    const [installed, dropped] = [join(at, "installed"), join(at, "dropped")];
    found(configText({ testDb: `touch ${dropped}; true` }, `touch ${installed}`));
    const from = head();
    write(home, "risa.json", "{");
    const t = await open({ at: from });
    expect(existsSync(installed)).toBe(true);
    await t.close();
    expect([existsSync(dropped), existsSync(t.dir)]).toEqual([true, false]);
  });

  it("that a check broke in the tree is said, and the tree still goes", async () => {
    found(configText({ testDb: "true" }));
    const t = await open();
    write(t.dir, "risa.json", "{");
    await t.close();
    expect(said.join("\n")).toEqual(lineWith(/\bconfig\b.*\bload\b/));
    expect(existsSync(t.dir)).toBe(false);
  });
});

describe("a landing begun", () => {
  const hold = () => holdLanding({ main, home, branch: BRANCH, say: (l) => void said.push(l) });

  it("holds the tree and the commit before anything is made: beside it a sync drops nothing and no other begins", () => {
    const h = hold();
    expect([h.at, branchAt()]).toEqual([head(), head()]);
    dropHeldRef({ main, home, branch: BRANCH });
    expect(branchAt()).toBe(h.at);
    expect(hold).toThrow(`pid ${process.pid}`);
    expect(branchAt()).toBe(h.at);
    h.letGo();
    expect([branchAt(), landingLive(main, home)]).toEqual(["", null]);
  });

  it("whose branch can't be deleted says so and why, let go of, closed or synced", async () => {
    const lock = join(main, ".git/refs/heads/landing/prd/t.lock");
    const told = expect.stringMatching(/^landing\/prd\/t couldn't be deleted.*isn't pushed.*t\.lock/s);
    const h = hold();
    write(main, ".git/refs/heads/landing/prd/t.lock", "");
    h.letGo();
    expect(said).toEqual([told]);
    expect(dropHeldRef({ main, home, branch: BRANCH })).toEqual(told);
    rmSync(lock);
    said = [];
    const t = await open();
    write(main, ".git/refs/heads/landing/prd/t.lock", "");
    await t.close();
    expect(said).toEqual([told]);
    rmSync(lock);
    expect([dropHeldRef({ main, home, branch: BRANCH }), branchAt()]).toEqual(["", ""]);
  });

  it("let go of late, it leaves the branch of the landing that has the tree by then", () => {
    const h = hold();
    releaseTree(main, home);
    const owner = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    nameWriter(join(main, ".loops/.landing-trees", `t.${owner.pid}`), undefined, Number(owner.pid));
    h.letGo();
    expect([branchAt(), landingLive(main, home)?.pid]).toEqual([head(), owner.pid]);
    owner.kill("SIGKILL");
  });

  it("killed before it had a worktree, it is no landing's any more, and the next begins", async () => {
    const module = JSON.stringify(join(import.meta.dirname, "landing-tree.ts"));
    const code = `import(${module}).then((m) => { m.holdLanding(${JSON.stringify({ main, home, branch: BRANCH })}); process.kill(process.pid, "SIGKILL"); })`;
    runGroup(process.execPath, ["-e", code], { env });
    expect([branchAt(), landingLive(main, home)]).toEqual([head(), null]);
    const later = commit(home, "later.txt", "later\n");
    const t = await open();
    expect(branchAt()).toBe(later);
    await t.close();
    expect(branchAt()).toBe("");
  });

  it("killed there, then its commit taken back by the builder: the next one is the builder's own alone", async () => {
    const module = JSON.stringify(join(import.meta.dirname, "landing-tree.ts"));
    const code = `import(${module}).then((m) => { m.holdLanding(${JSON.stringify({ main, home, branch: BRANCH })}); process.kill(process.pid, "SIGKILL"); })`;
    const first = head();
    runGroup(process.execPath, ["-e", code], { env });
    git(home, "commit", "-q", "--amend", "-m", "another two");
    const t = await open();
    expect(run(t.dir, "merge-base", "--is-ancestor", first, "HEAD").status).not.toBe(0);
    await t.close();
    expect(git(main, "for-each-ref", "refs/risa")).toBe("");
  });

  it("refuses over commits a landing added to one the builder took back, and says how to keep or drop both", async () => {
    const t = await open();
    const added = commit(t.dir, "made.txt", "made\n");
    git(home, "commit", "-q", "--amend", "-m", "another two");
    await t.close();
    expect(branchAt()).toBe(added);
    expect(await refusal()).toContain(`git branch -D ${LANDING}`);
    git(main, "branch", "-q", "-D", LANDING);
    await (await open()).close();
    expect(run(home, "merge-base", "--is-ancestor", added, "HEAD").status).not.toBe(0);
  });

  it("leaves what an earlier landing left as it is, let go of too", () => {
    git(main, "branch", LANDING, BRANCH);
    commit(home, "later.txt", "later\n");
    const before = branchAt();
    hold().letGo();
    expect(branchAt()).toBe(before);
  });
});

describe("the landing's branch, once the landing is over", () => {
  it("holds no commit a check made, for a project's command runs with the worktree on no branch", async () => {
    const t = await open();
    const own = commit(t.dir, "made.txt", "made\n");
    t.apart();
    commit(t.dir, "stray.txt", "stray\n");
    expect(branchAt()).toBe(own);
    t.rejoin(own);
    expect([git(t.dir, "branch", "--show-current"), git(t.dir, "rev-parse", "HEAD")]).toEqual([LANDING, own]);
    t.apart();
    commit(t.dir, "stray.txt", "stray\n");
    await t.close();
    expect([head(), branchAt()]).toEqual([own, ""]);
  });

  it("can't be a new landing's while a removal holds the tree, and can once it is let go", async () => {
    const owner = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    const pid = Number(owner.pid);
    await holdTree({ main, home, branch: BRANCH }, pid, { env, say: () => {} });
    expect(await refusal()).toContain(String(pid));
    releaseTree(main, home, pid);
    owner.kill("SIGKILL");
    await (await open()).close();
  });

  it("stays while the builder's lacks its commits, though the trunk holds them, and goes with the next landing", async () => {
    const t = await open();
    const made = commit(t.dir, "made.txt", "made\n");
    commit(home, "later.txt", "later\n");
    git(main, "merge", "-q", "--no-ff", "-m", "a landing", made);
    await t.close();
    expect(branchAt()).toBe(made);
    await (await open()).close();
    expect(run(home, "merge-base", "--is-ancestor", made, "HEAD").status).toBe(0);
    expect(branchAt()).toBe("");
  });

  it("isn't dropped by a sync, nor its worktree by a removal, beside a landing that took them meanwhile", async () => {
    const t = await open();
    dropHeldRef({ main, home, branch: BRANCH });
    expect(branchAt()).toBe(head());
    await expect(
      holdTree({ main, home, branch: BRANCH }, process.pid, { env, say: () => {} }),
    ).rejects.toThrow(TreeRefused);
    expect([existsSync(t.dir), landingLive(main, home)?.pid]).toEqual([true, process.pid]);
    await t.close();
  });
});
