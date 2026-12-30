// The plan's home: a temp bare repo stands in for the private store, each clone's
// folder is the test's own (RISA_INBOX_STORE), the configs are temp files and the
// main checkout a temp repo, so nothing reads ~/.risa.
import { execFileSync } from "node:child_process";
import { lineWith } from "../test-support/line-with.ts";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, planningStore } from "../config/config.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { BRANCH, WRITE_LOCK } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import {
  planFile,
  planFileIn,
  planHome,
  planPath,
  planText,
  publishedPlan,
  storeTopics,
  writePlans,
} from "./plan-home.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const quiet = () => {};

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {Record<string, string | undefined>} */ let env;
const saved = { ...process.env };

const store = () => storeFor(remote, { env });
const onRemote = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
const commits = () => Number(onRemote("rev-list", "--count", BRANCH));
const touched = (sha) =>
  onRemote("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha).split("\n").sort();

/** The sample config with INBOX as its `inbox` group (undefined: none), loaded from a temp file. */
const configWith = (inbox) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  if (inbox === undefined) delete raw.inbox;
  else raw.inbox = inbox;
  const path = join(root, "cfg.json");
  writeFileSync(path, JSON.stringify(raw));
  return loadConfig({ path }).config;
};
const planned = () => configWith({ repo: remote, planning: true });

