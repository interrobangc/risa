// What serve and dev-sync start and do (ddd-command-router-1-3-2 slice 1, US 7), each case through
// the front door (`node loops/commands/cli.ts`), and one of each command's (BOTH) through bin/risa
// too, which must print the same: that the doors hand on alike is arms-starts.test.mjs's. How
// dev-sync moves a trunk with commits of its own is ../dev-sync.test.mjs's. The harness, its temp
// project, stubs and markers are test-support/arms-record.ts's. Each case checks what it did, as data: the exit
// code; serve's hook start (its arguments, run from the main checkout), the migrationsBehind hook's
// (the checkout it was asked about) and the served file each checkout holds after (the kind of
// each line); dev-sync's trunk after (unchanged, moved to origin's tip, or a new commit and its
// parents). Every start is told the main checkout (RISA_MAIN), with CDPATH unset and PATH as
// given. No output is compared as text. Then the check's own parts: its file-list folder, a library
// child's whole stdout, sync's merged output and stale imports, and a hand-off check whose tree moved
// while it ran (check-run.sh told the commit it named, RISA-4490).
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { libChild, merged, withFilesList } from "./arms-checkout.ts";
import { PRD, SAMPLE, TRUNK, git, gitDir, installed, nvmrc, runs } from "../test-support/arms-record.ts";
import { staleImports } from "./sync-renamed.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { failureKind, parseLog } from "../testing/check-times.ts";
import { realFailures } from "../build/check-failures.ts";
import { fileURLToPath } from "node:url";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Case} Case */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; serve's hook arguments; the checkout the migrationsBehind hook
 * was asked about (from <root>/repo); the kinds of each checkout's served lines (main, .loops/t,
 * .loops/t-1; none: no file); dev-sync's trunk after; variables every start was given.
 * @typedef {{ code: number, serve?: string[], behind?: string, served?: Record<string, string[]>, trunk?: unknown, env?: Record<string, string> }} Want
 * @typedef {Case & { want: Want }} CheckoutCase
 */

