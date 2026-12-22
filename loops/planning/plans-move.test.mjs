// Moving a project's plans: the plans half of `backlog to-store`. A stub gh answers the
// store's visibility; temp bare repos stand in for the private store and the project's
// origin; the clones and the project are the test's own, never ~/.risa.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { busyBranches, busyTopics, checkPlans, movePlans } from "./plans-move.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const showRaw = (cwd, rev, rel) =>
  execFileSync("git", ["-C", cwd, "show", `${rev}:${rel}`], { encoding: "utf8", stdio: "pipe" });

const row = (topic, flags = []) => ({ topic, flags, after: [], hot: [], notes: "" });
const claim = (project, topic, machine, state) => ({
  project,
  topic,
  machine,
  account: null,
  at: "2026-11-01T00:00:00.000Z",
  renewedAt: "2026-11-01T00:00:00.000Z",
  state,
});

describe("busyTopics", () => {
  it("names the topics running or being planned, each with its reason", () => {
    const busy = busyTopics({
      worktreeBranches: ["refs/heads/dev", "refs/heads/prd/c", "plan/d", "slice/c/1"],
      prefixes: { prd: "prd/", plan: "plan/" },
      claims: {
        v: 1,
        claims: [
          claim("sample", "e", "other-mac", "running"),
          claim("sample", "g", "other-mac", "landed"),
          claim("bakery", "h", "other-mac", "running"),
        ],
      },
      project: "sample",
      rows: [row("f", ["replan"]), row("fixes", ["standing"]), row("i")],
    });
    expect(Object.fromEntries(busy)).toEqual({
      c: "a worktree on prd/c",
      d: "a worktree on plan/d",
      e: "running on other-mac",
      f: "flagged replan",
    });
  });
});

describe("busyBranches", () => {
  it("names each busy topic's branches: a worktree's, another machine's claim's on the remote, a replan row's if any", () => {
    const branches = busyBranches({
      worktreeBranches: ["refs/heads/dev", "refs/heads/prd/c", "plan/d"],
      prefixes: { prd: "prd/", plan: "plan/" },
      claims: {
        v: 1,
        claims: [
          claim("sample", "c", "this-mac", "running"),
          claim("sample", "e", "other-mac", "running"),
          claim("sample", "g", "other-mac", "landed"),
        ],
      },
      project: "sample",
      rows: [row("f", ["replan"]), row("i")],
      machine: "this-mac",
    });
    expect(Object.fromEntries(branches)).toEqual({
      c: [{ branch: "prd/c", remote: false, why: "a worktree on prd/c", optional: false }],
      d: [{ branch: "plan/d", remote: false, why: "a worktree on plan/d", optional: false }],
      e: [{ branch: "prd/e", remote: true, why: "running on other-mac", optional: false }],
      f: [
        { branch: "prd/f", remote: false, why: "flagged replan", optional: true },
        { branch: "plan/f", remote: false, why: "flagged replan", optional: true },
      ],
    });
  });
});

const PLANS = "plans";
/** The fixture's paths.preferences. */
const PREFS = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")).paths.preferences;
const FILES = {
  "a-prd.md": "# a PRD\n",
  "a-plan.md": "# a plan\n",
  "a-history.md": "# a history\n",
  "b-plan.md": "# b plan\n",
  "c-plan.md": "# c plan\n",
  "fixes-bug-later-plan.md": "# fixes-bug-later plan\n",
  "fixes-rules.md": "# fixes rules\n",
};

/** @type {string} */ let root;
/** @type {string} */ let store;
/** @type {string} */ let dir;
/** @type {string} */ let origin;
/** @type {Record<string, string | undefined>} */ let saved;

const setEnv = (/** @type {Record<string, string>} */ vars) => {
  for (const [k, v] of Object.entries(vars)) process.env[k] = v;
};

