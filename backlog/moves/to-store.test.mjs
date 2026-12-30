// Moving a project's backlog: `backlog to-store`. A stub gh answers the store's
// visibility; temp bare repos stand in for the private store and the project's origin;
// the clones and the project are the test's own, never ~/.risa or this checkout's config. The
// project and its store are made once and copied to the same paths for each case. The command runs
// in this process, its hub calls too, but for the first move, a process of its own.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { removeTemp, tempDir } from "../../loops/test-support/test-temp.mjs";
import * as prettier from "prettier";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { connect } from "../../loops/store/hub-db.ts";
import { freshHub, setClaims } from "../../loops/test-support/test-hub.ts";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { inProcHub } from "../test-hub-inproc.mjs";
import { withPlanning } from "./backlog-move.ts";
import { lineWith } from "../../loops/test-support/line-with.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../test-backlog-inproc.mjs");
const BACKLOG = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
const BACKLOG_REL = "plans/backlog.md";
const ARCHIVE_REL = "plans/backlog-archive.md";
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const TRACKER = `# Backlog

## Items

### B-1 · bug · Timeline jumps on scroll

- status: triaged
- prd:
- owner:
- commit:

### B-2 · feature · Dark mode for the dashboard

- status: inbox
- prd:
- owner:
- commit:
`;
const ARCHIVE = `# Backlog archive

## Items

### B-0 · chore · Set up the project

- status: dropped
- prd:
- owner:
- commit:
`;
const NOTHING_TO_MOVE = lineWith(/^nothing to move\b/, "origin/dev", "plans/");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
/** A file at a revision, byte for byte. */
const showRaw = (cwd, rev, rel) =>
  execFileSync("git", ["-C", cwd, "show", `${rev}:${rel}`], { encoding: "utf8", stdio: "pipe" });

/** @type {string} */ let root;
/** @type {string} */ let store;
/** @type {string} */ let dir;
/** @type {string} */ let origin;
/** @type {Record<string, string | undefined>} */ let env;
/** The file's hub: its claims are each case's own. */
/** @type {Awaited<ReturnType<typeof freshHub>>} */ let hub;
/** @type {string} */ let hubRoot;
/** @type {() => void} */ let ownHub;
beforeAll(async () => {
  hubRoot = realpathSync(tempDir("backlog-move-"));
  hub = await freshHub(join(hubRoot, "hub"));
  ownHub = inProcHub();
  root = join(hubRoot, "t");
  makeProject();
  // Moved, not copied: git's objects are read-only, and a copy over one is refused on Linux.
  renameSync(root, join(hubRoot, "template"));
});
afterAll(async () => {
  ownHub?.();
  await hub?.drop();
  removeTemp(hubRoot);
});

/** The command's environment in the checkout AT, gh answering VISIBILITY, from its own clones folder. */
const envAt = (at, { visibility = "PRIVATE", clones = "clones" } = {}) => ({
  ...env,
  RISA_CONFIG: join(at, "risa.json"),
  RISA_INBOX_STORE: join(root, clones),
  STUB_GH_VISIBILITY: visibility,
});
/** `backlog …` in the checkout AT (the project's). */
const backlog = (args, { at = dir, cli = BACKLOG, ...o } = {}) =>
  runInProc(cli, args, { cwd: at, env: envAt(at, o) });