/** The served file of each checkout, as the kinds of its lines (dev, built), the empty ones left out. */
const servedAll = (/** @type {Project} */ f) => {
  /** @type {Record<string, string[]>} */
  const got = {};
  for (const rel of ["", ".loops/t", ".loops/t-1"]) {
    const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-served`);
    const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    if (lines.length) got[rel || "main"] = lines.map((l) => l.split(" ")[0]);
  }
  return JSON.stringify(got);
};

/** A commit on origin's trunk, made from the second clone. */
const remote = (/** @type {Project} */ f, /** @type {string} */ file, /** @type {string} */ msg) => {
  writeFileSync(join(f.other, file), `${file}\n`);
  git(f.other, "add", "-A");
  git(f.other, "commit", "-qm", msg);
  git(f.other, "push", "-q", "origin", TRUNK);
};

/**
 * Where the trunk went, from its tip BEFORE: unchanged, origin (origin's tip), or a new commit's
 * parents (before, origin, other) and the main checkout's status.
 */
const trunkMoved = (/** @type {string} */ before) => (/** @type {Project} */ f) => {
  const now = git(f.repo, "rev-parse", `refs/heads/${TRUNK}`);
  const there = existsSync(join(f.root, "origin.git"))
    ? git(join(f.root, "origin.git"), "rev-parse", TRUNK)
    : "";
  const name = (/** @type {string} */ s) => (s === before ? "before" : s === there ? "origin" : "other");
  if (now === before) return JSON.stringify("unchanged");
  if (now === there) return JSON.stringify("origin");
  const parents = git(f.repo, "rev-list", "--parents", "-n", "1", now).split(" ").slice(1).map(name);
  return JSON.stringify({ parents, status: git(f.repo, "status", "--porcelain") });
};
/** A dev-sync case: setup SET, then the trunk read; its after says where the trunk went. */
const devSync = (
  /** @type {Omit<CheckoutCase, "setup" | "after" | "origin"> & { set?: (f: Project) => void }} */ c,
) => {
  /** @type {Map<Project, string>} */
  const before = new Map();
  const { set, ...rest } = c;
  return /** @type {CheckoutCase} */ ({
    ...rest,
    origin: true,
    setup: (f) => {
      set?.(f);
      before.set(f, git(f.repo, "rev-parse", `refs/heads/${TRUNK}`));
    },
    after: (f) => trunkMoved(before.get(f) ?? "")(f),
  });
};

const T = { ".loops/t": ["dev"] };

/** @type {CheckoutCase[]} */
const SERVE = [
  {
    name: "a name, from the main checkout",
    want: { code: 0, serve: ["t", "--port", "a b"], behind: ".loops/t", served: T },
    args: ["serve", "t", "--port", "a b"],
  },
  {
    name: "no name, in a slice's worktree",
    want: { code: 0, serve: ["t-1"], behind: ".loops/t-1", served: { ".loops/t-1": ["dev"] } },
    args: ["serve"],
    at: "slice",
  },
  {
    name: "no name, in the main checkout",
    want: { code: 0, serve: [], behind: "", served: { main: ["dev"] } },
    args: ["serve"],
  },
  {
    name: "an empty name, then a flag",
    want: { code: 0, serve: ["t", "--dev"], behind: ".loops/t", served: T },
    args: ["serve", "", "--dev"],
    at: "wt",
  },
  {
    name: "--stop",
    want: { code: 0, serve: ["t", "--stop"], served: {} },
    args: ["serve", "--stop"],
    at: "wt",
  },
  {
    name: "--built",
    want: { code: 0, serve: ["t", "--built"], behind: ".loops/t", served: { ".loops/t": ["built"] } },
    args: ["serve", "--built"],
    at: "wt",
  },
  {
    name: "the last call's kind kept",
    want: { code: 0, serve: ["t"], behind: ".loops/t", served: { ".loops/t": ["built", "built"] } },
    args: ["serve"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-served`), "built 1 2\n"),
  },
  {
    name: "migrations trailing",
    want: { code: 1, behind: ".loops/t", served: {} },
    args: ["serve", "--built"],
    at: "wt",
    env: () => ({ STUB_MIGRATIONS: "behind" }),
  },
  {
    name: "the hook failing",
    want: { code: 4, serve: ["t"], behind: ".loops/t", served: {} },
    args: ["serve", "t"],
    env: () => ({ STUB_SERVE_EXIT: "4" }),
  },
  {
    name: "a name with no worktree",
    want: { code: 0, serve: ["nope"], behind: ".loops/nope", served: {} },
    args: ["serve", "nope"],
  },
  {
    name: "an installed copy",
    want: {
      code: 0,
      serve: ["t"],
      behind: ".loops/t",
      served: T,
      env: { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" },
    },
    args: ["serve"],
    at: "wt",
    ...installed,
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: { code: 0, serve: ["t"], behind: ".loops/t" },
    args: ["serve"],
    at: "wt",
    setup: nvmrc("19"),
  },
].map((c) => (c.want.served ? { ...c, after: servedAll } : c));

/** @type {CheckoutCase[]} */
const DEV_SYNC = [
  { name: "two names", want: { code: 1 }, args: ["dev-sync", "a", "b"] },
  devSync({
    name: "off the trunk",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => git(f.repo, "checkout", "-q", "-b", "other"),
  }),
  devSync({
    name: "mid-merge",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => writeFileSync(join(gitDir(f.repo), "MERGE_HEAD"), `${git(f.repo, "rev-parse", "HEAD")}\n`),
  }),
  devSync({
    name: "no origin to fetch",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => git(f.repo, "remote", "set-url", "origin", join(f.root, "gone.git")),
  }),
  devSync({ name: "up to date", want: { code: 0, trunk: "unchanged" }, args: ["dev-sync"] }),
  devSync({
    name: "a fast-forward, from a topic's worktree",
    want: { code: 0, trunk: "origin" },
    args: ["dev-sync", `${PRD}t`],
    at: "wt",
    set: (f) => remote(f, "b.txt", "feat: remote"),
  }),
];