beforeEach(() => {
  root = realpathSync(tempDir("plans-move-"));
  store = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", store]);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      '[ "$1 $2" = "repo view" ] || exit 2',
      'printf \'{"visibility":"%s"}\\n\' "$STUB_GH_VISIBILITY"',
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);
  const vars = { ...IDENTITY, PATH: `${bin}:${process.env.PATH}`, STUB_GH_VISIBILITY: "PRIVATE" };
  saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  setEnv(vars);

  dir = join(root, "sample");
  origin = join(root, "sample-origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  git(dir, "remote", "add", "origin", origin);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(dir, "risa.json"),
    `${JSON.stringify({ ...fixture, name: "sample", inbox: { repo: store } }, null, 2)}\n`,
  );
  mkdirSync(join(dir, PLANS));
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, PLANS, name), text);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "-u", "origin", "dev");
  // A landed topic's leftover branch, here and on origin: it holds nothing back.
  git(dir, "branch", "prd/a");
  git(dir, "push", "-q", "origin", "prd/a");
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  removeTemp(root);
});

/** The move's input, C busy unless BUSY says otherwise. */
const input = (busy = new Map([["c", "a worktree on prd/c"]])) => ({
  main: dir,
  gitDir: join(dir, ".git"),
  store: { repo: store, folder: "sample" },
  plansRel: PLANS,
  prefsRel: PREFS,
  configRel: "risa.json",
  remote: "origin",
  trunk: "dev",
  busy,
  name: "sample",
  by: "test",
  message: (/** @type {string} */ text, /** @type {string[]} */ lines) =>
    [`chore(backlog): ${text}`, ...lines].join("\n\n"),
  env: { ...process.env, RISA_INBOX_STORE: join(root, "clones") },
  log: () => {},
});
const storeCommits = () => Number(git(store, "rev-list", "--count", "--all") || "0");
const storeTip = () => git(store, "rev-parse", "main");
const originTip = () => git(origin, "rev-parse", "dev");
const trunkFiles = () => git(origin, "ls-tree", "--name-only", "dev", "--", `${PLANS}/`).split("\n");
const storeFiles = () => git(store, "ls-tree", "-r", "--name-only", "main").split("\n");
/** Store files at their texts, one commit. */
const seed = (/** @type {Record<string, string>} */ files) => {
  const at = join(root, "seed");
  execFileSync("git", ["clone", "-q", store, at], { stdio: "pipe" });
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(at, f, ".."), { recursive: true });
    writeFileSync(join(at, f), text);
  }
  git(at, "add", ".");
  git(at, "commit", "-q", "-m", "seed");
  git(at, "push", "-q", "origin", "HEAD:main");
  removeTemp(at);
};

