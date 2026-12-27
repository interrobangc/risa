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
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

// The cases' node starts share one compile cache (CI's own where it set one): a start is a dozen of
// them, half of each one's CPU spent compiling (RISA-5599).
const compileCache = process.env.NODE_COMPILE_CACHE ? () => ({}) : useCompileCache();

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

## Items
`;
  const STORE_T_PLAN = "# Plan: T\n";
  const STORE_FIXES_PLAN = "# Plan: fixes-s\n\n## Status\n";
  const STORE_MOVED_PLAN = "# Plan: fixes-m (the store's)\n";
  let root, main, loops, env;
  const newSh = (args, extraEnv = {}) => runNewSh(main, { ...env, ...extraEnv }, args);
  const newSlice = (topic, n) => newSh(["slice", topic, String(n)]);

  beforeAll(async () => {
    root = realpathSync(tempDir("new-sh-store-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    const storeRemote = join(root, "store.git");
    gitInit(["-q", "--bare", storeRemote]);
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    env = newShEnv(root, {
      ...compileCache(root),
      ...identity,
      TRUNK: "dev",
      BACKLOG_BY: "",
      BACKLOG_PICKUP: "off",
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MAX_PRDS: "20",
    });
    env.RISA_CONFIG = makeRepo(main, {
      tool: true,
      config: (raw) => ({ ...raw, name: "sample", inbox: { repo: storeRemote, planning: true } }),
    });
    git(main, "branch", "prd/s");
    git(main, "checkout", "-q", "prd/s");
    const { storeFor } = await import("../store/private-store-write.ts");
    const prev = Object.fromEntries(Object.keys(identity).map((k) => [k, process.env[k]]));
    Object.assign(process.env, identity);
    try {
      const seed = {
        "sample/s-plan.md": STORE_PLAN,
        "sample/s-prd.md": STORE_PRD,
        "sample/t-plan.md": STORE_T_PLAN,
        "sample/fixes-s-plan.md": STORE_FIXES_PLAN,
        "sample/fixes-m-plan.md": STORE_MOVED_PLAN,
        "sample/backlog.md": STORE_BACKLOG,
      };
      const store = storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(root, "clones-seed") } });
      store.writeFiles(Object.keys(seed), () => seed, "seed", { log: () => {} });
    } finally {
      for (const [k, v] of Object.entries(prev))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("cuts slice 1 from the store's plan and pulls the plan and PRD into its worktree, clean", () => {
    const r = newSlice("s", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("plan: slice 1 says Stack: no");
    expect(r.out).toContain("spawn its agent on sonnet (the plan's Model field)");
    const wt = join(loops, "s-1");
    expect(git(wt, "branch", "--show-current")).toBe("slice/s/1");
    expect(readFileSync(join(wt, "plans/s-plan.md"), "utf8")).toBe(STORE_PLAN);
    expect(readFileSync(join(wt, "plans/s-prd.md"), "utf8")).toBe(STORE_PRD);
    expect(git(wt, "status", "--porcelain")).toBe("");
  });

  it("refuses a slice the store's plan has no section for, naming the store", () => {
    const r = newSlice("s", 2);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(
      'refused: slice s-2: no "Slice 2" section in the saved plan (inbox store: s-plan.md)',
    );
    expect(git(main, "branch", "--list", "slice/s/2")).toBe("");
    expect(existsSync(join(loops, "s-2"))).toBe(false);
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

  it("starts a new fixes topic's plan in the store: the skeleton, excluded from git, saved (RISA-1233)", () => {
    const r = newSh(["--no-stack", "prd", "fixes-n"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("new store topic: fixes-n");
    expect(r.out).not.toMatch(/Warning: plans (pull|save)|nothing to pull/);
    const wt = join(loops, "fixes-n");
    const plan = readFileSync(join(wt, "plans/fixes-n-plan.md"), "utf8");
    expect(plan).toMatch(/^# Plan: fixes-n\n/);
    for (const part of ["## Status", "**From the user:**", "**Landing mode:**", "## How to run this plan"])
      expect(plan).toContain(part);
    expect(plan).toContain("| Slice | Wave | Item | Model | State | Merge into `prd/fixes-n` |");
    expect(plan).toMatch(/^\| -+ \| -+ \| -+ \| -+ \| -+ \| -+ \|$/m);
    expect(git(wt, "status", "--porcelain")).toBe("");
    const status = inWt(wt, "loops/commands/backlog-front.ts", "plans", "status", "fixes-n");
    expect(status.stdout.trim(), status.stderr).toBe("saved");
    const show = inWt(main, "loops/commands/backlog-front.ts", "plans", "show", "fixes-n", "plan");
    expect(show.stdout, show.stderr).toBe(plan);
    const next = inWt(wt, "loops/planning/status-trim.ts", "fixes-n", "--next");
    expect(next.status, `${next.stdout}${next.stderr}`).toBe(0);
    expect(next.stdout.trim()).toBe("1");
  });

  it("pulls nothing for a fixes topic the repo holds, and the store's copy for one the store holds", () => {
    planBranch("with-fixes-r", "fixes-r");
    const repo = newSh(["--no-stack", "--base", "with-fixes-r", "prd", "fixes-r"]);
    expect(repo.status, repo.out).toBe(0);
    expect(repo.out).toContain("nothing to pull: fixes-r's plan is in the repo");
    expect(repo.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-r/plans/fixes-r-plan.md"), "utf8")).toBe(
      "# Plan: fixes-r (the repo's)\n",
    );
    const status = inWt(
      join(loops, "fixes-r"),
      "loops/commands/backlog-front.ts",
      "plans",
      "status",
      "fixes-r",
    );
    expect(status.stdout.trim()).toBe("in the repo");

    const store = newSh(["--no-stack", "prd", "fixes-s"]);
    expect(store.status, store.out).toBe(0);
    expect(store.out).not.toContain("new store topic");
    expect(readFileSync(join(loops, "fixes-s/plans/fixes-s-plan.md"), "utf8")).toBe(STORE_FIXES_PLAN);
    expect(git(join(loops, "fixes-s"), "status", "--porcelain")).toBe("");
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
    const own = () => ({ RISA_SKEPTIC_DIR: skeptic(), RISA_HUB_URL: "" });
    const rmSh = (name) => runNewSh(main, { ...env, ...own() }, [name], "loops/commands/rm.sh");
    const row = (topic) => {
      const r = inWt(main, "loops/commands/backlog-front.ts", "prd", "show", topic, "--json");
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout);
    };
    const stamp = (topic) => readFileSync(join(skeptic(), `plan-start-${topic}`), "utf8");

    // One story in two cases, so neither holds two planner starts and a removal (RISA-3884).
    let first;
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
      expect(row("s").flags).toEqual(["draft"]);
      first = stamp("s");
    });

    it("removes a detached checkout, and a reopen keeps the stamp and the one draft flag", () => {
      const wt = join(loops, "plan-s");
      const gone = rmSh("plan-s");
      expect(gone.status, gone.out).toBe(0);
      expect(existsSync(wt)).toBe(false);
      expect(gone.out).not.toMatch(/error|fatal/i);

      const again = newSh(["plan", "s"], own());
      expect(again.status, again.out).toBe(0);
      expect(stamp("s")).toBe(first);
      expect(row("s").flags.filter((f) => f === "draft")).toHaveLength(1);
    });

    it("refuses to remove a detached plan checkout with an unsaved plan edit", () => {
      const wt = join(loops, "plan-s");
      const path = join(wt, "plans/s-plan.md");
      writeFileSync(path, `${STORE_PLAN}\nan unsaved line\n`);
      const r = rmSh("plan-s");
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("unsaved plan edits");
      expect(existsSync(wt)).toBe(true);
      writeFileSync(path, STORE_PLAN);
      expect(rmSh("plan-s").status).toBe(0);
    });

    it("checks out detached a topic whose plan the trunk holds but the store holds too (planHome: store)", () => {
      planBranch("with-t", "t");
      const r = newSh(["--base", "with-t", "plan", "t"], own());
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, "plan-t"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
      expect(git(main, "branch", "--list", "plan/t")).toBe("");
    });

    it("keeps a repo topic's planner on plan/<topic>, its row a draft", () => {
      planBranch("with-r", "r");
      const r = newSh(["--base", "with-r", "plan", "r"], own());
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, "plan-r"), "branch", "--show-current")).toBe("plan/r");
      expect(row("r").flags).toContain("draft");
    });

    it("starts a topic in neither place as an empty store copy, the preferences the repo's, a standing row's flags left as they are", () => {
      const add = inWt(main, "loops/commands/backlog-front.ts", "prd", "add", "steady", "flags=standing");
      expect(add.status, add.stderr).toBe(0);
      const r = newSh(["plan", "steady"], own());
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("new store topic: steady");
      // The store holds no preferences here: the repo home, nothing pulled.
      expect(r.out).toContain("nothing to pull: the repo holds the preferences");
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
      expect(row("steady").flags).toEqual(["standing"]);
      expect(existsSync(join(skeptic(), "plan-start-steady"))).toBe(false);
    });

    it("marks a new topic's row builder, with nothing set, and its prompt asks for parts (RISA-4691)", () => {
      const r = newSh(["plan", "lamp"], own());
      expect(r.status, r.out).toBe(0);
      expect(row("lamp").flags).toEqual(["draft", "builder"]);
      // The prompt's words, which the tool repo's copy of loops/ leaves out, and the prompt.sh it stubs.
      const words = readdirSync(join(import.meta.dirname, "../roles/words"));
      copyLoops(main, {
        roots: [],
        extra: ["prompt.sh", ...words.map((f) => `roles/words/${f}`)],
        shell: false,
      });
      const prompt = runNewSh(main, { ...env, ...own() }, ["plan", "lamp"], "loops/prompt.sh");
      expect(prompt.status, prompt.out).toBe(0);
      expect(prompt.stdout).toContain("A builder topic's plan");
    });

    it("leaves a topic marked slices (RISA-4691)", () => {
      setRows("add", "shade", "flags=slices");
      const kept = newSh(["plan", "shade"], own());
      expect(kept.status, kept.out).toBe(0);
      expect(row("shade").flags).toEqual(["slices", "draft"]);
    });

    it("leaves a new topic with the setting off (RISA-4691)", () => {
      const off = join(root, "machine-off.json");
      writeFileSync(off, JSON.stringify({ repos: [], builder: { default: false } }));
      const r = newSh(["plan", "bulb"], { ...own(), RISA_MACHINE_CONFIG: off });
      expect(r.status, r.out).toBe(0);
      expect(row("bulb").flags).toEqual(["draft"]);
    });
  });

  const setRows = (...args) => {
    const r = inWt(main, "loops/commands/backlog-front.ts", "prd", ...args);
    expect(r.status, r.stderr).toBe(0);
  };

  const flagsOf = (topic) =>
    JSON.parse(inWt(main, "loops/commands/backlog-front.ts", "prd", "show", topic, "--json").stdout).flags;

  it("marks a standing topic's row builder as its worktree opens (RISA-4691)", () => {
    setRows("add", "fixes-lamp", "flags=standing");
    const fresh = newSh(["--no-stack", "prd", "fixes-lamp"]);
    expect(fresh.status, fresh.out).toBe(0);
    expect(fresh.out).not.toContain("couldn't be read");
    expect(flagsOf("fixes-lamp")).toEqual(["standing", "builder"]);
    expect(fresh.out).toContain("-- --model opus --remote-control prd-fixes-lamp ");
  });

  it("prints a builder-fable topic's opening line on Fable (RISA-5141)", () => {
    setRows("add", "fixes-glow", "flags=standing,builder-fable");
    const fresh = newSh(["--no-stack", "prd", "fixes-glow"]);
    expect(fresh.status, fresh.out).toBe(0);
    expect(fresh.out).toContain("-- --model fable --remote-control prd-fixes-glow ");
  });

  it("leaves a standing topic whose branch holds unlanded code (RISA-4691)", () => {
    setRows("add", "fixes-shade", "flags=standing");
    planBranch("prd/fixes-shade", "other"); // a commit of its own, never landed
    const held = newSh(["--no-stack", "prd", "fixes-shade"]);
    expect(held.status, held.out).toBe(0);
    expect(flagsOf("fixes-shade")).toEqual(["standing"]);
  });

  it("marks nothing and says so when the plan can't be pulled, and still opens (RISA-4691)", () => {
    setRows("add", "fixes-m", "flags=standing");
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
    expect(flagsOf("fixes-m")).toEqual(["standing"]);
  });
});