/** The cases run through both doors, one a command. */
const BOTH = ["a name, from the main checkout", "a fast-forward, from a topic's worktree"];

/** A path under <root>/repo as a want names it ("" the repo itself). */
const inRepo = (/** @type {string} */ p) => p.replace(/^<root>\/repo\/?/, "");

/** Checks one run SEEN of case C against its want. */
function check(/** @type {CheckoutCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const at = `${c.name}: `;
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  const all = [...seen.started, ...seen.logged];
  expect(
    all.map((s) => s.file),
    `${at}the hooks started`,
  ).toEqual([
    ...(w.serve ? ["tools/serve.sh"] : []),
    ...(w.behind !== undefined ? ["tools/migrations.sh"] : []),
  ]);
  if (w.serve) expect(seen.started[0].args, `${at}serve's arguments`).toEqual(w.serve);
  if (w.behind !== undefined)
    expect(
      seen.logged.map((s) => s.args.map(inRepo)),
      `${at}behind`,
    ).toEqual([[w.behind]]);
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of all) {
    expect([s.pwd, s.cdpath, s.first], `${at}${s.file}: folder, CDPATH, PATH`).toEqual([
      "<root>/repo",
      false,
      "",
    ]);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
  }
  if (w.served) expect(JSON.parse(seen.after), `${at}served`).toEqual(w.served);
  if (w.trunk) expect(JSON.parse(seen.after), `${at}the trunk`).toEqual(w.trunk);
}

describe("what serve and dev-sync start and do", () => {
  it(
    "each case does what it should; one of each command, the same through both doors",
    async () => {
      const cases = [...SERVE, ...DEV_SYNC].map((c) => ({ ...c, frontOnly: !BOTH.includes(c.name) }));
      const { seen, differ } = await runs(
        cases.map((c, i) => /** @type {[string, Case]} */ ([i < SERVE.length ? "serve" : "dev-sync", c])),
      );
      expect(differ).toEqual([]);
      cases.forEach((c, i) => check(c, seen[i]));
    },
    scaledWait(90_000),
  );
});

