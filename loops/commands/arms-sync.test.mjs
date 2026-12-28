// What sync does (ddd-command-router-1-3-2 slice 2, RISA-2096). Each case runs through the front
// door, `node loops/commands/cli.ts`, and one (BOTH) through bin/risa too, which must give the same
// (that the doors hand on alike is arms-starts.test.mjs's), each run in its own temp project (a git
// repo with the sample config, a copy of loops/ and bin/risa, a topic's worktree .loops/t on its
// branch, and the trunk and branch histories the case's outcome needs, every commit on its own
// fixed date). Nothing sync runs is a stub: the bash library and the
// unsynced-merge script, the plan-files module (loops/planning/plan-sync.ts, on a temp bare store), the
// changelog rebuild (landing/sync-changelog.ts), what dev brought (landing/dev-brought.ts) and the types relink
// (types-link.ts) run as they are; only the notice board is silenced. Each case checks what it
// did, as data: the exit code, where the worktree's branch went (its tip before, the trunk's tip,
// or a new commit, its parents and subject), the worktree's status and the files it wrote (the
// plan in the worktree and in the store, the changelog). No output is compared as text.
// Tests ./arms.ts and ./arms-checkout.ts through bin/risa and ./cli.ts.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkoutArms } from "./arms-checkout.ts";
import { prefixesOf } from "./here.ts";
import { BRANCH as STORE_BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { installTool } from "../test-support/sync-tool.ts";
import { secs } from "../test-support/scaled-secs.ts";
import { poolCores, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const POOL = Math.max(2, Math.min(poolCores(), 12));
const NODE = process.execPath;
const TRUNK = SAMPLE.branches.trunk;
const PREFIX = SAMPLE.branches.prefixes;
const PLANS = SAMPLE.paths.plans;
const BRAKE = "ci/brake.txt";
const QUARANTINE = "ci/quarantine.txt";
/** Every commit sync makes is on this date, so both doors' shas follow the same order. */
const RUN_DATE = "2026-06-01T00:00:00Z";
/** A fixed git identity for every commit, here and in what sync runs: a machine may have none (CI). */
const IDENTITY = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com" };
Object.assign(IDENTITY, { GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" });
// The store's seeding commits in this process (private-store-write.ts runs git with process.env).
Object.assign(process.env, IDENTITY);

/**
 * CMD ARGS run to the end in a group of their own (runGroup): stdout, or a throw naming stderr.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [opts]
 */
function run(cmd, args, opts = {}) {
  const r = runGroup(cmd, args, { encoding: "utf8", stdio: "pipe", limit: secs(60), ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout);
}

/** A Node in nvm's layout saying it is VERSION. */
const nvmNode = (/** @type {string} */ version) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
exec ${JSON.stringify(NODE)} "$@"
`;

/**
 * @typedef {object} Project
 * @property {string} root
 * @property {string} repo the main checkout, on the trunk
 * @property {string} home
 * @property {string} wt the topic's worktree, .loops/t
 * @property {string} store the plans' bare store
 * @property {(files: Record<string, string | null>, msg: string) => void} trunk a commit on the trunk (null deletes)
 * @property {(files: Record<string, string | null>, msg: string) => void} topic a commit on the worktree's branch
 * @property {() => void} land the branch merged into the trunk with --no-ff, as a landing does
 * @property {(cwd: string, ...a: string[]) => string} git git in CWD on the next fixed date
 */

const CHANGELOG_BASE = "# Changelog\n\n## Unreleased\n\n### Added\n\n- the base's line\n";

/** git on fixed dates, a minute apart from the TICKth: every commit of a project on its own. */
function gitFrom(/** @type {number} */ tick) {
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => {
    const date = new Date(Date.UTC(2026, 0, 1, 0, tick++)).toISOString();
    return run("git", ["-C", cwd, ...a], {
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
  };
  return { git, tick: () => tick };
}

/**
 * A project in ROOT with CONFIG: ROOT/repo (main on the trunk, the tool, the config, the two CI
 * lists and a changelog committed), .loops/t on BRANCH, ROOT/home (nvm with a v23.1.0),
 * ROOT/outside (no repo), ROOT/tmp, ROOT/store.git. Returns the date its next commit is on.
 */
function buildProject(
  /** @type {string} */ root,
  /** @type {object} */ config,
  /** @type {string} */ branch,
) {
  const repo = join(root, "repo");
  const home = join(root, "home");
  const store = join(root, "store.git");
  for (const d of [repo, home, join(root, "outside"), join(root, "tmp")]) mkdirSync(d);
  run("git", ["init", "-q", "--bare", store]);
  const { git, tick } = gitFrom(0);
  run("git", ["init", "-q", "-b", TRUNK, repo]);
  git(repo, "config", "commit.gpgsign", "false");
  installTool(repo);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  // The check plan's rules and tiers, which say what dev brought that is risky.
  mkdirSync(join(repo, "tools"));
  for (const rel of [SAMPLE.paths.checkPlanRules, SAMPLE.paths.tierData])
    copyFileSync(join(dirname(SAMPLE_CONFIG), rel), join(repo, rel));
  mkdirSync(join(repo, "ci"), { recursive: true });
  writeFileSync(join(repo, BRAKE), "# braked tests\n");
  writeFileSync(join(repo, QUARANTINE), "# quarantined tests\nweb/q.test.ts\tq works\tSAM-1\n");
  writeFileSync(join(repo, "CHANGELOG.md"), CHANGELOG_BASE);
  mkdirSync(join(repo, "web"));
  writeFileSync(join(repo, "web/q.test.ts"), "// the quarantined test\n");
  writeFileSync(join(repo, "web/shared.ts"), "// one\n// two\n// three\n// four\n// five\n");
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "worktree", "add", "-q", "-b", branch, join(repo, ".loops/t"));
  const bin = join(home, "nvm/versions/node/v23.1.0/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), nvmNode("23.1.0"), { mode: 0o755 });
  return tick();
}

/** The project built for each config and branch, and the date its next commit is on. @type {Map<string, { from: string, tick: number }>} */
const built = new Map();

/**
 * A case's temp project (buildProject's), opts.config and the CI lists over the sample's config: a
 * copy of the one built for its config and branch, but where the config names the project's own store.
 */
function project(
  /** @type {{ config?: (c: any, f: { store: string }) => void, branch?: string }} */ opts = {},
) {
  const branch = opts.branch ?? `${PREFIX.prd}t`;
  const configIn = (/** @type {string} */ root) => {
    const config = structuredClone(SAMPLE);
    config.paths.brakeList = BRAKE;
    config.paths.quarantine = QUARANTINE;
    opts.config?.(config, { store: join(root, "store.git") });
    return config;
  };
  let root, next;
  const key = JSON.stringify([configIn("<root>"), branch]);
  if (key.includes("<root>")) {
    root = realpathSync(testTempDir("arms-sync-"));
    next = buildProject(root, configIn(root), branch);
  } else {
    let base = built.get(key);
    if (!base) {
      const from = realpathSync(tempDir("arms-sync-base-"));
      base = { from, tick: buildProject(from, configIn(from), branch) };
      built.set(key, base);
    }
    root = copyFixture(base.from, "arms-sync-", ["repo"]);
    next = base.tick;
  }
  const repo = join(root, "repo");
  const home = join(root, "home");
  const wt = join(repo, ".loops/t");
  const store = join(root, "store.git");
  const { git } = gitFrom(next);
  const commitIn =
    (/** @type {string} */ cwd) =>
    (/** @type {Record<string, string | null>} */ files, /** @type {string} */ msg) => {
      for (const [rel, text] of Object.entries(files)) {
        if (text === null) {
          git(cwd, "rm", "-q", rel);
          continue;
        }
        mkdirSync(dirname(join(cwd, rel)), { recursive: true });
        writeFileSync(join(cwd, rel), text);
        git(cwd, "add", rel);
      }
      git(cwd, "commit", "-qm", msg);
    };
  return {
    root,
    repo,
    home,
    wt,
    store,
    trunk: commitIn(repo),
    topic: commitIn(wt),
    land: () => git(repo, "merge", "-q", "--no-ff", "-m", `land ${branch}`, branch),
    git,
  };
}

/**
 * @typedef {object} Case
 * @property {string} name what the block shows
 * @property {string[]} args the command line after `risa`
 * @property {string} [at] where it runs: wt (default), main
 * @property {string} [branch] the worktree's branch (default topic/t)
 * @property {(c: any, f: { store: string }) => void} [config] the project config's change
 * @property {(f: Project) => void} [setup] the histories, after the project is made
 */
/**
 * What a case does: its exit code; where the worktree's branch went (headOf); the worktree's
 * status lines (default none); the plan in the worktree and in the store, and the worktree's
 * changelog, where the case is about them (null: no file); and, where the case is about the
 * migrations it brought (RISA-1622), the names its output gives (named), those it must not
 * (unnamed), and whether it says the project sets no hooks.migrationsBehind (unguarded).
 * @typedef {{ code: number, head: unknown, status?: string[], plan?: string | null, store?: string | null, changelog?: string | null, named?: string[], unnamed?: string[], unguarded?: boolean }} Want
 * @typedef {Case & { want: Want }} SyncCase
 */

const OWN = { "web/own.ts": "// the branch's own\n" };
const DEV = { "web/dev.ts": "// the trunk's own\n" };
const own = (/** @type {Project} */ f) => f.topic(OWN, "feat(t): the branch's own file");
const planning = (/** @type {any} */ c, /** @type {{ store: string }} */ { store }) => {
  c.inbox = { repo: store, planning: true };
};
const listsOnly = (/** @type {Project} */ f) => {
  own(f);
  f.trunk({ [BRAKE]: "# braked tests\nweb/x.test.ts\tx works\tSAM-2\n" }, "ci: brake x");
};
const sha = (/** @type {Project} */ f, /** @type {string} */ ref) => f.git(f.repo, "rev-parse", ref).trim();
/** The landing's marker in the worktree's git dir: the branch's tip, the trunk's, PID and STARTED (default: its start time). */
const marker = (/** @type {Project} */ f, /** @type {string} */ pid, /** @type {string} */ started = "") => {
  const gd = f.git(f.wt, "rev-parse", "--absolute-git-dir").trim();
  const at = started || run("ps", ["-p", pid, "-o", "lstart="]).trim().replace(/\s+/g, " ");
  const tips = `${sha(f, `${PREFIX.prd}t`)} ${sha(f, TRUNK)}`;
  writeFileSync(join(gd, `${SAMPLE.name}-unsynced-merge`), `${tips} ${pid}\n${at}\n`);
};

/** The plan files of topic t: on the trunk, then moved to the store by the trunk, the branch's copy changed. */
const PLAN = `${PLANS}/t-plan.md`;
const PRD = `${PLANS}/t-prd.md`;
const PLAN_OLD = "# Plan: t\n\n## Status\n\nwave 1 planned\n";
const PLAN_NEW = `${PLAN_OLD}\nwave 1 landed; hand-over: slice 3 next\n`;
const PRD_TEXT = "# PRD: t\n";
/** git's blob id of TEXT, as a pulled copy's recorded base holds it. */
const blob = (/** @type {string} */ text) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");
const [STORE_PLAN, STORE_PRD] = [`${SAMPLE.name}/t-plan.md`, `${SAMPLE.name}/t-prd.md`];
const seedStore = (/** @type {Project} */ f) =>
  storeFor(f.store, { env: { RISA_INBOX_STORE: join(f.root, "clones-seed") } }).writeFiles(
    [STORE_PLAN, STORE_PRD],
    () => ({ [STORE_PLAN]: PLAN_OLD, [STORE_PRD]: PRD_TEXT }),
    "seed",
    { log: () => {} },
  );
const toStore = (/** @type {Project} */ f) => {
  seedStore(f);
  f.trunk({ [PLAN]: null, [PRD]: null }, "chore(backlog): plans to the store");
};

const UP_TO_DATE = { code: 0, head: "before" };
const MERGED = {
  code: 0,
  head: { parents: ["before", "trunk"], subject: "chore(t): merge main into topic/t" },
};
/** The changelog after the full merge: the trunk's, the branch's Unreleased line kept under Unreleased. */
const CHANGELOG_MERGED =
  "# Changelog\n\n## Unreleased\n\n### Added\n\n- the trunk's line\n- the branch's line\n\n## v1.0.0\n\n### Added\n\n- the base's line\n";

/** The migration a trunk commit adds, and the config's change that drops paths.migrations (the default folder). */
const MIGRATION = "0002_x.sql";
const defaultFolder = (/** @type {any} */ c) => {
  delete c.paths.migrations;
  delete c.hooks?.migrationsBehind;
};
const guarded = (/** @type {any} */ c) => {
  defaultFolder(c);
  c.hooks = { ...c.hooks, migrationsBehind: "tools/stack-hook.sh migrations-behind" };
};
const RESET = SAMPLE.commands.datastoreReset;

/** @type {SyncCase[]} */
const SYNC = [
  {
    name: "a merge that brought a migration, no hooks.migrationsBehind",
    want: { ...MERGED, named: [MIGRATION, RESET], unguarded: true },
    args: ["sync", "--force"],
    config: defaultFolder,
    setup: (f) => {
      own(f);
      f.trunk({ [`db/migrations/${MIGRATION}`]: "create table x ();\n" }, "feat: a migration");
    },
  },
  {
    name: "a merge that brought a migration, hooks.migrationsBehind set",
    want: { ...MERGED, named: [MIGRATION, RESET], unguarded: false },
    args: ["sync", "--force"],
    config: guarded,
    setup: (f) => {
      own(f);
      f.trunk({ [`db/migrations/${MIGRATION}`]: "create table x ();\n" }, "feat: a migration");
    },
  },
  {
    name: "a merge that brought no migration (a meta/ file and another file)",
    want: { ...MERGED, named: [RESET], unnamed: ["0003_snapshot.sql", "0004_y.sql"], unguarded: false },
    args: ["sync", "--force"],
    config: defaultFolder,
    setup: (f) => {
      own(f);
      f.trunk(
        { "db/migrations/meta/0003_snapshot.sql": "-- meta\n", "web/0004_y.sql": "-- not one\n" },
        "feat: no migration",
      );
    },
  },
  {
    name: "a merge that brought a migration in paths.migrations' folder, not the default's",
    want: { ...MERGED, named: ["0005_z.sql"], unnamed: [MIGRATION] },
    args: ["sync", "--force"],
    config: (c) => {
      c.paths.migrations = "sql/migs";
    },
    setup: (f) => {
      own(f);
      f.trunk(
        { "sql/migs/0005_z.sql": "-- z\n", [`db/migrations/${MIGRATION}`]: "-- x\n" },
        "feat: two folders",
      );
    },
  },
  {
    name: "a fast-forward to a trunk with a new migration",
    want: { code: 0, head: "trunk", named: ["0005_z.sql", RESET] },
    args: ["sync"],
    config: (c) => {
      c.paths.migrations = "sql/migs";
    },
    setup: (f) => {
      own(f);
      f.land();
      f.trunk({ "sql/migs/0005_z.sql": "-- z\n" }, "feat: a migration");
    },
  },
  { name: "an unknown option", want: { code: 1, head: "before" }, args: ["sync", "--bogus"], setup: own },
  { name: "up to date", want: UP_TO_DATE, args: ["sync"], setup: own },
  {
    name: "up to date, only a backlog commit newer",
    want: UP_TO_DATE,
    args: ["sync"],
    setup: (f) => {
      own(f);
      f.trunk({ [SAMPLE.paths.backlog]: "# Backlog\n" }, "chore(backlog): a row");
    },
  },
  {
    name: "CI lists only",
    want: {
      code: 0,
      head: { parents: ["before", "trunk"], subject: "chore(t): merge main into topic/t (CI lists)" },
    },
    args: ["sync"],
    setup: listsOnly,
  },
  {
    name: "CI lists only, a plan branch",
    want: {
      code: 0,
      head: { parents: ["before", "trunk"], subject: "chore(t): merge main into draft/t (CI lists)" },
    },
    args: ["sync"],
    branch: `${PREFIX.plan}t`,
    setup: listsOnly,
  },
  {
    name: "CI lists only, a hotfix branch",
    want: {
      code: 0,
      head: { parents: ["before", "trunk"], subject: "chore(t): merge main into quick/t (CI lists)" },
    },
    args: ["sync"],
    branch: `${PREFIX.hotfix}t`,
    setup: listsOnly,
  },
  {
    name: "safe to skip by fast-forward, the pin moved (the types relink)",
    want: { code: 0, head: "trunk" },
    args: ["sync"],
    setup: (f) => {
      f.trunk({ ".gitignore": ".loops/\n.nvmrc\n/.risa-types\n" }, "chore: ignore the types link");
      f.git(f.wt, "merge", "-q", "--ff-only", TRUNK);
      own(f);
      f.land();
      const c = JSON.parse(readFileSync(join(f.repo, "risa.json"), "utf8"));
      f.trunk(
        { "risa.json": `${JSON.stringify({ ...c, risaVersion: "9.9.8" }, null, 2)}\n` },
        "chore: pin 9.9.8",
      );
    },
  },
  {
    name: "safe to skip, nothing to take",
    want: UP_TO_DATE,
    args: ["sync"],
    setup: (f) => {
      own(f);
      f.trunk(DEV, "feat: the trunk's own file");
    },
  },
  {
    name: "safe to skip by the CI lists' commit",
    want: { code: 0, head: { parents: ["before"], subject: "chore(t): take main's CI lists" } },
    args: ["sync"],
    setup: (f) => {
      own(f);
      f.trunk(DEV, "feat: the trunk's own file");
      f.trunk({ [BRAKE]: "# braked tests\nweb/x.test.ts\tx works\tSAM-2\n" }, "ci: brake x");
    },
  },
  {
    name: "--force, a list the branch took in an earlier sync",
    want: MERGED,
    args: ["sync", "--force"],
    setup: (f) => {
      own(f);
      f.trunk({ [BRAKE]: "# braked tests\nweb/x.test.ts\tx works\tSAM-2\n" }, "ci: brake x");
      f.trunk(DEV, "feat: the trunk's own file");
      f.git(f.wt, "checkout", TRUNK, "--", BRAKE);
      f.git(f.wt, "commit", "-qm", "chore(t): take main's CI lists");
      f.trunk(
        { [BRAKE]: "# braked tests\nweb/x.test.ts\tx works\tSAM-2\nweb/y.test.ts\ty\tSAM-3\n" },
        "ci: brake y",
      );
    },
  },
  {
    name: "a test taken out of quarantine and changed",
    want: MERGED,
    args: ["sync"],
    setup: (f) => {
      own(f);
      f.trunk(
        { [QUARANTINE]: "# quarantined tests\n", "web/q.test.ts": "// the quarantined test, fixed\n" },
        "fix: q",
      );
    },
  },
  {
    name: "a full merge: the plan files set aside and restored, the changelog rebuilt",
    want: { ...MERGED, plan: PLAN_NEW, store: PLAN_NEW, changelog: CHANGELOG_MERGED },
    args: ["sync"],
    config: planning,
    setup: (f) => {
      f.trunk({ [PLAN]: PLAN_OLD, [PRD]: PRD_TEXT }, "docs: t's plan");
      f.git(f.wt, "merge", "-q", "--ff-only", TRUNK);
      f.topic(
        {
          ...OWN,
          [PLAN]: PLAN_NEW,
          "web/shared.ts": "// one, the branch's\n// two\n// three\n// four\n// five\n",
          "CHANGELOG.md": `${CHANGELOG_BASE}- the branch's line\n`,
        },
        "feat(t): the branch's work",
      );
      f.trunk(
        {
          "web/shared.ts": "// one\n// two\n// three\n// four\n// five, the trunk's\n",
          "CHANGELOG.md":
            "# Changelog\n\n## Unreleased\n\n### Added\n\n- the trunk's line\n\n## v1.0.0\n\n### Added\n\n- the base's line\n",
        },
        "feat: the trunk's work, v1.0.0 released",
      );
      toStore(f);
    },
  },
  {
    name: "the unsynced-merge marker of a live landing (the refusal)",
    want: { code: 1, head: "before" },
    args: ["sync"],
    setup: (f) => {
      own(f);
      f.trunk(DEV, "feat: the trunk's own file");
      marker(f, String(process.pid));
    },
  },
  {
    name: "a pulled plan's edit no sync saved, the store's copy its recorded base (the retry saves it)",
    want: { ...UP_TO_DATE, status: [`?? ${PLAN}`], plan: PLAN_NEW, store: PLAN_NEW },
    args: ["sync"],
    config: planning,
    setup: (f) => {
      own(f);
      seedStore(f);
      mkdirSync(join(f.wt, PLANS), { recursive: true });
      writeFileSync(join(f.wt, PLAN), PLAN_NEW);
      const base = f.git(f.wt, "rev-parse", "--path-format=absolute", "--git-path", "risa-plans/t.base");
      mkdirSync(dirname(base.trim()), { recursive: true });
      writeFileSync(base.trim(), `prd ${blob(PRD_TEXT)}\nplan ${blob(PLAN_OLD)}\nhistory -\n`);
    },
  },
];