/** The same in a process of its own. */
const backlogChild = (args) => {
  const r = spawnSync("node", [BACKLOG, ...args], { cwd: dir, encoding: "utf8", env: envAt(dir) });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const storeCommits = () => Number(git(store, "rev-list", "--count", "--all") || "0");
const originTip = () => git(origin, "rev-parse", "dev");
/** A checkout of origin of its own (another machine). */
const cloneOrigin = (name) => {
  const at = join(root, name);
  execFileSync("git", ["clone", "-q", "-b", "dev", origin, at], { stdio: "pipe" });
  configure(at);
  return at;
};
const configure = (at) => {
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(at, "config", k, v);
};
/** Commit CONFIG (an object) as the checkout AT's risa.json and push it. */
const pushConfig = (at, config) => {
  writeFileSync(join(at, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  git(at, "commit", "-q", "-am", "config");
  git(at, "push", "-q", "origin", "dev");
};
/** Each topic's plan, committed and pushed. */
const commitPlans = (...topics) => {
  for (const t of topics) writeFileSync(join(dir, `plans/${t}-plan.md`), `# ${t}'s plan\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "plans");
  git(dir, "push", "-q", "origin", "dev");
};
/** The store's files at their texts, one commit. */
const seedStore = (files) => {
  const seed = join(root, "seed");
  execFileSync("git", ["clone", "-q", store, seed], { stdio: "pipe" });
  configure(seed);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(seed, f, ".."), { recursive: true });
    writeFileSync(join(seed, f), text);
  }
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "seed");
  git(seed, "push", "-q", "origin", "HEAD:main");
};
const projectConfig = () => JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));

/** The project, its origin, its empty store and the gh stub, under ROOT. */
function makeProject() {
  mkdirSync(root);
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
  dir = join(root, "sample");
  origin = join(root, "sample-origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  configure(dir);
  git(dir, "remote", "add", "origin", origin);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(dir, "risa.json"),
    `${JSON.stringify({ ...fixture, name: "sample", inbox: { repo: store } }, null, 2)}\n`,
  );
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, BACKLOG_REL), TRACKER);
  writeFileSync(join(dir, ARCHIVE_REL), ARCHIVE);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "push", "-q", "-u", "origin", "dev");
}

beforeEach(() => {
  cpSync(join(hubRoot, "template"), root, { recursive: true });
  env = {
    ...process.env,
    ...IDENTITY,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    BACKLOG_BY: "",
    BACKLOG_PICKUP: "off",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_HUB_URL: hub.url,
  };
});
afterEach(() => removeTemp(root));

describe("backlog to-store", () => {
  it("moves origin's backlog and archive to the store and drops them from the trunk in one commit", async () => {
    const listed = await backlog(["list", "--all"]);
    expect(listed.status).toBe(0);
    const before = originTip();
    const history = git(origin, "rev-list", "dev");
    const backlogText = showRaw(origin, "dev", BACKLOG_REL);
    const archiveText = showRaw(origin, "dev", ARCHIVE_REL);

    const r = backlogChild(["to-store"]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out.split("\n")).toEqual([
      lineWith(
        /^moved/,
        BACKLOG_REL,
        ARCHIVE_REL,
        store,
        "sample/backlog.md",
        "sample/backlog-archive.md",
        git(store, "rev-parse", "main").slice(0, 7),
      ),
      lineWith(
        "risa.json",
        "inbox.planning",
        BACKLOG_REL,
        ARCHIVE_REL,
        "origin/dev",
        originTip().slice(0, 7),
      ),
      NOTHING_TO_MOVE,
    ]);
    // The store: one commit, origin's texts byte for byte.
    expect(storeCommits()).toBe(1);
    expect(showRaw(store, "main", "sample/backlog.md")).toBe(backlogText);
    expect(showRaw(store, "main", "sample/backlog-archive.md")).toBe(archiveText);
    // The trunk: one commit on the old tip, its history unchanged.
    expect(git(origin, "rev-parse", "dev^")).toBe(before);
    expect(git(origin, "rev-list", "dev^")).toBe(history);
    expect(git(origin, "diff-tree", "--no-commit-id", "--name-status", "-r", "dev").split("\n")).toEqual([
      `D\t${ARCHIVE_REL}`,
      `D\t${BACKLOG_REL}`,
      "M\trisa.json",
    ]);
    const config = JSON.parse(git(origin, "show", "dev:risa.json"));
    expect(config.inbox).toEqual({ repo: store, planning: true });
    expect({ ...config, inbox: undefined }).toEqual({ ...projectConfig(), inbox: undefined });
    expect(git(origin, "log", "-1", "--format=%b", "dev")).toContain(`Store: ${store}`);
    // The working tree is the pickup's: untouched here.
    expect(git(dir, "status", "--porcelain")).toBe("");

    // After the pickup the list reads the store, and shows the same items.
    git(dir, "pull", "-q", "--ff-only", "origin", "dev");
    expect(projectConfig().inbox.planning).toBe(true);
    expect(await backlog(["list", "--all"])).toEqual(listed);
    // A second move, on the config the pickup brought, moves the plans: there are none.
    const again = await backlog(["to-store"]);
    expect(again.err).toBe("");
    expect(again.status).toBe(0);
    expect(again.out).toEqual(NOTHING_TO_MOVE);
    expect(storeCommits()).toBe(1);
  });

  it("moves the plans with the backlog, leaving a topic with a worktree for a rerun once it's gone", async () => {
    commitPlans("a", "b");
    git(dir, "branch", "prd/a"); // a leftover branch: no worktree, not busy
    const wt = join(root, "sample-b");
    git(dir, "worktree", "add", "-q", "-b", "prd/b", wt);
    const before = originTip();

    const r = await backlog(["to-store"]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    const lines = r.out.split("\n");
    expect(lines.slice(0, 2)).toEqual([
      lineWith(
        /^moved/,
        BACKLOG_REL,
        ARCHIVE_REL,
        store,
        "sample/backlog.md",
        "sample/backlog-archive.md",
        git(store, "rev-parse", "main~").slice(0, 7),
      ),
      lineWith(
        "risa.json",
        "inbox.planning",
        BACKLOG_REL,
        ARCHIVE_REL,
        "origin/dev",
        git(origin, "rev-parse", "dev~").slice(0, 7),
      ),
    ]);
    expect(lines.slice(2)).toEqual([
      lineWith(/^moved/, /\ba\b/, store, "sample/", git(store, "rev-parse", "main").slice(0, 7)),
      lineWith("plans/a-plan.md", "origin/dev", originTip().slice(0, 7)),
      lineWith(/^left b\b/, "prd/b"),
    ]);
    // Two trunk commits on the old tip, two store commits.
    expect(git(origin, "rev-parse", "dev~2")).toBe(before);
    expect(storeCommits()).toBe(2);
    expect(showRaw(store, "main", "sample/a-plan.md")).toBe("# a's plan\n");
    expect(git(origin, "ls-tree", "--name-only", "dev", "plans/")).toBe("plans/b-plan.md");

    // Once b's worktree is gone, a rerun (the setting on, after the pickup) moves b.
    git(dir, "worktree", "remove", wt);
    git(dir, "pull", "-q", "--ff-only", "origin", "dev");
    const rerun = await backlog(["to-store"]);
    expect(rerun.err).toBe("");
    expect(rerun.status).toBe(0);
    expect(rerun.out.split("\n")).toEqual([
      lineWith(/^moved/, /\bb\b/, store, "sample/", git(store, "rev-parse", "main").slice(0, 7)),
      lineWith("plans/b-plan.md", "origin/dev", originTip().slice(0, 7)),
    ]);
    expect(showRaw(store, "main", "sample/b-plan.md")).toBe("# b's plan\n");

    git(dir, "pull", "-q", "--ff-only", "origin", "dev");
    const done = await backlog(["to-store"]);
    expect(done.status).toBe(0);
    expect(done.out).toEqual(NOTHING_TO_MOVE);
  });

  it("finishes on a second run when it stopped between the backlog and the plans", async () => {
    commitPlans("a");
    // Origin takes the backlog's commit and refuses the plans'.
    const hook = join(origin, "hooks/pre-receive");
    writeFileSync(
      hook,
      [
        "#!/bin/sh",
        "while read old new ref; do",
        '  git diff --name-only --diff-filter=D "$old" "$new" | grep -q "a-plan" && exit 1',
        "done",
        "exit 0",
      ].join("\n"),
    );
    chmodSync(hook, 0o755);
    const r = await backlog(["to-store"]);
    expect(r.status).toBe(1);
    expect(r.err).toEqual(lineWith(/^backlog: /, "to-store"));
    expect(git(origin, "ls-tree", "--name-only", "dev", "plans/")).toBe("plans/a-plan.md");

    rmSync(hook);
    git(dir, "pull", "-q", "--ff-only", "origin", "dev");
    const again = await backlog(["to-store"]);
    expect(again.err).toBe("");
    expect(again.status).toBe(0);
    expect(git(origin, "ls-tree", "--name-only", "dev", "plans/")).toBe("");
    expect(showRaw(store, "main", "sample/a-plan.md")).toBe("# a's plan\n");
    expect(showRaw(store, "main", "sample/backlog.md")).toBe(TRACKER);
  });

  it("leaves the plans of a topic another machine claims", async () => {
    commitPlans("a", "b");
    const at = "2026-11-01T00:00:00.000Z";
    const claim = { project: "sample", topic: "b", machine: "barn-mac", account: null, at, renewedAt: at };
    await setClaims(hub.url, [{ ...claim, state: "running" }]);
    onTestFinished(() => setClaims(hub.url, []));
    const r = await backlog(["to-store"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out.split("\n")).toEqual(lineWith(/\bleft b\b/, "barn-mac"));
    expect(git(origin, "ls-tree", "--name-only", "dev", "plans/")).toBe("plans/b-plan.md");
  });

  describe("refuses, writing nothing to the store or the trunk", () => {
    /** @param {ReturnType<typeof backlog>} r @param {(string | RegExp)[]} names what its one line names */
    const refused = (r, names, tip = originTip(), storeTip = storeCommits()) => {
      expect(r.err.split("\n")).toEqual([lineWith(/^backlog: /, ...names)]);
      expect(r.status).toBe(1);
      expect(originTip()).toBe(tip);
      expect(storeCommits()).toBe(storeTip);
    };

    it("without an inbox group", async () => {
      const { inbox: _, ...config } = projectConfig();
      pushConfig(dir, config);
      const tip = originTip();
      refused(await backlog(["to-store"]), ["risa.json", "inbox to-repo"], tip, 0);
    });

    it("with inbox.planning already set on origin's trunk", async () => {
      const other = cloneOrigin("other");
      pushConfig(other, { ...projectConfig(), inbox: { repo: store, planning: true } });
      const tip = originTip();
      refused(await backlog(["to-store"]), ["origin/dev", "risa.json", "inbox.planning"], tip, 0);
    });

    it("when gh says the store is public", async () => {
      refused(await backlog(["to-store"], { visibility: "PUBLIC" }), [store, /\bpublic\b/], originTip(), 0);
    });

    it("with an uncommitted change to a plan, before the backlog moves", async () => {
      writeFileSync(join(dir, "plans/a-plan.md"), "# a's plan\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "a plan");
      git(dir, "push", "-q", "origin", "dev");
      writeFileSync(join(dir, "plans/a-plan.md"), "# a's plan, edited\n");
      refused(await backlog(["to-store"]), ["plans/a-plan.md", "uncommitted", dir], originTip(), 0);
      expect(showRaw(origin, "dev", BACKLOG_REL)).toBe(TRACKER);
    });

    it("from the backlog's own command, which can't move the plans", async () => {
      const alone = new URL("../backlog.mjs", import.meta.url).pathname;
      const r = await backlog(["to-store"], { cli: alone });
      expect(r.err).toContain("wasn't handed in");
      expect(r.status).toBe(1);
      expect(storeCommits()).toBe(0);
    });

    it("over fleet claims it can't read", async () => {
      const db = await connect(hub.url);
      const rename = (/** @type {string} */ from, /** @type {string} */ to) =>
        db.query(`alter table ${from} rename to ${to}`);
      await rename("claims", "claims_away");
      onTestFinished(async () => {
        await rename("claims_away", "claims");
        await db.end();
      });
      const r = await backlog(["to-store"]);
      expect(r.err).toMatch(/^backlog: .*claims/);
      expect(r.status).toBe(1);
      expect(storeCommits()).toBe(0);
    });

    it("while the hub is down: this machine can't tell what the others run (RISA-1827)", async () => {
      commitPlans("a");
      const tip = originTip();
      // Its own home: the hub reads as down for a while after, by a file there. Nothing listens on port 1.
      env.HOME = join(root, "outage-home");
      env.RISA_HUB_URL = "postgres://fleet@127.0.0.1:1/fleet";
      const r = await backlog(["to-store"]);
      expect(r.err).toContain("claims");
      expect(r.status).toBe(1);
      expect([originTip(), storeCommits()]).toEqual([tip, 0]);
    });

    it("when the store already holds a backlog", async () => {
      seedStore({ "sample/backlog.md": "# Backlog\n" });
      const storeTip = git(store, "rev-parse", "main");
      refused(await backlog(["to-store"]), [store, "sample/backlog.md"], originTip(), 1);
      expect(git(store, "rev-parse", "main")).toBe(storeTip);
    });
  });

  it("refuses a write on a checkout that hasn't pulled the move, then takes it after the pickup", async () => {
    const other = cloneOrigin("other");
    expect((await backlog(["to-store"])).status).toBe(0);
    const tip = originTip();
    const storeTip = git(store, "rev-parse", "main");
    const otherTip = git(other, "rev-parse", "dev");

    const set = ["set", "B-1", "title=Timeline jumps when scrolling fast"];
    const stale = await backlog(set, { at: other, clones: "clones-other" });
    expect(stale.err).toEqual(lineWith(store, "dev-sync"));
    expect(stale.status).toBe(1);
    expect(git(other, "rev-parse", "dev")).toBe(otherTip);
    expect(git(other, "status", "--porcelain")).toBe("");
    expect(originTip()).toBe(tip);
    expect(git(store, "rev-parse", "main")).toBe(storeTip);

    git(other, "pull", "-q", "--ff-only", "origin", "dev");
    const after = await backlog(set, { at: other, clones: "clones-other" });
    expect(after.err).toBe("");
    expect(after.status).toBe(0);
    expect(git(store, "show", "main:sample/backlog.md")).toContain(
      "### B-1 · bug · Timeline jumps when scrolling fast",
    );
    expect(originTip()).toBe(tip);
  });

  it("has the doctor name a backlog commit made before the move and never pushed as stranded", async () => {
    const other = cloneOrigin("other");
    expect(
      (await backlog(["note", "B-1", "seen on Safari"], { at: other, clones: "clones-other" })).status,
    ).toBe(0);
    const stranded = git(other, "rev-parse", "dev");
    expect(git(other, "rev-list", "--count", "origin/dev..dev")).toBe("1");
    // Before the move the doctor has nothing to say about it.
    expect((await backlog(["doctor"], { at: other, clones: "clones-other" })).out).not.toContain("stranded");

    expect((await backlog(["to-store"])).status).toBe(0);
    const doctor = await backlog(["doctor"], { at: other, clones: "clones-other" });
    expect(doctor.status).toBe(1);
    expect(doctor.out).toEqual(lineWith(stranded.slice(0, 7), "chore(backlog): B-1: note", "origin/dev"));
    expect(doctor.out).toEqual(lineWith(store, "stranded"));
  });
});

describe("the config the move writes", () => {
  it.each([
    [
      "on its own lines",
      '{\n  "name": "s",\n  "inbox": {\n    "repo": "git@x:a/b.git"\n  }\n}\n',
      '{\n  "name": "s",\n  "inbox": {\n    "repo": "git@x:a/b.git",\n    "planning": true\n  }\n}\n',
    ],
    [
      "on one line",
      '{ "inbox": { "repo": "git@x:a/b.git" }, "name": "s" }',
      '{ "inbox": { "repo": "git@x:a/b.git", "planning": true }, "name": "s" }',
    ],
    [
      "set false",
      '{ "inbox": { "repo": "a}b", "planning": false } }',
      '{ "inbox": { "repo": "a}b", "planning": true } }',
    ],
  ])("sets inbox.planning when the group is %s, the rest as written", (_what, text, out) => {
    expect(withPlanning(text)).toBe(out);
  });

  // RISA-1267: Caretook's risa.json has a `roles.inbox` group before its own `inbox`,
  // which the edit used to find first, so the whole file was written again and
  // prettier's one-line arrays and groups came out expanded.
  it("keeps a prettier-clean config clean, changing only the planning line", async () => {
    const text = [
      "{",
      '  "name": "s",',
      '  "roles": {',
      '    "inbox": { "additions": "docs/agents/inbox.md" },',
      '    "loop": { "additions": "docs/agents/loop.md" }',
      "  },",
      '  "branches": { "trunk": "dev", "protected": ["main", "staging"] },',
      '  "inbox": { "repo": "git@x:a/b.git" }',
      "}",
      "",
    ].join("\n");
    expect(await prettier.check(text, { parser: "json" })).toBe(true);
    const out = withPlanning(text);
    const lines = text.split("\n");
    expect(out.split("\n")).toEqual(
      lines.map((l) =>
        l.startsWith('  "inbox"') ? '  "inbox": { "repo": "git@x:a/b.git", "planning": true }' : l,
      ),
    );
    expect(await prettier.check(out, { parser: "json" })).toBe(true);
    expect(JSON.parse(out).roles.inbox).toEqual({ additions: "docs/agents/inbox.md" });
  });

  it("finds the inbox group past nested groups and braces in strings", async () => {
    const text =
      '{ "a": { "inbox": { "x": 1 } }, "s": "}{\\"inbox\\": {", "inbox": { "n": [1, { "k": 2 }], "planning": false } }';
    expect(withPlanning(text)).toBe(text.replace('"planning": false', '"planning": true'));
  });
});