/** A main checkout with FILES (relative path: text) committed on its HEAD. */
const mainWith = (files) => {
  const main = join(root, "main");
  execFileSync("git", ["init", "-q", main]);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(main, rel, ".."), { recursive: true });
    writeFileSync(join(main, rel), text);
  }
  execFileSync("git", ["-C", main, "add", "-A"]);
  execFileSync("git", ["-C", main, "commit", "-q", "-m", "plans"]);
  return main;
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("plan-home-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  env = { ...process.env, RISA_INBOX_STORE: join(root, "clones") };
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("the planning folder", () => {
  it("is the store name's folder, with the setting", () => {
    expect(planningStore(planned())?.folder).toBe("sample");
    expect(planningStore(configWith({ repo: remote, file: "other.md", planning: true }))?.folder).toBe(
      "other",
    );
    expect(planPath(planned(), "t", "plan")).toBe("sample/t-plan.md");
    expect(planPath(configWith(undefined), "t", "plan")).toBeNull();
  });
});

describe("planHome", () => {
  it("is the repo without the setting, with it and nothing in the store, and the store once it holds the plan", () => {
    expect(planHome(configWith(undefined), "t", { env })).toBe("repo");
    expect(planHome(planned(), "t", { env })).toBe("repo");
    store().write("sample/t-plan.md", () => "# Plan\n", "plan", { log: quiet });
    expect(planHome(planned(), "t", { env })).toBe("store");
    expect(planHome(planned(), "u", { env })).toBe("repo");
  });

  it("throws naming the store when it can't be reached and was never fetched", () => {
    const gone = join(root, "gone.git");
    const config = configWith({ repo: gone, planning: true });
    expect(() => planHome(config, "t", { env })).toThrow(gone);
    expect(() => planHome(config, "t", { env })).toThrow(
      lineWith(/\bstore\b.*does not appear to be a git repository/),
    );
    expect(() => storeTopics(config, { env })).toThrow(gone);
    // No fetch: no network, and nothing fetched to read.
    expect(planHome(config, "t", { env, fetch: false })).toBe("repo");
  });

  it("reads the last fetched tip when the remote is gone", () => {
    store().write("sample/t-plan.md", () => "# Plan\n", "plan", { log: quiet });
    expect(planHome(planned(), "t", { env })).toBe("store");
    rmSync(remote, { recursive: true, force: true });
    expect(planHome(planned(), "t", { env })).toBe("store");
    expect(planHome(planned(), "u", { env })).toBe("repo");
    expect(storeTopics(planned(), { env })).toEqual(["t"]);
  });

  it("is the store when it holds only the PRD", () => {
    store().write("sample/t-prd.md", () => "# PRD\n", "prd", { log: quiet });
    expect(planHome(planned(), "t", { env })).toBe("store");
  });
});

describe("planText", () => {
  it("reads the store's copy for a store topic", () => {
    const main = mainWith({ "work/plans/t-plan.md": "repo plan\n" });
    store().write("sample/t-plan.md", () => "store plan\n", "plan", { log: quiet });
    expect(planText(planned(), main, "t", "plan", { env })).toBe("store plan\n");
    expect(planText(planned(), main, "t", "history", { env })).toBeNull();
  });

  it("reads the file at ref for a repo topic, the file under dir with dir, and null for a missing kind", () => {
    const main = mainWith({ "work/plans/t-plan.md": "repo plan\n" });
    const dir = join(root, "wt");
    mkdirSync(join(dir, "work/plans"), { recursive: true });
    writeFileSync(join(dir, "work/plans/t-plan.md"), "pulled plan\n");
    for (const config of [configWith(undefined), planned()]) {
      expect(planText(config, main, "t", "plan", { env })).toBe("repo plan\n");
      expect(planText(config, main, "t", "plan", { ref: "HEAD", env })).toBe("repo plan\n");
      expect(planText(config, main, "t", "plan", { dir, env })).toBe("pulled plan\n");
      expect(planText(config, main, "t", "prd", { env })).toBeNull();
      expect(planText(config, main, "t", "prd", { dir, env })).toBeNull();
    }
    expect(planText(configWith(undefined), main, "t", "plan", { ref: "no-such-ref" })).toBeNull();
  });
});

it("publishedPlan tells a plan git can't read from one that isn't there (RISA-5484)", () => {
  const config = configWith(undefined);
  const trunk = config.branches.trunk;
  const file = planFile(config, "lamp", "plan");
  const main = mainWith({ [file]: "Stack: yes\n" });
  const git = (...args) => {
    const r = runGroup("git", ["-C", main, ...args], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  const plan = (topic) => publishedPlan(config, main, topic, { env });
  // No trunk of origin's, as in a project with no remote: nothing is published.
  expect(plan("lamp")).toBeNull();
  git("update-ref", `refs/remotes/origin/${trunk}`, "HEAD");
  expect(plan("lamp")).toBe("Stack: yes\n");
  expect(plan("oven")).toBeNull();
  const blob = git("rev-parse", `HEAD:${file}`);
  rmSync(join(main, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  expect(() => plan("lamp")).toThrow(/lamp-plan\.md/);
  // The same read, not asked to tell: missing, as ever.
  expect(planText(config, main, "lamp", "plan", { ref: `origin/${trunk}`, env })).toBeNull();
  rmSync(join(main, ".git", "HEAD"));
  expect(() => plan("oven")).toThrow(/oven-plan\.md/);
});

it("a git that hangs on a plan is a plan unread at its limit, never one that isn't there (RISA-5484)", () => {
  const config = configWith(undefined);
  const main = mainWith({ [planFile(config, "lamp", "plan")]: "Stack: yes\n" });
  const bin = join(root, "hung");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 60\n");
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  try {
    expect(() => planText(config, main, "lamp", "plan", { env, strict: true, gitMs: 300 })).toThrow(
      lineWith(/lamp-plan\.md .*\b0\.3 s\b/),
    );
    // Its probe too: a show that fails, the next read hung, and no such ref.
    const real = String(
      runGroup("sh", ["-c", `PATH='${saved.PATH}' command -v git`], { encoding: "utf8" }).stdout,
    );
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" ls-tree "*) exec sleep 60 ;; esac\nexec '${real.trim()}' "$@"\n`,
    );
    const probe = () =>
      planText(config, main, "lamp", "plan", { env, strict: true, ref: "gone", gitMs: scaledWait(1_000) });
    expect(probe).toThrow(/lamp-plan\.md/);
  } finally {
    process.env.PATH = saved.PATH;
  }
});

it("a slow git is waited for unless the caller hears of a plan unread: a killed read is never told as no plan (RISA-5225)", () => {
  const config = configWith(undefined);
  const main = mainWith({ [planFile(config, "lamp", "plan")]: "Stack: yes\n" });
  const real = String(runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
  const bin = join(root, "slow");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nsleep 1\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  try {
    const plan = (opts) => planText(config, main, "lamp", "plan", { env, gitMs: 200, ...opts });
    expect(plan({})).toBe("Stack: yes\n");
    const heard = [];
    expect(plan({ unread: (why) => heard.push(why) })).toBeNull();
    expect(heard).toHaveLength(1);
  } finally {
    process.env.PATH = saved.PATH;
  }
});

describe("planFile", () => {
  it("is the path under paths.plans, and under plans where the config names none", () => {
    expect(planFile(planned(), "t", "plan")).toBe("work/plans/t-plan.md");
    expect(planFile({}, "t", "history")).toBe("plans/t-history.md");
  });

  it("goes by the config the checkout reads, whole", () => {
    const at = join(root, "cfg.json");
    configWith(undefined);
    expect(planFileIn(root, "t", "prd", { ...env, RISA_CONFIG: at })).toBe(join(root, "work/plans/t-prd.md"));
  });

  it("goes by the default folder with no config, and says so of one that doesn't load", () => {
    const said = vi.spyOn(console, "error").mockImplementation(quiet);
    const at = join(root, "cfg.json");
    try {
      const file = () => planFileIn(root, "t", "prd", { ...env, RISA_CONFIG: at });
      expect(file()).toBe(join(root, "plans/t-prd.md"));
      expect(said).not.toHaveBeenCalled();
      writeFileSync(at, "{");
      expect(file()).toBe(join(root, "plans/t-prd.md"));
      expect(said).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(at));
    } finally {
      said.mockRestore();
    }
  });
});

describe("a read bounded by fetchMs", () => {
  /** A git first on the PATH whose network commands (or HANGS) hang, FIRST run before, each noted in LOG. */
  const hangingGit = (hangs = "fetch|ls-remote", first = "") => {
    const bin = join(root, "bin");
    const log = join(root, "network");
    mkdirSync(bin);
    const real = String(runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\n${first}for a in "$@"; do case "$a" in ${hangs}) echo "$a" >> '${log}'; exec sleep 60 ;; esac; done\nexec '${real}' "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${saved.PATH}`;
    return log;
  };
  afterEach(() => {
    process.env.PATH = saved.PATH;
  });

  it("leaves a store that hangs at the bound: the last fetched copy, or an error with none", () => {
    const main = mainWith({ "README.md": "r\n" });
    store().write("sample/t-plan.md", () => "store plan\n", "plan", { log: quiet });
    expect(planHome(planned(), "t", { env })).toBe("store");
    const log = hangingGit();
    const fetchMs = scaledWait(700);
    const start = Date.now();
    expect(planText(planned(), main, "t", "plan", { env, fetchMs })).toBe("store plan\n");
    const never = { ...env, RISA_INBOX_STORE: join(root, "never") };
    expect(() => planText(planned(), main, "t", "plan", { env: never, fetchMs })).toThrow(
      lineWith(/\bcouldn't\b.*\bstore\b/),
    );
    // One bound over every network command, the ls-remote after a failed fetch too.
    expect(Date.now() - start).toBeLessThan(scaledWait(10_000));
    expect(readFileSync(log, "utf8")).toContain("fetch\n");
  });

  it("ends each local git command of a read at BY, whose time gone fails a git that works (RISA-5617)", () => {
    const main = mainWith({ "README.md": "r\n", [planFile(planned(), "t", "plan")]: "here\n" });
    store().write("sample/t-plan.md", () => "store plan\n", "plan", { log: quiet });
    const never = { ...env, RISA_INBOX_STORE: join(root, "never") };
    const heard = [];
    const by = Date.now() - 1;
    const read = (more) => planText(planned(), main, "t", "plan", { by, ...more });
    expect(() => read({ env, fetch: false })).toThrow(/ETIMEDOUT/);
    expect(() => read({ env: never })).toThrow(/couldn't make.*ETIMEDOUT/s);
    // The project's own copy, after the store: GITMS alone would read it.
    const own = { env, gitMs: 60_000, unread: (e) => heard.push(e.code) };
    expect(planText(configWith(undefined), main, "t", "plan", own)).toBe("here\n");
    expect(planText(configWith(undefined), main, "t", "plan", { ...own, by })).toBeNull();
    expect(heard).toEqual(["ETIMEDOUT"]);
  });

  it("ends one that ignores a TERM too", () => {
    const main = mainWith({ "README.md": "r\n" });
    store().write("sample/t-plan.md", () => "store plan\n", "plan", { log: quiet });
    const never = { ...env, RISA_INBOX_STORE: join(root, "never") };
    hangingGit("rev-parse|show|init", "trap '' TERM; ");
    // The hang outlives the test.
    const read = (more) => planText(planned(), main, "t", "plan", { by: Date.now() + 500, ...more });
    expect(() => read({ env, fetch: false })).toThrow(/ETIMEDOUT/);
    expect(() => read({ env: never })).toThrow(/ETIMEDOUT/);
  });
});

describe("writePlans", () => {
  it("changes the plan and the history in one store commit touching exactly those two paths", () => {
    store().write("sample/t-prd.md", () => "# PRD\n", "prd", { log: quiet });
    const before = commits();
    const seen = [];
    const sha = writePlans(
      planned(),
      "t",
      (texts) => {
        seen.push(texts);
        return { plan: "# Plan\n", history: "# History\n" };
      },
      "plans: t",
      { env, log: quiet },
    );
    expect(seen).toEqual([{ prd: "# PRD\n", plan: null, history: null }]);
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(commits()).toBe(before + 1);
    expect(touched(sha)).toEqual(["sample/t-history.md", "sample/t-plan.md"]);
    expect(planText(planned(), root, "t", "plan", { env })).toBe("# Plan\n");
  });

  it("blocked by a held write lock, says what it waits on and gives up within its bound (RISA-4556)", () => {
    store().write("sample/t-plan.md", () => "# Plan\n", "plan", { log: quiet });
    const before = commits();
    const lock = join(store().dir, WRITE_LOCK);
    mkdirSync(lock);
    const logged = [];
    const blocked = () =>
      writePlans(planned(), "t", () => ({ plan: "# New\n" }), "m", {
        env,
        log: (line) => logged.push(line),
        lockWaitMs: 300,
      });
    expect(blocked).toThrow(`the inbox store is locked (${lock})`);
    expect(logged).toEqual([expect.stringContaining(`write lock (${lock})`)]);
    expect(commits()).toBe(before);
  });

  it("throws without the setting", () => {
    expect(() => writePlans(configWith(undefined), "t", () => ({}), "m", { env })).toThrow(/in the repo/);
  });
});

describe("storeTopics", () => {
  it("lists the topics with a plan in the store, not the backlog", () => {
    store().writeFiles(
      ["sample/backlog.md", "sample/t-plan.md", "sample/u-prd.md"],
      () => ({
        "sample/backlog.md": "# Backlog\n",
        "sample/t-plan.md": "# Plan\n",
        "sample/u-prd.md": "# PRD\n",
      }),
      "m",
      { log: quiet },
    );
    expect(storeTopics(planned(), { env })).toEqual(["t"]);
    expect(storeTopics(configWith(undefined), { env })).toEqual([]);
  });
});