const compileCache = useCompileCache();

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, no machine config. */
function baseEnv(/** @type {Project} */ f) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("RISA_") && !k.startsWith("GIT_") && !["TRUNK", "CDPATH"].includes(k),
    ),
  );
  return {
    ...env,
    HOME: f.home,
    TMPDIR: join(f.root, "tmp"),
    PATH: `${dirname(NODE)}:${process.env.PATH}`,
    CDPATH: f.root,
    ...compileCache(f.root),
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
    RISA_INBOX_STORE: join(f.root, "clones"),
    RISA_LOAD_GATE: "off",
    ...IDENTITY,
    GIT_AUTHOR_DATE: RUN_DATE,
    GIT_COMMITTER_DATE: RUN_DATE,
  };
}

/** Where a case runs, from its `at`. */
function cwdOf(/** @type {Project} */ f, /** @type {string | undefined} */ at) {
  if (!at || at === "wt") return f.wt;
  return f.repo;
}

/** Runs C through one door (risa: REPO/bin/risa; cli.ts: NODE REPO/loops/commands/cli.ts): code, stdout, stderr. */
function runDoor(/** @type {Project} */ f, /** @type {Case} */ c, /** @type {string} */ door) {
  const env = baseEnv(f);
  const start = door === "risa" ? [join(f.repo, "bin/risa")] : [NODE, join(f.repo, "loops/commands/cli.ts")];
  return new Promise((resolve, reject) => {
    const child = spawnGroup(start[0], [...start.slice(1), ...c.args], {
      cwd: cwdOf(f, c.at),
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      stdio: ["ignore", "pipe", "pipe"],
      limit: secs(60),
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => {
      out += d;
    });
    child.stderr?.on("data", (d) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code: code ?? `signal ${signal}`, out, err }));
  });
}