describe("movePlans", () => {
  it("moves every topic not busy to the store in one commit and drops it from the trunk in one", () => {
    const before = originTip();
    const lines = movePlans(input());
    expect(storeCommits()).toBe(1);
    expect(storeFiles()).toEqual([
      "sample/a-history.md",
      "sample/a-plan.md",
      "sample/a-prd.md",
      "sample/b-plan.md",
      "sample/fixes-bug-later-plan.md",
    ]);
    for (const name of ["a-prd.md", "a-plan.md", "a-history.md", "b-plan.md", "fixes-bug-later-plan.md"])
      expect(showRaw(store, "main", `sample/${name}`)).toBe(FILES[name]);
    expect(git(origin, "rev-parse", "dev^")).toBe(before);
    expect(trunkFiles()).toEqual([`${PLANS}/c-plan.md`, `${PLANS}/fixes-rules.md`]);
    expect(git(origin, "show", "-s", "--format=%b", "dev")).toContain(`Store: ${store}`);
    expect(lines).toEqual([
      `moved the plans of a, b and fixes-bug-later to ${store} sample/ as ${storeTip().slice(0, 7)}`,
      `plans/a-history.md, plans/a-plan.md, plans/a-prd.md, plans/b-plan.md and plans/fixes-bug-later-plan.md are gone, on origin/dev as ${originTip().slice(0, 7)}`,
      "left c's plans on dev: a worktree on prd/c; a rerun moves them once it lands",
      "left in plans/: fixes-rules.md (no topic's prd, plan or history)",
    ]);
    // The working tree, index and HEAD are the pickup's.
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "rev-parse", "dev")).toBe(before);

    // A rerun with c landed moves only c.
    const bTip = git(store, "rev-parse", "main:sample/b-plan.md");
    const again = movePlans(input(new Map()));
    expect(again[0]).toBe(`moved the plans of c to ${store} sample/ as ${storeTip().slice(0, 7)}`);
    expect(storeCommits()).toBe(2);
    expect(git(store, "diff-tree", "--no-commit-id", "--name-only", "-r", "main")).toBe("sample/c-plan.md");
    expect(git(store, "rev-parse", "main:sample/b-plan.md")).toBe(bTip);
    expect(trunkFiles()).toEqual([`${PLANS}/fixes-rules.md`]);

    // Nothing left: one line saying so, no commit.
    const tip = originTip();
    const none = movePlans(input(new Map()));
    expect(none[0]).toBe("nothing to move: origin/dev's plans/ holds no topic's plans");
    expect(none).toEqual([none[0], "left in plans/: fixes-rules.md (no topic's prd, plan or history)"]);
    expect(storeCommits()).toBe(2);
    expect(originTip()).toBe(tip);
  });

  it("removes a topic the store already holds, equal, with no store change for it", () => {
    seed({
      "sample/a-prd.md": FILES["a-prd.md"],
      "sample/a-plan.md": FILES["a-plan.md"],
      "sample/a-history.md": FILES["a-history.md"],
    });
    const lines = movePlans(input());
    expect(lines[0]).toBe(
      `moved the plans of a, b and fixes-bug-later to ${store} sample/ as ${storeTip().slice(0, 7)}`,
    );
    expect(git(store, "diff-tree", "--no-commit-id", "--name-only", "-r", "main").split("\n")).toEqual([
      "sample/b-plan.md",
      "sample/fixes-bug-later-plan.md",
    ]);
    expect(trunkFiles()).toEqual([`${PLANS}/c-plan.md`, `${PLANS}/fixes-rules.md`]);
  });

  it("skips a topic whose store plan differs, naming the store's copy as read", () => {
    seed({ "sample/b-plan.md": "# b plan, edited in the store\n" });
    const lines = movePlans(input());
    expect(lines).toContain(
      "skipped b: the store's sample/b-plan.md differs from origin/dev's, both kept; the store's copy is read (it holds b's plan or PRD): remove plans/b-*.md from dev to finish",
    );
    expect(showRaw(store, "main", "sample/b-plan.md")).toBe("# b plan, edited in the store\n");
    expect(trunkFiles()).toContain(`${PLANS}/b-plan.md`);
    expect(trunkFiles()).not.toContain(`${PLANS}/a-plan.md`);
  });

  it("skips a topic whose store history alone differs, naming the trunk's copy as read", () => {
    seed({ "sample/a-history.md": "# a history, another\n" });
    const lines = movePlans(input());
    expect(lines).toContain(
      `skipped a: the store's sample/a-history.md differs from origin/dev's plans/a-history.md, both kept; origin/dev's copy is read (the store holds no plan or PRD of a): remove sample/a-history.md from the store (${store}) and rerun to finish`,
    );
    expect(showRaw(store, "main", "sample/a-history.md")).toBe("# a history, another\n");
    expect(storeFiles()).toEqual([
      "sample/a-history.md",
      "sample/b-plan.md",
      "sample/fixes-bug-later-plan.md",
    ]);
    expect(trunkFiles()).toContain(`${PLANS}/a-plan.md`);
  });

  describe("refuses, writing nothing to the store or the trunk", () => {
    const refuses = (/** @type {RegExp} */ err) => {
      const tip = originTip();
      expect(() => checkPlans(input())).toThrow(err);
      expect(() => movePlans(input())).toThrow(err);
      expect(storeCommits()).toBe(0);
      expect(originTip()).toBe(tip);
    };

    it("a public store", () => {
      process.env.STUB_GH_VISIBILITY = "PUBLIC";
      refuses(/is public: the backlog's store must be a private repo; nothing was written/);
    });

    it("an uncommitted change to a plan it would move", () => {
      writeFileSync(join(dir, PLANS, "a-plan.md"), "# a plan, edited\n");
      refuses(
        /^plans\/a-plan\.md has uncommitted changes in .*: commit and push them, or drop them, first; nothing was written$/,
      );
    });

    it("a local trunk commit not on origin touching one", () => {
      writeFileSync(join(dir, PLANS, "a-plan.md"), "# a plan, edited\n");
      git(dir, "commit", "-q", "-am", "edit a");
      refuses(
        /^dev has commits not on origin\/dev touching the plans the move would take \(\w{7}\): push them first; nothing was written$/,
      );
    });
  });

  describe("the preferences doc", () => {
    const DOC = "# preferences\n\n- never say never\n";
    beforeEach(() => {
      mkdirSync(join(dir, PREFS, ".."), { recursive: true });
      writeFileSync(join(dir, PREFS), DOC);
      git(dir, "add", PREFS);
      git(dir, "commit", "-q", "-m", "prefs");
      git(dir, "push", "-q", "origin", "dev");
    });
    const onTrunk = () => git(origin, "ls-tree", "--name-only", "dev", "--", PREFS) === PREFS;

    it("moves with the topics: one store commit holds both, one trunk commit removes both", () => {
      const before = originTip();
      const lines = movePlans(input(new Map()));
      expect(storeCommits()).toBe(1);
      expect(storeFiles()).toContain("sample/preferences.md");
      expect(storeFiles()).toContain("sample/a-plan.md");
      expect(showRaw(store, "main", "sample/preferences.md")).toBe(DOC);
      expect(git(origin, "rev-parse", "dev^")).toBe(before);
      expect(onTrunk()).toBe(false);
      expect(trunkFiles()).toEqual([`${PLANS}/fixes-rules.md`]);
      expect(git(store, "log", "-1", "--format=%s", "main")).toBe(
        "plans: move sample's plans of a, b, c and fixes-bug-later and its preferences doc from dev",
      );
      expect(git(origin, "show", "-s", "--format=%b", "dev")).toContain(`Store: ${store}`);
      expect(lines).toEqual([
        `moved the plans of a, b, c and fixes-bug-later to ${store} sample/ as ${storeTip().slice(0, 7)}`,
        `moved the preferences doc ${PREFS} to ${store} sample/preferences.md as ${storeTip().slice(0, 7)}`,
        `plans/a-history.md, plans/a-plan.md, plans/a-prd.md, plans/b-plan.md, plans/c-plan.md, plans/fixes-bug-later-plan.md and ${PREFS} are gone, on origin/dev as ${originTip().slice(0, 7)}`,
        "left in plans/: fixes-rules.md (no topic's prd, plan or history)",
      ]);
      expect(git(dir, "status", "--porcelain")).toBe("");

      const tip = originTip();
      expect(movePlans(input(new Map()))).toEqual([
        "nothing to move: origin/dev's plans/ holds no topic's plans",
        "left in plans/: fixes-rules.md (no topic's prd, plan or history)",
      ]);
      expect(storeCommits()).toBe(1);
      expect(originTip()).toBe(tip);
    });

    it("back on a trunk with no topic's plans, with the store's copy equal: a trunk commit of its own", () => {
      movePlans(input(new Map()));
      git(dir, "pull", "-q", "--ff-only", "origin", "dev");
      mkdirSync(join(dir, PREFS, ".."), { recursive: true });
      writeFileSync(join(dir, PREFS), DOC);
      git(dir, "add", PREFS);
      git(dir, "commit", "-q", "-m", "prefs again");
      git(dir, "push", "-q", "origin", "dev");
      const lines = movePlans(input(new Map()));
      expect(lines[0]).toBe(
        `${store} sample/preferences.md already holds origin/dev's preferences doc ${PREFS}`,
      );
      expect(lines[1]).toBe(`${PREFS} is gone, on origin/dev as ${originTip().slice(0, 7)}`);
      expect(storeCommits()).toBe(1);
      expect(onTrunk()).toBe(false);
      expect(git(origin, "log", "-1", "--format=%s", "dev")).toBe(
        "chore(backlog): plans: move the preferences doc to the planning store",
      );
    });

    it("an equal store copy: removed from the trunk with no store change for it", () => {
      seed({ "sample/preferences.md": DOC });
      const lines = movePlans(input(new Map()));
      expect(
        git(store, "diff-tree", "--no-commit-id", "--name-only", "-r", "main").split("\n"),
      ).not.toContain("sample/preferences.md");
      expect(storeCommits()).toBe(2);
      expect(onTrunk()).toBe(false);
      expect(lines).toContain(
        `${store} sample/preferences.md already holds origin/dev's preferences doc ${PREFS}`,
      );
      expect(lines.some((l) => l.includes(`${PREFS} are gone`))).toBe(true);
    });

    it("a different store copy: skipped, both kept, named with how to finish", () => {
      seed({ "sample/preferences.md": "# preferences, the store's\n" });
      const lines = movePlans(input(new Map()));
      expect(showRaw(store, "main", "sample/preferences.md")).toBe("# preferences, the store's\n");
      expect(onTrunk()).toBe(true);
      expect(trunkFiles()).toEqual([`${PLANS}/fixes-rules.md`]);
      expect(lines).toContain(
        `skipped the preferences doc: the store's sample/preferences.md differs from origin/dev's ${PREFS}, both kept; the store's copy is read: remove ${PREFS} from dev to finish, or remove sample/preferences.md from the store (${store}) and rerun to move origin/dev's`,
      );
      expect(lines.some((l) => l.includes(`${PREFS} are gone`) || l.includes(`${PREFS} is gone`))).toBe(
        false,
      );
    });

    it("stays on the trunk while a topic is busy, then moves on the rerun", () => {
      const lines = movePlans(input());
      expect(onTrunk()).toBe(true);
      expect(storeFiles()).not.toContain("sample/preferences.md");
      expect(git(store, "log", "--format=%s", "main")).not.toContain("preferences");
      expect(lines).toContain(
        `left the preferences doc ${PREFS} on dev, held back by c (a worktree on prd/c; its branch still tracks it); a rerun moves it once no busy branch holds it`,
      );
      expect(lines.some((l) => l.startsWith("moved the preferences doc"))).toBe(false);

      const again = movePlans(input(new Map()));
      expect(onTrunk()).toBe(false);
      expect(showRaw(store, "main", "sample/preferences.md")).toBe(DOC);
      expect(again).toContain(
        `moved the preferences doc ${PREFS} to ${store} sample/preferences.md as ${storeTip().slice(0, 7)}`,
      );
    });

    describe("while topics are busy, by their branches (RISA-1312)", () => {
      /** Branch NAME off dev, its config pinning PIN (none: unpinned) and its doc DOC. */
      const branchAt = (
        /** @type {string} */ name,
        /** @type {{ pin?: string, doc?: string, self?: boolean, version?: string }} */ {
          pin,
          doc = DOC,
          self = false,
          version,
        },
      ) => {
        git(dir, "checkout", "-q", "-b", name, "dev");
        const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
        if (pin) cfg.risaVersion = pin;
        if (self) cfg.tool = { ...cfg.tool, self: true };
        writeFileSync(join(dir, "risa.json"), `${JSON.stringify(cfg, null, 2)}\n`);
        if (version) {
          writeFileSync(
            join(dir, "package.json"),
            `${JSON.stringify({ name: "sample", version }, null, 2)}\n`,
          );
          git(dir, "add", "package.json");
        }
        writeFileSync(join(dir, PREFS), doc);
        git(dir, "commit", "-q", "--allow-empty", "-am", `on ${name}`);
        git(dir, "checkout", "-q", "dev");
      };
      /** The move's input for busyTopics/busyBranches over these facts. */
      const busyInput = (/** @type {Parameters<typeof busyTopics>[0]} */ facts) => ({
        ...input(busyTopics(facts)),
        busyBranches: busyBranches({ ...facts, machine: "this-mac" }),
      });
      const facts = (/** @type {Partial<Parameters<typeof busyTopics>[0]>} */ x) => ({
        worktreeBranches: [],
        prefixes: { prd: "prd/", plan: "plan/" },
        claims: null,
        project: "sample",
        rows: [],
        ...x,
      });
      const worktreeC = facts({ worktreeBranches: ["refs/heads/prd/c"] });

      it("a busy branch on 0.5.4 with the trunk's doc: the doc moves, its plans stay", () => {
        branchAt("prd/c", { pin: "0.5.4" });
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(false);
        expect(showRaw(store, "main", "sample/preferences.md")).toBe(DOC);
        expect(trunkFiles()).toEqual([`${PLANS}/c-plan.md`, `${PLANS}/fixes-rules.md`]);
        expect(lines).toContain(
          `moved the preferences doc ${PREFS} to ${store} sample/preferences.md as ${storeTip().slice(0, 7)}`,
        );
        expect(lines).toContain(
          "left c's plans on dev: a worktree on prd/c; a rerun moves them once it lands",
        );
        expect(lines.some((l) => l.startsWith("left the preferences doc"))).toBe(false);
      });

      it("a busy branch on an older pin holds it back, named", () => {
        branchAt("prd/c", { pin: "0.5.3" });
        expect(() => checkPlans(busyInput(worktreeC))).not.toThrow();
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(true);
        expect(storeFiles()).not.toContain("sample/preferences.md");
        expect(lines).toContain(
          `left the preferences doc ${PREFS} on dev, held back by c (prd/c: pins 0.5.3, before 0.5.4, so its sessions read the trunk's copy); a rerun moves it once no busy branch holds it`,
        );
      });

      it("Risa's own repo (tool.self, no pin) on 0.5.4 by its package.json: the doc moves (RISA-1408)", () => {
        branchAt("prd/c", { self: true, version: "0.5.4" });
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(false);
        expect(showRaw(store, "main", "sample/preferences.md")).toBe(DOC);
        expect(lines.some((l) => l.startsWith("left the preferences doc"))).toBe(false);
      });

      it("Risa's own repo below 0.5.4 by its package.json holds it back, named (RISA-1408)", () => {
        branchAt("prd/c", { self: true, version: "0.5.3" });
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(true);
        expect(lines).toContain(
          `left the preferences doc ${PREFS} on dev, held back by c (prd/c: runs 0.5.3 by its package.json, before 0.5.4, so its sessions read the trunk's copy); a rerun moves it once no busy branch holds it`,
        );
      });

      it("a busy branch with neither a pin nor tool.self holds it back, named", () => {
        branchAt("prd/c", { version: "0.5.4" });
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(true);
        expect(lines).toContain(
          `left the preferences doc ${PREFS} on dev, held back by c (prd/c: pins no risaVersion in risa.json); a rerun moves it once no busy branch holds it`,
        );
      });

      it("a busy branch with a changed copy of the doc holds it back, named", () => {
        branchAt("prd/c", { pin: "0.5.4", doc: `${DOC}- a branch's rule\n` });
        const lines = movePlans(busyInput(worktreeC));
        expect(onTrunk()).toBe(true);
        expect(lines).toContain(
          `left the preferences doc ${PREFS} on dev, held back by c (prd/c: its copy of the doc differs from origin/dev's, so its next sync would conflict with or undo the removal); a rerun moves it once no busy branch holds it`,
        );
      });

      it("a replan row with no branch doesn't hold it back", () => {
        const lines = movePlans(busyInput(facts({ rows: [row("b", ["replan"])] })));
        expect(onTrunk()).toBe(false);
        expect(lines).toContain("left b's plans on dev: flagged replan; a rerun moves them once it lands");
      });

      it("another machine's running claim holds it back until its branch is pushed", () => {
        branchAt("prd/c", { pin: "0.5.4" });
        const claimed = facts({ claims: { v: 1, claims: [claim("sample", "c", "other-mac", "running")] } });
        const lines = movePlans(busyInput(claimed));
        expect(onTrunk()).toBe(true);
        expect(lines).toContain(
          `left the preferences doc ${PREFS} on dev, held back by c (running on other-mac: prd/c isn't on origin to read); a rerun moves it once no busy branch holds it`,
        );

        git(dir, "push", "-q", "origin", "prd/c");
        movePlans(busyInput(claimed));
        expect(onTrunk()).toBe(false);
        expect(trunkFiles()).toContain(`${PLANS}/c-plan.md`);
      });
    });

    describe("refuses the whole move, writing nothing", () => {
      const refuses = (/** @type {RegExp} */ err) => {
        const tip = originTip();
        expect(() => checkPlans(input(new Map()))).toThrow(err);
        expect(() => movePlans(input(new Map()))).toThrow(err);
        expect(storeCommits()).toBe(0);
        expect(originTip()).toBe(tip);
      };

      it("an uncommitted change to it in the main checkout", () => {
        writeFileSync(join(dir, PREFS), `${DOC}- a new rule\n`);
        refuses(
          new RegExp(
            `^${PREFS.replace(/[./]/g, "\\$&")} has uncommitted changes in .*: commit and push them, or drop them, first; nothing was written$`,
          ),
        );
      });

      it("a local trunk commit not on origin touching it", () => {
        writeFileSync(join(dir, PREFS), `${DOC}- a new rule\n`);
        git(dir, "commit", "-q", "-am", "a rule");
        refuses(
          /^dev has commits not on origin\/dev touching the plans or preferences doc the move would take \(\w{7}\): push them first; nothing was written$/,
        );
      });
    });
  });
});