describe("the check's file-list folder (RISA-2718)", () => {
  it("is gone after a check that throws", () => {
    const tmp = testTempDir("risa-files-list-");
    /** @type {Record<string, string>} */
    const sub = {};
    expect(() =>
      withFilesList({ TMPDIR: tmp }, sub, () => {
        expect(existsSync(join(sub.RISA_CHECK_FILES_LIST ?? "", ".."))).toBe(true);
        throw new Error("killed");
      }),
    ).toThrow("killed");
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("an unwritable TMPDIR runs the check without the list, saying so", () => {
    const tmp = join(testTempDir("risa-files-list-"), "gone");
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      /** @type {Record<string, string>} */
      const sub = { RISA_CHECK_FILES_LIST: "stale" };
      expect(withFilesList({ TMPDIR: tmp }, sub, () => sub.RISA_CHECK_FILES_LIST ?? "unset")).toBe("unset");
      expect(err).toHaveBeenCalledTimes(1);
    } finally {
      err.mockRestore();
    }
  });
});

describe("a child's whole stdout (RISA-2489)", () => {
  it("a library child printing past Node's 1 MB default is read whole, not 127", () => {
    const bin = join(testTempDir("risa-big-out-"), "bin");
    mkdirSync(bin);
    const size = 3_000_000;
    writeFileSync(join(bin, "bash"), `#!/bin/sh\nhead -c ${size} /dev/zero | tr '\\0' a\n`);
    chmodSync(join(bin, "bash"), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const r = libChild("trunk_unquarantined", [], bin, env, { read: true });
    expect(r.status).toBe(0);
    expect(r.out.length).toBe(size);
  });
});

describe("sync's merged output (RISA-2506)", () => {
  const repo = () => {
    const dir = testTempDir("risa-merged-");
    git(dir, "init", "-q");
    git(
      dir,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "a",
    );
    return dir;
  };

  it("leaves no temp folder, for a pass or a failing merge", () => {
    const dir = repo();
    const tmp = testTempDir("risa-merged-tmp-");
    const env = { ...process.env, TMPDIR: tmp };
    expect(merged(["--version"], dir, env)).toMatch(/^git version/);
    expect(merged(["merge", "no-such-ref"], dir, env)).not.toBe("");
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("an unwritable TMPDIR gives the same combined output, in order, without throwing", () => {
    const dir = repo();
    const good = { ...process.env, TMPDIR: testTempDir("risa-merged-tmp-") };
    const gone = { ...process.env, TMPDIR: join(testTempDir("risa-merged-tmp-"), "gone") };
    // A merge of a missing ref writes stderr; `status` then writes stdout after it.
    const args = ["-c", "alias.both=!git merge no-such-ref; git status --short --branch", "both"];
    const want = merged(args, dir, good);
    expect(want.split("\n").length).toBeGreaterThan(1);
    expect(merged(args, dir, gone)).toBe(want);
  });
});

describe("a sync's imports the trunk renamed or removed (RISA-3944)", () => {
  /** A repo on "trunk" with A's files committed, a "branch" off it; git run in it as G. */
  const repo = (/** @type {Record<string, string>} */ files) => {
    const dir = testTempDir("risa-stale-");
    const g = (/** @type {string[]} */ ...a) =>
      git(dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a);
    g("init", "-q", "-b", "trunk");
    write(dir, files);
    g("add", "-A");
    g("commit", "-qm", "base");
    g("branch", "branch");
    return { dir, g };
  };
  const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
  };
  /** Commits FILES (and RM, removed) on BRANCH. */
  const on = (
    /** @type {{ dir: string, g: (...a: string[]) => string }} */ r,
    /** @type {string} */ branch,
    /** @type {Record<string, string>} */ files,
    /** @type {string[]} */ rm = [],
  ) => {
    r.g("checkout", "-q", branch);
    write(r.dir, files);
    if (rm.length) r.g("rm", "-q", ...rm);
    r.g("add", "-A");
    r.g("commit", "-qm", `on ${branch}`, "--allow-empty");
  };
  /** The branch merged with the trunk; staleImports after. */
  const merge = (/** @type {{ dir: string, g: (...a: string[]) => string }} */ r) => {
    r.g("checkout", "-q", "branch");
    const before = r.g("rev-parse", "HEAD");
    r.g("merge", "-q", "--no-ff", "--no-edit", "trunk");
    return staleImports(r.dir, before, "trunk");
  };
  const machine = "export const m = 1;\n";

  it("names each import of a renamed file, by file and line, with the new name", () => {
    const r = repo({ "a/machine.mjs": machine, "a/keep.mjs": machine });
    r.g("mv", "a/machine.mjs", "a/machine.ts");
    r.g("commit", "-qm", "rename");
    on(r, "branch", {
      "a/use.ts": `// use\nimport { m } from "./machine.mjs";\n`,
      "b/use.mjs": `const x = 1;\nconst y = 2;\nexport { m } from "../a/machine.mjs";\n`,
    });
    expect(merge(r).sort()).toEqual([
      "a/use.ts:2 imports ./machine.mjs, which trunk renamed to a/machine.ts",
      "b/use.mjs:3 imports ../a/machine.mjs, which trunk renamed to a/machine.ts",
    ]);
  });

  it("names none for an untouched file, a door kept beside its .ts, or an import the branch repointed", () => {
    const r = repo({ "a/machine.mjs": machine, "a/door.mjs": machine, "a/keep.mjs": machine });
    r.g("mv", "a/machine.mjs", "a/machine.ts");
    // The door: renamed to .ts, then a .mjs put back beside it.
    r.g("mv", "a/door.mjs", "a/door.ts");
    r.g("commit", "-qm", "rename");
    on(r, "trunk", { "a/door.mjs": `export * from "./door.ts";\n` });
    on(r, "branch", {
      "a/use.ts": [
        `import { m } from "./keep.mjs";`,
        `import { d } from "./door.mjs";`,
        `const n = await import("./machine.ts");`,
        "",
      ].join("\n"),
    });
    expect(merge(r)).toEqual([]);
  });

  it("says removed for a file the trunk removed and the branch still imports", () => {
    const r = repo({ "a/gone.mjs": machine, "a/other.mjs": `export const o = "different";\n` });
    r.g("rm", "-q", "a/gone.mjs");
    r.g("commit", "-qm", "remove");
    on(r, "branch", { "a/use.mjs": `const g = require("./gone.mjs");\n` });
    expect(merge(r)).toEqual(["a/use.mjs:1 imports ./gone.mjs, which trunk removed"]);
  });

  it("is empty for a branch with nothing unlanded and a trunk with no renames", () => {
    const r = repo({ "a/machine.mjs": machine, "a/use.ts": `import "./machine.mjs";\n` });
    on(r, "trunk", { "a/new.ts": `import "./machine.mjs";\n` });
    expect(merge(r)).toEqual([]);
  });
});

describe("a hand-off check whose tree moved while it ran (RISA-4490)", () => {
  const RUNNER = fileURLToPath(new URL("../check-run.sh", import.meta.url));
  it("logs no failure and adds none to the slice's count; a real failure on an unmoved tree still counts", () => {
    const repo = testTempDir("risa-moved-check-");
    const g = (/** @type {string[]} */ ...a) =>
      git(repo, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a);
    g("init", "-q", "-b", "slice/t/7");
    // The check keeps its output in .loops/, ignored as a worktree's is.
    writeFileSync(join(repo, ".gitignore"), ".loops/\n");
    g("add", ".gitignore");
    g("commit", "-q", "-m", "start");
    const head = g("rev-parse", "HEAD");
    const side = testTempDir("risa-moved-log-");
    const log = join(side, "log");
    const load = join(side, "load");
    writeFileSync(load, "1 1 1\n");
    /** One slice hand-off check of the stub CMD, as risa check runs it: told the commit it named. */
    const check = (/** @type {string} */ cmd) =>
      runGroup("bash", [RUNNER, "slice", "slice hand-off", "--", "sh", "-c", cmd], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          RISA_CHECK_HEAD: head,
          RISA_CHECK_LOG: log,
          RISA_LOAD_FILE: load,
          RISA_LOAD_GATE: "off",
          RISA_LEASES: "",
          RISA_CHECK_POLL: "0.02",
          RISA_CHECK_LIMIT: "",
          RISA_CHECK_SILENCE: "",
          RISA_CHECK_BUDGET_LOAD: "1",
          RISA_CHECK_STEPS: "",
          RISA_CHECK_FILES: "",
          RISA_CHECK_FILES_LIST: "",
          RISA_CLOCK_FILE: "",
        },
      });
    // An edit lands while the check runs, and the check fails on that tree.
    const moved = `echo edit > edited.txt; echo unit > "$RISA_CHECK_STATE/step"; echo a.test.mjs > "$RISA_CHECK_STATE/failed"; exit 1`;
    expect(check(moved).status).toBe(1);
    rmSync(join(repo, "edited.txt"));
    const first = parseLog(readFileSync(log, "utf8")).runs;
    expect(first).toHaveLength(1);
    expect(failureKind(first[0])).toBeNull();
    expect(realFailures(first, repo)).toEqual([]);
    // The same failure on a tree that stood still.
    const still = `echo unit > "$RISA_CHECK_STATE/step"; echo a.test.mjs > "$RISA_CHECK_STATE/failed"; exit 1`;
    expect(check(still).status).toBe(1);
    const both = parseLog(readFileSync(log, "utf8")).runs;
    expect(both.map((r) => failureKind(r))).toEqual([null, "test"]);
    expect(realFailures(both, repo).map((r) => r.start)).toEqual([both[1].start]);
  });
});