/**
 * Where the worktree's branch is after the run: "before" (its tip before), "trunk" (the trunk's
 * tip), or a new commit, its parents named (before, trunk, other) and its subject.
 */
function headOf(/** @type {Project} */ f, /** @type {string} */ trunkTip, /** @type {string} */ before) {
  const [shas, subject] = f.git(f.wt, "log", "-1", "--format=%H %P%x09%s", "HEAD").trim().split("\t");
  const [head, ...parents] = shas.split(" ");
  const name = (/** @type {string} */ s) => (s === before ? "before" : s === trunkTip ? "trunk" : "other");
  if (head === before || head === trunkTip) return name(head);
  return { parents: parents.map(name), subject };
}

/** The file at REL in the worktree, null when there is none. */
const fileIn = (/** @type {string} */ dir, /** @type {string} */ rel) =>
  existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : null;

/** The plan in the store (its branch's tip), null when the store holds none. */
function storePlan(/** @type {Project} */ f) {
  const r = runGroup("git", ["--git-dir", f.store, "show", `${STORE_BRANCH}:${STORE_PLAN}`], {
    encoding: "utf8",
    stdio: "pipe",
    limit: secs(30),
  });
  return r.status === 0 ? String(r.stdout) : null;
}

/** Temp paths, the running Node's version, shas and the test's pid, as markers. */
function normal(/** @type {Project} */ f, /** @type {string} */ text) {
  return text
    .replaceAll(f.root, "<root>")
    .replaceAll(process.version, "<node>")
    .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
    .replace(/ as [0-9a-f]{7,}\b/g, " as <sha>")
    .replaceAll(`pid ${process.pid}`, "pid <pid>");
}

