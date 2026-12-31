// commands/new.sh with inbox.planning: a prd worktree pulls a store topic's plan (excluded from
// git) and a plan worktree of a topic in neither place starts as an empty store copy; a failed
// pull warns. A fixes-* prd worktree of a topic in neither place starts its plan in the store as
// the fixes plan skeleton, saved; one the repo holds pulls nothing, one the store holds (or that
// to-store moved there) pulls the store's copy (RISA-1233). A planner's start flags its row draft
// and stamps the draft's start (a reopen keeps the stamp; a standing row is left as it is); a
// store topic's planner is detached at the trunk with no plan branch, a repo topic's on
// plan/<topic>, and rm.sh removes a detached one, refusing over an unsaved plan edit (RISA-1280).
// Apart from new.test.mjs, so the two run side by side (RISA-5599).
// Tests ./new.sh
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_NAME } from "../config/config.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { BRANCH } from "../store/private-store-read.ts";
import { hubCall } from "../store/hub.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub, linkHubClients } from "../test-support/test-hub.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { copyFixture, removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

// The cases' node starts share one compile cache (CI's own where it set one): a start is a dozen of
// them, half of each one's CPU spent compiling (RISA-5599).
const compileCache = useCompileCache();

describe("commands/new.sh slice of a store topic (inbox.planning)", () => {
  // A temp bare repo stands in for the private store, holding topic s's plan and PRD
  // (`sample/s-plan.md`, `-prd.md`); the repo has neither, and its clones folder is the
  // test's (RISA_INBOX_STORE), so nothing reads ~/.risa.
  const STORE_PLAN = `# Plan: S

## Slice 1: From the store

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;
  const STORE_PRD = "# PRD: S\n";
  // The store's backlog (inbox.planning keeps it there): the registry a planner's start writes.
  const STORE_BACKLOG = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`s\` | — | — | — | the store topic |
| \`q\` | draft | — | — | a store topic being planned |
| \`steady\` | standing | — | — | a standing topic |
| \`fixes-lamp\` | standing | — | — | standing fixes |
| \`fixes-shade\` | standing | — | — | standing fixes |
| \`fixes-m\` | standing, builder-fable | — | — | standing fixes |
| \`fixes-ui-8\` | — | — | — | numbered fixes |
| \`fixes-ui-9\` | — | — | — | numbered fixes |

## Items
`;
  const STORE_Q_PLAN = "# Plan: Q\n";
  const STORE_FIXES_PLAN = "# Plan: fixes-shade\n\n## Status\n";
  const STORE_MOVED_PLAN = "# Plan: fixes-m (the store's)\n";
  let root, main, loops, env, storeRemote;
  const newSh = (args, extraEnv = {}) => runNewSh(main, { ...env, ...extraEnv }, args);
  const newSlice = (topic, n) => newSh(["slice", topic, String(n)]);
  /** The file at PATH as the store's remote holds it: git's own read, no command of Risa's. */
  const stored = (path) =>
    String(
      runGroup("git", ["--git-dir", storeRemote, "show", `${BRANCH}:sample/${path}`], { encoding: "utf8" })
        .stdout,
    );
  /** TOPIC's flags in the store's registry, [] for none; a topic with no row fails. */
  const flagsOf = (topic) => {
    const row = stored("backlog.md")
      .split("\n")
      .find((l) => l.startsWith(`| \`${topic}\` |`));
    expect(row, `${topic}'s row`).toBeDefined();
    const cell = String(row).split("|")[2].trim();
    return cell === "—" ? [] : cell.split(", ");
  };

  const identity = {
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  /** The repo and the store every case has a copy of its own of, and the store's path in it. */
  let built;
  const storeIn = (dir) => join(dir, "store.git");
  beforeAll(async () => {
    built = realpathSync(tempDir("new-sh-store-built-"));
    gitInit(["-q", "--bare", storeIn(built)]);
    const repo = join(built, "repo");
    makeRepo(repo, {
      tool: true,
      config: (raw) => ({ ...raw, name: "sample", inbox: { repo: storeIn(built), planning: true } }),
    });
    git(repo, "checkout", "-q", "-b", "prd/s");
    const { storeFor } = await import("../store/private-store-write.ts");
    const prev = Object.fromEntries(Object.keys(identity).map((k) => [k, process.env[k]]));
    Object.assign(process.env, identity);
    try {
      const seed = {
        "sample/s-plan.md": STORE_PLAN,
        "sample/s-prd.md": STORE_PRD,
        "sample/q-plan.md": STORE_Q_PLAN,
        "sample/fixes-shade-plan.md": STORE_FIXES_PLAN,
        "sample/fixes-m-plan.md": STORE_MOVED_PLAN,
        "sample/backlog.md": STORE_BACKLOG,
      };
      const seeding = tempDir("new-sh-store-seed-");
      const store = storeFor(storeIn(built), { env: { RISA_INBOX_STORE: seeding } });
      store.writeFiles(Object.keys(seed), () => seed, "seed", { log: () => {} });
    } finally {
      for (const [k, v] of Object.entries(prev))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
  beforeEach(() => {
    root = copyFixture(built, "new-sh-store-", ["repo"]);
    main = join(root, "repo");
    loops = join(main, ".loops");
    storeRemote = storeIn(root);
    // The config, committed, names the copy's own store, on the trunk as on the topic's branch.
    const config = join(main, CONFIG_NAME);
    writeFileSync(config, readFileSync(config, "utf8").replaceAll(storeIn(built), storeRemote));
    git(main, "commit", "-q", "-am", "chore: the copy's store");
    git(main, "branch", "-f", "dev", "prd/s");
    env = newShEnv(root, {
      ...compileCache(root),
      ...identity,
      TRUNK: "dev",
      BACKLOG_BY: "",
      BACKLOG_PICKUP: "off",
      RISA_CONFIG: config,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MAX_PRDS: "20",
    });
  });
  afterEach(() => removeTemp(root));

  it("cuts slice 1 from the store's plan and pulls the plan and PRD into its worktree, clean; refuses a slice that plan has no section for, naming the store", () => {
    const none = newSlice("s", 2);
    expect(none.status, none.out).toBe(1);
    expect(none.out).toEqual(lineWith(/^refused: /, "s-2", '"Slice 2"', "s-plan.md"));
    expect(git(main, "branch", "--list", "slice/s/2")).toBe("");
    expect(existsSync(join(loops, "s-2"))).toBe(false);
    const r = newSlice("s", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toEqual(lineWith(/\bslice 1\b.*\bStack: no\b/));
    expect(r.out).toEqual(lineWith(/\bsonnet\b.*\bModel\b/));
    const wt = join(loops, "s-1");
    expect(git(wt, "branch", "--show-current")).toBe("slice/s/1");
    expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
    expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
    expect(git(wt, "status", "--porcelain")).toBe("");
  });

  /** A branch off dev whose commits write (then, with MOVED, remove) plans/<topic>-plan.md. */
  const planBranch = (name, topic, { moved = false } = {}) => {
    const tmp = join(root, `tmp-${name}`);
    git(main, "worktree", "add", "-q", "-b", name, tmp, "dev");
    mkdirSync(join(tmp, "plans"), { recursive: true });
    writeFileSync(join(tmp, "plans", `${topic}-plan.md`), `# Plan: ${topic} (the repo's)\n`);
    // -f: a store topic's pulled plan files are excluded in the shared info/exclude.
    git(tmp, "add", "-f", ".");
    git(tmp, "commit", "-q", "--no-verify", "-m", "docs: plan");
    if (moved) {
      git(tmp, "rm", "-q", `plans/${topic}-plan.md`);
      git(tmp, "commit", "-q", "--no-verify", "-m", "docs: to-store");
    }
    git(main, "worktree", "remove", "--force", tmp);
  };
  const inWt = (wt, script, ...args) =>
    runGroup("node", [join(main, script), ...args], { cwd: wt, env, encoding: "utf8" });

  it("starts a new fixes topic's plan in the store: the skeleton, excluded from git, saved (RISA-1233), and marks its row builder as the worktree opens (RISA-4691)", () => {
    const r = newSh(["--no-stack", "prd", "fixes-lamp"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("new store topic: fixes-lamp");
    expect(r.out).not.toMatch(/Warning: plans (pull|save)|nothing to pull/);
    expect(r.out).not.toContain("couldn't be read");
    expect(flagsOf("fixes-lamp")).toEqual(["standing", "builder"]);
    expect(r.out).toContain("-- --model opus --remote-control prd-fixes-lamp ");
    const wt = join(loops, "fixes-lamp");
    const plan = readFileSync(join(wt, "plans/fixes-lamp-plan.md"), "utf8");
    expect(plan).toMatch(/^# Plan: fixes-lamp\n/);
    for (const part of ["## Status", "**From the user:**", "**Landing mode:**", "## How to run this plan"])
      expect(plan).toContain(part);
    expect(plan).toContain("| Slice | Wave | Item | Model | State | Merge into `prd/fixes-lamp` |");
    expect(plan).toMatch(/^\| -+ \| -+ \| -+ \| -+ \| -+ \| -+ \|$/m);
    expect(git(wt, "status", "--porcelain")).toBe("");
    const status = inWt(wt, "loops/commands/backlog-front.ts", "plans", "status", "fixes-lamp");
    expect(status.stdout.trim(), status.stderr).toBe("saved");
    expect(stored("fixes-lamp-plan.md")).toBe(plan);
    const next = inWt(wt, "loops/planning/status-trim.ts", "fixes-lamp", "--next");
    expect(next.status, `${next.stdout}${next.stderr}`).toBe(0);
    expect(next.stdout.trim()).toBe("1");
  });

  it("marks a numbered fix topic's row builder, at its planner's start, no draft, and at its own (RISA-6282)", () => {
    const planned = newSh(["plan", "fixes-ui-8"]);
    expect(planned.status, planned.out).toBe(0);
    expect(flagsOf("fixes-ui-8")).toEqual(["builder"]);
    const started = newSh(["--no-stack", "prd", "fixes-ui-9"]);
    expect(started.status, started.out).toBe(0);
    expect(flagsOf("fixes-ui-9")).toEqual(["builder"]);
  });

  it("pulls nothing for a fixes topic the repo holds", () => {
    planBranch("with-fixes-r", "fixes-r");
    const repo = newSh(["--no-stack", "--base", "with-fixes-r", "prd", "fixes-r"]);
    expect(repo.status, repo.out).toBe(0);
    expect(repo.out).toMatch(/nothing to pull: fixes-r\b.*\brepo\b/);
    expect(repo.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-r/plans/fixes-r-plan.md"), "utf8")).toBe(
      "# Plan: fixes-r (the repo's)\n",
    );
  });

  it("pulls the store's copy of a fixes topic's plan, and leaves its row where its branch holds unlanded code (RISA-4691)", () => {
    planBranch("prd/fixes-shade", "other"); // a commit of its own, never landed
    const store = newSh(["--no-stack", "prd", "fixes-shade"]);
    expect(store.status, store.out).toBe(0);
    expect(flagsOf("fixes-shade")).toEqual(["standing"]);
    expect(store.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-shade/plans/fixes-shade-plan.md"), "utf8")).toBe(STORE_FIXES_PLAN);
    expect(git(join(loops, "fixes-shade"), "status", "--porcelain")).toBe("");
  });

  it("warns when the pull fails (the store's clone can't be made) and still makes the worktree", () => {
    // The clones folder is a file: no clone, so the store can't be read and the pull fails.
    const blocked = join(root, "clones-blocked");
    writeFileSync(blocked, "not a folder\n");
    const r = newSh(["--no-stack", "prd", "w"], { RISA_INBOX_STORE: blocked });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Warning: plans pull w failed:");
    // Its row is in that store too: a fix topic left unmarked says so (RISA-4691).
    expect(r.out).toContain("w's row couldn't be read");
    expect(git(join(loops, "w"), "branch", "--show-current")).toBe("prd/w");
  });

  describe("a planner's start (RISA-1280)", () => {
    const skeptic = () => join(root, "skeptic");
    // The starts are stamped on the hub, the project having a private store.
    /** @type {Awaited<ReturnType<typeof freshHub>>} */ let hub;
    let hubRoot = "";
    beforeAll(async () => {
      hubRoot = tempDir("new-sh-store-hub-");
      hub = await freshHub(join(hubRoot, "hub"));
    });
    afterAll(async () => {
      await hub.drop();
      removeTemp(hubRoot);
    });
    beforeEach(() => {
      linkHubClients(root);
      cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
      writeFileSync(join(main, ".git/info/exclude"), "db/migrations/\n");
    });
    const own = () => ({ RISA_SKEPTIC_DIR: skeptic(), RISA_HUB_URL: hub.url });
    const starts = (/** @type {string} */ op, /** @type {any} */ args) =>
      hubCall(op, { project: "sample", ...args }, { env: { ...process.env, RISA_HUB_URL: hub.url } });
    const rmSh = (name) => runNewSh(main, { ...env, ...own() }, [name], "loops/commands/rm.sh");
    const stamp = (topic) => starts("skeptic.planStartOf", { topic });

    it("checks a store topic out detached at the trunk, no plan branch, its row a draft, the start stamped (RISA-1280)", () => {
      const r = newSh(["plan", "s"], own());
      expect(r.status, r.out).toBe(0);
      const wt = join(loops, "plan-s");
      expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(wt, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
      expect(git(main, "branch", "--list", "plan/s")).toBe("");
      expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
      expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
      expect(git(wt, "status", "--porcelain")).toBe("");
      // Not builder: its stored plan has slices (RISA-4691).
      expect(flagsOf("s")).toEqual(["draft"]);
      expect(stamp("s")).toEqual(expect.any(String));
    });

    it("refuses to remove a detached checkout with an unsaved plan edit, removes it once saved, and a reopen, detached though the trunk holds its plan too, keeps the stamp and the one draft flag", () => {
      // A planner's checkout as its start leaves it, made by hand: a start is the case above's (RISA-3884).
      const wt = join(loops, "plan-q");
      git(main, "worktree", "add", "-q", "--detach", wt, "dev");
      const pulled = inWt(wt, "loops/commands/backlog-front.ts", "plans", "pull", "q");
      expect(pulled.status, `${pulled.stdout}${pulled.stderr}`).toBe(0);
      const first = "2026-01-05T08:00:00.000Z";
      starts("skeptic.planStart", { topic: "q", at: first });

      const path = join(wt, "plans/q-plan.md");
      writeFileSync(path, `${STORE_Q_PLAN}\nan unsaved line\n`);
      const refused = rmSh("plan-q");
      expect(refused.status, refused.out).not.toBe(0);
      expect(refused.out).toContain("unsaved plan edits");
      expect(existsSync(wt)).toBe(true);
      writeFileSync(path, STORE_Q_PLAN);
      const gone = rmSh("plan-q");
      expect(gone.status, gone.out).toBe(0);
      expect(existsSync(wt)).toBe(false);
      expect(gone.out).not.toMatch(/error|fatal/i);

      // The trunk holds a plan of it by now, and the store's still goes first (planHome: store).
      planBranch("with-q", "q");
      const again = newSh(["--base", "with-q", "plan", "q"], own());
      expect(again.status, again.out).toBe(0);
      expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(main, "branch", "--list", "plan/q")).toBe("");
      expect(stamp("q")).toBe(first);
      expect(flagsOf("q").filter((f) => f === "draft")).toHaveLength(1);
    });

    it("keeps a repo topic's planner on plan/<topic>, its row a draft", () => {
      planBranch("with-r", "r");
      const r = newSh(["--base", "with-r", "plan", "r"], own());
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, "plan-r"), "branch", "--show-current")).toBe("plan/r");
      expect(flagsOf("r")).toContain("draft");
    });

    it("starts a topic in neither place as an empty store copy, the preferences the repo's, a standing row's flags left as they are", () => {
      const r = newSh(["plan", "steady"], own());
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("new store topic: steady");
      // The store holds no preferences here: the repo home, nothing pulled.
      expect(r.out).toMatch(/nothing to pull: .*\bpreferences\b/);
      expect(r.out).not.toContain("Warning: prefs pull");
      const status = inWt(
        join(loops, "plan-steady"),
        "loops/commands/backlog-front.ts",
        "plans",
        "status",
        "steady",
      );
      expect(status.status, `${status.stdout}${status.stderr}`).toBe(0);
      // No file anywhere yet: not saved, the first save named (RISA-1643).
      expect(status.stdout.trim()).not.toBe("saved");
      expect(status.stdout).toContain("plans save steady");
      expect(flagsOf("steady")).toEqual(["standing"]);
      expect(stamp("steady")).toBeNull();
    });

    it("marks a new topic's row builder, with nothing set, and its prompt asks for parts (RISA-4691)", () => {
      const r = newSh(["plan", "lamp"], own());
      expect(r.status, r.out).toBe(0);
      expect(flagsOf("lamp")).toEqual(["draft", "builder"]);
      // The prompt's words, which the tool repo's copy of loops/ leaves out, and the prompt.sh it stubs.
      const words = readdirSync(join(import.meta.dirname, "../roles/words"));
      copyLoops(main, {
        roots: [],
        extra: ["prompt.sh", ...words.map((f) => `roles/words/${f}`)],
        shell: false,
      });
      const prompt = runNewSh(main, { ...env, ...own() }, ["plan", "lamp"], "loops/prompt.sh");
      expect(prompt.status, prompt.out).toBe(0);
      expect(prompt.stdout).toContain("with no slices");
    });

    it("leaves a new topic with the setting off (RISA-4691)", () => {
      const off = join(root, "machine-off.json");
      writeFileSync(off, JSON.stringify({ repos: [], builder: { default: false } }));
      // The program each start asks; a start told to leave a row is the standing topic's, below, and
      // what else leaves one is planning/builder-default.test.mjs's.
      const asked = (machine) => {
        const none = join(root, "no-plan.md");
        const r = runGroup(
          "node",
          [join(main, "loops/commands/builder-default.ts"), "plan", "bulb", main, "-", none],
          { cwd: main, env: { ...env, ...machine }, encoding: "utf8" },
        );
        expect(r.status, r.stderr).toBe(0);
        return r.stdout;
      };
      expect(asked({ RISA_MACHINE_CONFIG: off })).toEqual(lineWith(/^leave\b.*\bbuilder\.default\b/));
      expect(asked({})).toMatch(/^mark /);
    });
  });

  it("marks nothing and says so when the plan can't be pulled, and still opens, a builder-fable topic's opening line on Fable (RISA-4691, RISA-5141)", () => {
    // plans is a file on this base: the store's plan has no folder to go in, so its pull fails.
    const tmp = join(root, "tmp-plans-file");
    git(main, "worktree", "add", "-q", "-b", "plans-file", tmp, "dev");
    rmSync(join(tmp, "plans"), { recursive: true, force: true });
    writeFileSync(join(tmp, "plans"), "not a folder\n");
    git(tmp, "add", "-A");
    git(tmp, "commit", "-q", "--no-verify", "-m", "docs: no plans folder");
    git(main, "worktree", "remove", "--force", tmp);
    const r = newSh(["--no-stack", "--base", "plans-file", "prd", "fixes-m"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Warning: plans pull fixes-m failed:");
    expect(r.out).toContain("isn't marked builder");
    expect(flagsOf("fixes-m")).toEqual(["standing", "builder-fable"]);
    expect(r.out).toContain("-- --model fable --remote-control prd-fixes-m ");
  });
});