/**
 * C run through DOOR in a project of its own, as data: the exit code, where the branch went, the
 * worktree's status lines, the plan in the worktree and in the store, the worktree's changelog;
 * and its output (through normal()), which the two doors must share.
 */
async function runVia(/** @type {SyncCase} */ c, /** @type {string} */ door) {
  const f = project({ config: c.config, branch: c.branch });
  try {
    c.setup?.(f);
    const trunkTip = sha(f, TRUNK);
    const before = f.git(f.wt, "rev-parse", "HEAD").trim();
    const r = /** @type {any} */ (await runDoor(f, c, door));
    const status = f.git(f.wt, "status", "--short", "--untracked-files=all");
    return {
      code: r.code,
      head: headOf(f, trunkTip, before),
      status: status.split("\n").filter(Boolean),
      plan: fileIn(f.wt, PLAN),
      store: storePlan(f),
      changelog: fileIn(f.wt, "CHANGELOG.md"),
      out: normal(f, r.out),
      err: normal(f, r.err),
    };
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

/** The case run through both doors. */
const BOTH = "a full merge: the plan files set aside and restored, the changelog rebuilt";

/** Runs each case through the front door, BOTH through bin/risa too, POOL at once: the front door's runs, in order, and what differed. */
async function runAll(/** @type {SyncCase[]} */ cases) {
  const jobs = cases.flatMap((c, i) => [
    ...(c.name === BOTH ? [{ c, i, door: "risa" }] : []),
    { c, i, door: "cli.ts" },
  ]);
  /** @type {Record<string, any>[]} */
  const got = cases.map(() => ({}));
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { c, i, door } = jobs[next++];
      got[i][door] = await runVia(c, door);
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  const differ = got
    .map((g, i) => [cases[i].name, JSON.stringify(g.risa), JSON.stringify(g["cli.ts"])])
    .filter(([, a, b]) => a !== undefined && a !== b)
    .map(([name, a, b]) => `${name}\nbin/risa: ${a}\ncli.ts: ${b}`);
  return { seen: got.map((g) => g["cli.ts"]), differ };
}

describe("what sync does", () => {
  it(
    "each case does what it should; the full merge, the same through both doors",
    async () => {
      const { seen, differ } = await runAll(SYNC);
      expect(differ).toEqual([]);
      SYNC.forEach((c, i) => {
        const w = c.want;
        const s = seen[i];
        const at = `${c.name}: `;
        expect(s.code, `${at}exit code (stderr: ${s.err})`).toBe(w.code);
        expect(s.head, `${at}the branch`).toEqual(w.head);
        expect(s.status, `${at}the worktree's status`).toEqual(w.status ?? []);
        if (w.plan !== undefined) expect(s.plan, `${at}the worktree's plan`).toBe(w.plan);
        if (w.store !== undefined) expect(s.store, `${at}the store's plan`).toBe(w.store);
        if (w.changelog !== undefined) expect(s.changelog, `${at}the changelog`).toBe(w.changelog);
        for (const n of w.named ?? []) expect(s.out, `${at}names ${n}`).toContain(n);
        for (const n of w.unnamed ?? []) expect(s.out, `${at}doesn't name ${n}`).not.toContain(n);
        if (w.unguarded !== undefined)
          expect(s.out.includes("hooks.migrationsBehind"), `${at}says no hooks.migrationsBehind`).toBe(
            w.unguarded,
          );
      });
    },
    scaledWait(120_000),
  );
});

// Where sync won't run, in-process on a small repo: it refuses there before it reads or runs anything
// of the project's, and a door's child adds nothing to that.
describe("where sync refuses", () => {
  it("is the main checkout, a slice's branch and one with no topic prefix, the branch unmoved", () => {
    const main = realpathSync(testTempDir("arms-sync-refused-"));
    const loops = join(main, ".loops");
    const { git } = gitFrom(0);
    git(main, "init", "-q", "-b", TRUNK);
    git(main, "commit", "-q", "--allow-empty", "-m", "init");
    const arm = checkoutArms.find(([w]) => w === "sync")?.[1];
    if (!arm) throw new Error("no sync arm");
    const sync = (/** @type {string} */ dir) => {
      /** @type {import("./here.ts").Here} */
      const h = {
        main,
        loops,
        dir,
        env: /** @type {Record<string, string>} */ (childEnv({ PATH: process.env.PATH ?? "" })),
        config: SAMPLE,
        prefixes: prefixesOf(SAMPLE),
      };
      return arm("sync", [], h, (file) => {
        throw new Error(`started ${file}`);
      });
    };
    expect(sync(main), "the main checkout").toBe(1);
    for (const [name, branch] of [
      ["other", "other"],
      ["t-1", `${PREFIX.slice}t/1`],
    ]) {
      git(main, "worktree", "add", "-q", "-b", branch, join(loops, name));
      git(main, "commit", "-q", "--allow-empty", "-m", "feat: the trunk's own");
      const tip = git(main, "rev-parse", branch);
      expect(sync(join(loops, name)), branch).toBe(1);
      expect(git(main, "rev-parse", branch), branch).toBe(tip);
    }
  });
});
