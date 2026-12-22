// ./land.sh's effects past the merge, and ../commands/rm.sh's registry mark: the main
// checkout's registry marked from a worktree, the landing notice, the main checkout's
// install, the run log, a hotfix without --pr or --local, the PR opened when none is,
// and the .risa-types relink. The throwaway repo is test-support/land-fixture.mjs's.
// The rest of land.sh's PR-path tests are in ./land.test.mjs; split so Vitest's
// workers spread them. Tests ../lease.sh's slots as land.sh and rm.sh use them.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { root, repo, config, git, commit, branch, useLandRepo } from "../test-support/land-fixture.mjs";
import { writeRecord } from "../sessions/sessions.ts";
import { runGroup } from "../test-support/test-temp.mjs";

useLandRepo();
// The notice board's directory, which landing/land.sh reads from the environment.
const NOTICES_DIR = "RISA_NOTICES_DIR";

// RISA-1001: a topic's worktree whose config names another paths.backlog still
// marks the main checkout's registry row and reads its items (lib.sh's backlog_run,
// the config `risa backlog` takes). The machine config lists the repo, so its
// config is found (the current checkout's risa.json); the stub backlog answers only
// on the main checkout's, its `prd set` logged. rm reads the registry in its own process
// (commands/rm-checks.ts, RISA-4577), past the stub: the main checkout's file holds the same rows,
// and the moved path none, so a read on the worktree's config finds nothing and refuses.
describe("landing/land.sh and commands/rm.sh mark the main checkout's registry from a worktree", () => {
  const STUB = `import { appendFileSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
const at = JSON.parse(readFileSync(process.env.RISA_CONFIG, "utf8")).paths.backlog;
if (at !== "plans/backlog.md") { console.error("no backlog at " + at); process.exit(1); }
if (a[0] === "prd" && a[1] === "list")
  console.log(JSON.stringify(["throwaway-x", "throwaway-y"].map((topic) => ({ topic, flags: [], hot: [] }))));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log(JSON.stringify([{ id: "B-1", status: "landed" }]));
`;
  const REGISTRY = `# Backlog tracker

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`throwaway-x\` | — | — | — | x |
| \`throwaway-y\` | — | — | — | y |

## Items
`;
  const PLAN =
    "# Plan: X\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | merged | abc |\n";
  const log = () => join(root, "prd-set.log");
  const set = () => (existsSync(log()) ? readFileSync(log(), "utf8") : "");
  /** The repo's own config (no stack hooks), the stub, and the worktree's config moving the backlog. */
  const setUp = () => {
    sampleFoldersConfig(repo);
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    delete cfg.hooks.stackDown;
    delete cfg.hooks.testDb;
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    commit(
      {
        ".gitignore": ".loops/\n",
        "loops/commands/backlog-front.ts": STUB,
        "plans/backlog.md": REGISTRY,
        "plans/throwaway-x-plan.md": PLAN,
        "plans/throwaway-y-plan.md": PLAN,
      },
      "the repo's config and its stub backlog",
    );
    git("branch", "prd/throwaway-y");
    const wt = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", "-b", "prd/throwaway-x", wt, "dev");
    writeFileSync(join(wt, "work.ts"), "1\n");
    git("-C", wt, "add", "work.ts");
    git("-C", wt, "commit", "-qm", "work");
    // Uncommitted (and hidden from status, which land checks), so the landing
    // doesn't carry the move into the main checkout.
    git("-C", wt, "update-index", "--skip-worktree", "risa.json");
    writeFileSync(
      join(wt, "risa.json"),
      JSON.stringify({ ...cfg, paths: { ...cfg.paths, backlog: "plans/moved-backlog.md" } }),
    );
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    return { wt, env: { RISA_MACHINE_CONFIG: machine, RISA_CONFIG: "", RISA_CONFIG_FOUND: "" } };
  };
  const run = (cwd, env, script, ...args) =>
    runGroup("bash", [join(repo, "loops", script), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, PRD_SET_LOG: log(), ...env },
    });

  it("land's done flags, its items read from the main checkout's backlog", () => {
    const { wt, env } = setUp();
    const r = run(
      wt,
      env,
      "landing/land.sh",
      "throwaway-x",
      "--local",
      "--force",
      "--by-user",
      "-m",
      "feat(throwaway-x): t",
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stderr).not.toContain("no backlog at");
    expect(r.stdout).toContain("Marked throwaway-x done in the PRD registry");
    expect(set()).toBe("throwaway-x flags=done\n");
  });

  it("rm's done, run from that worktree", () => {
    const { wt, env } = setUp();
    git("worktree", "add", "-q", join(repo, ".loops", "throwaway-y"), "prd/throwaway-y");
    const r = run(wt, env, "commands/rm.sh", "throwaway-y");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Marked throwaway-y done in the PRD registry (flags done)");
    expect(set()).toBe("throwaway-y flags=done\n");
  });
});

describe("landing/land.sh posts a landing notice", () => {
  const board = () => join(root, "notices");
  const notices = () =>
    existsSync(board())
      ? readdirSync(board())
          .filter((f) => /^n\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(board(), f), "utf8")))
      : [];
  const landFor = (args, extra = {}) =>
    runGroup("bash", ["loops/landing/land.sh", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        PR_HEAD: runGroup("git", ["-C", repo, "rev-parse", "prd/throwaway-x"], {
          encoding: "utf8",
        }).stdout.trim(),
        [NOTICES_DIR]: board(),
        ...extra,
      },
    });
  const prdLand = (extra) =>
    landFor(
      ["throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--force", "--no-review", "--by-user"],
      extra,
    );

  it("posts one for a code landing, with the topic and the commit, for six hours", () => {
    branch({ "web/b.ts": "2" });
    const r = prdLand();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const [n, ...more] = notices();
    expect(more).toEqual([]);
    expect(n).toMatchObject({ session: "prd-throwaway-x", topic: "throwaway-x" });
    expect(n.text).toContain(`landed prd/throwaway-x in dev as ${git("rev-parse", "--short", "origin/dev")}`);
    expect(n.text).toContain("sync at your next wave boundary");
    expect(Date.parse(n.expiresAt) - Date.parse(n.postedAt)).toBe(6 * 3600_000);
    expect(r.stdout).toContain("notice posted");
  });

  it("posts one for a local hotfix landing too", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
    const r = landFor(["hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(notices()).toMatchObject([{ session: "hotfix-throwaway-y", topic: "throwaway-y" }]);
    expect(notices()[0].text).toContain(`as ${git("rev-parse", "--short", "dev")}`);
  });

  it("posts none for a Markdown-only landing or a plan/ landing", () => {
    branch({ "docs/x.md": "d" });
    expect(prdLand().status).toBe(0);
    git("checkout", "-qb", "plan/throwaway-z");
    commit({ "plans/throwaway-z-plan.md": "p", "loops/z.sh": "z" }, "plan it");
    git("checkout", "-q", "dev");
    const r = landFor(["plan/throwaway-z", "-m", "docs(throwaway-z): plan"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(notices()).toEqual([]);
  });

  it("still lands when the notice can't be posted", () => {
    branch({ "web/b.ts": "2" });
    writeFileSync(join(root, "not-a-dir"), "x");
    const r = prdLand({ [NOTICES_DIR]: join(root, "not-a-dir", "notices") });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Landed prd/throwaway-x");
    expect(r.stderr).toContain("couldn't post the landing notice");
  });
});

// B-432: a landing that changes dependencies runs the install in the main
// checkout only when it is on dev, at the landed tip and clean of those files;
// otherwise, or when the install fails, it posts a notice and installs nothing.
// A stub pnpm logs where it ran.
describe("landing/land.sh brings the main checkout's install up to date", () => {
  const installs = () => join(root, "installs.log");
  const board = () => join(root, "notices");
  const installed = () => (existsSync(installs()) ? readFileSync(installs(), "utf8") : "");
  const installNotices = () =>
    existsSync(board())
      ? readdirSync(board())
          .filter((f) => /^n\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(board(), f), "utf8")))
          .filter((n) => n.text.includes("install"))
      : [];
  const env = (extra = {}) => ({
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    [NOTICES_DIR]: board(),
    INSTALL_LOG: installs(),
    // A failed install keeps its log (lib.sh main_install): in the test's root, removed with it.
    TMPDIR: root,
    ...extra,
  });
  const landPr = (extra) =>
    runGroup(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t",
        "--force",
        "--no-review",
        "--by-user",
      ],
      { cwd: repo, encoding: "utf8", env: env({ PR_HEAD: git("rev-parse", "prd/throwaway-x"), ...extra }) },
    );
  beforeEach(() => {
    writeFileSync(
      join(root, "bin", "pnpm"),
      '#!/usr/bin/env bash\necho "$PWD $*" >> "$INSTALL_LOG"\n[[ -z ${INSTALL_FAIL:-} ]] || { echo "lockfile out of date" >&2; exit 1; }\n',
    );
    chmodSync(join(root, "bin", "pnpm"), 0o755);
  });

  it("installs after a landing that changes the lockfile, on dev at the landed tip", () => {
    branch({ "pnpm-lock.yaml": "lock\n" });
    const r = landPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
    expect(r.stdout).toContain("dependencies changed: installed them in the main checkout");
    expect(installNotices()).toEqual([]);
  });

  it("installs after a local landing that changes a package.json, and not for other files", () => {
    // No landing for the other files: its install step alone, on a checkout that could install.
    const other = runGroup(
      "bash",
      ["-c", 'source loops/shared/lib.sh && main_install "$@"', "_", git("rev-parse", "dev"), "lib/c.ts"],
      { cwd: repo, encoding: "utf8", env: env() },
    );
    expect(other.status, other.stderr).toBe(0);
    expect(other.stdout).toBe("");
    expect(installed()).toBe("");
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "lib/package.json": "{}\n" }, "a dependency");
    git("checkout", "-q", "dev");
    const r = runGroup(
      "bash",
      ["loops/landing/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"],
      { cwd: repo, encoding: "utf8", env: env() },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
  });

  it("a checkout with uncommitted changes to a package.json gets a notice and no install", () => {
    commit({ "lib/package.json": "{}\n" }, "a package");
    git("push", "-q", "origin", "dev");
    branch({ "pnpm-lock.yaml": "lock\n" });
    writeFileSync(join(repo, "lib/package.json"), '{ "the user": "editing" }\n');
    const r = landPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe("");
    expect(r.stdout).toContain(
      "the main checkout's install didn't run: it has uncommitted changes to the lockfile or a package.json",
    );
    const [n, ...more] = installNotices();
    expect(more).toEqual([]);
    expect(n).toMatchObject({ session: "prd-throwaway-x", topic: "throwaway-x" });
    expect(n.text).toContain("needs its install by hand: it has uncommitted changes");
    expect(readFileSync(join(repo, "lib/package.json"), "utf8")).toContain("editing");
  });

  it("a checkout off dev, or behind the landed tip, installs nothing and says why", () => {
    const mainInstall = (sha) =>
      runGroup(
        "bash",
        [
          "-c",
          'source loops/shared/lib.sh && main_install "$@" || echo "why=$install_why"',
          "_",
          sha,
          "pnpm-lock.yaml",
        ],
        { cwd: repo, encoding: "utf8", env: env() },
      );
    branch({ "pnpm-lock.yaml": "lock\n" });
    const behind = git("rev-parse", "--short=7", "prd/throwaway-x");
    let r = mainInstall(git("rev-parse", "prd/throwaway-x"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`didn't run: it isn't at the landed tip ${behind}`);
    expect(r.stdout).toContain(`why=it isn't at the landed tip ${behind}`);
    git("checkout", "-q", "feature");
    r = mainInstall(git("rev-parse", "dev"));
    expect(r.stdout).toContain("didn't run: it isn't on dev");
    expect(r.stdout).toContain("why=it isn't on dev");
    expect(installed()).toBe("");
  });

  it("a failed install gets a notice, once, and the landing still stands", () => {
    branch({ "pnpm-lock.yaml": "lock\n" });
    const r = landPr({ INSTALL_FAIL: "1" });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
    expect(r.stdout).toContain("lockfile out of date");
    expect(r.stdout).toContain("didn't run: the install failed (its log: ");
    expect(installNotices()).toHaveLength(1);
    expect(installNotices()[0].text).toContain("by hand: the install failed");
  });
});

describe("landing/land.sh's run log", () => {
  const log = () => join(root, "run-log.jsonl");
  const events = () =>
    existsSync(log())
      ? readFileSync(log(), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const landFor = (extra = {}) =>
    runGroup(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          RISA_NOTICES_DIR: join(root, "notices"),
          RISA_RUN_LOG: log(),
          ...extra,
        },
      },
    );

  it("records a landing's start and its end, landed", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const [start, end, ...more] = events();
    expect(more).toEqual([]);
    expect(start).toMatchObject({
      kind: "land-start",
      topic: "throwaway-x",
      branch: "prd/throwaway-x",
      path: "pr",
    });
    expect(end).toMatchObject({ kind: "land-end", topic: "throwaway-x", exit: 0, landed: true, path: "pr" });
    expect(end.seconds).toBeGreaterThanOrEqual(0);
  });

  it("records a failed landing's failure, with its exit", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor({ GH_MERGE_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(events().map((e) => e.kind)).toEqual(["land-start", "land-end"]);
    expect(events()[1]).toMatchObject({ landed: false, exit: r.status });
  });

  it("a run log it can't write never stops a landing", () => {
    branch({ "web/b.ts": "2" });
    writeFileSync(join(root, "not-a-dir"), "x");
    const r = landFor({ RISA_RUN_LOG: join(root, "not-a-dir", "run-log.jsonl") });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Landed prd/throwaway-x");
  });
});

describe("a hotfix without --pr or --local (RISA-1562)", () => {
  // Its record's by (prd.sh hotfix --by), in a records' folder of the test's own.
  const refusal = (by) => {
    const dir = join(root, "sessions");
    if (by) writeRecord(dir, "hotfix-throwaway-y", { kind: "hotfix", topic: "throwaway-y", by });
    const r = runGroup("bash", ["loops/landing/land.sh", "hotfix/throwaway-y", "-m", "fix(web): y"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RISA_SESSIONS_DIR: dir },
    });
    expect(r.status).not.toBe(0);
    return r.stderr;
  };

  it("names the user as the chooser for one the user started, or with no record", () => {
    for (const by of [null, "user"])
      expect(refusal(by)).toContain('the user chooses: ask them "PR or local?", then pass --pr or --local');
  });

  // land.sh reads any by but the user's alike: one session's kind stands for them all.
  it("names the session as the chooser for one the coordinator started", () => {
    const err = refusal("coordinator");
    expect(err).toContain(`hotfix-throwaway-y's session chooses (started by coordinator, not the user)`);
    expect(err).toContain(
      "--local for a docs or tooling-only fix or a one-file fix with green CI, else --pr",
    );
    expect(err).not.toContain("PR or local?");
  });
});

// The unsynced landing: dev moved on files the branch doesn't touch. A stub
// `pnpm` logs its steps, and the seam stops the PR path before the merge.

// RISA-1517: `land --pr` with no open PR opens it through landing/pr.sh, then lands it; a
// landing/pr.sh that fails leaves the old refusal. The stub gh lists no PR until its create.
describe("landing/land.sh opens the PR itself when none is open", () => {
  const log = () => join(root, "gh-create.log");
  const landNoPr = (extra = {}) => {
    branch({ "web/b.ts": "2" });
    return runGroup(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "--pr",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          GH_NO_PR: "1",
          GH_CREATE_LOG: log(),
          ...extra,
        },
      },
    );
  };

  it("opens one with landing/pr.sh and goes on to land it", () => {
    const r = landNoPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const created = readFileSync(log(), "utf8");
    expect(created).toContain("pr create");
    expect(created).toContain("--head prd/throwaway-x");
    expect(created).toContain("--title feat(throwaway-x): t (B-1)");
    expect(r.stdout).toContain("opened https://example.test/pr/7");
    expect(r.stdout).toContain("Landed prd/throwaway-x");
    expect(git("merge-base", "--is-ancestor", "prd/throwaway-x", "origin/dev")).toBe("");
  });

  it("dies with the no-PR message when landing/pr.sh fails", () => {
    const r = landNoPr({ GH_CREATE_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(existsSync(log())).toBe(false);
    expect(r.stderr).toContain("pr.sh couldn't open the PR");
    expect(r.stderr).toContain("no open PR from prd/throwaway-x into dev: open it with");
    expect(r.stdout).not.toContain("Landed prd/throwaway-x");
  });
});

// RISA-1981: a landing, sync or dev-sync that moves the project's risaVersion relinks
// `.risa-types` in that checkout (relink_types, types-link.ts moved), so a hotfix
// bumping the pin needs no `risa types link` by hand. Fake releases under a temp HOME.
describe("a move of risaVersion relinks .risa-types", () => {
  const home = () => join(root, "home");
  const release = (/** @type {string} */ v) => join(home(), ".risa", "releases", `v${v}`, "types");
  // The checkout's own config, which the scripts read too: the test's, with its pin.
  const pin = (/** @type {string} */ v) => ({
    "risa.json": `${JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), risaVersion: v }, null, 2)}\n`,
  });
  const target = (/** @type {string} */ dir) => realpathSync(join(dir, ".risa-types"));
  const env = () => ({
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    HOME: home(),
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_LOAD_GATE: "off",
  });
  /** dev pins 0.8.0 (and ignores the link and .loops/ when LINKED), pushed; its link made. */
  const pinned = ({ linked = true } = {}) => {
    for (const v of ["0.8.0", "0.8.2", "0.9.0"]) {
      mkdirSync(release(v), { recursive: true });
      writeFileSync(join(release(v), "hub-read.d.mts"), "export {};\n");
    }
    commit({ ...pin("0.8.0"), ".gitignore": linked ? "/.risa-types\n/.loops/\n" : "/.loops/\n" }, "pin");
    git("push", "-q", "origin", "dev");
    if (linked) symlinkSync(release("0.8.0"), join(repo, ".risa-types"));
  };
  const landLocal = (/** @type {Record<string, string>} */ files) => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit(files, "a hotfix");
    git("checkout", "-q", "dev");
    return runGroup(
      "bash",
      ["loops/landing/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): y"],
      {
        cwd: repo,
        encoding: "utf8",
        env: env(),
      },
    );
  };

  it("a landing's main checkout: relinked on the PR path's dev-sync and the local merge", () => {
    pinned();
    branch(pin("0.8.2"));
    let r = runGroup(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "fix(throwaway-x): t",
        "--force",
        "--no-review",
        "--by-user",
      ],
      { cwd: repo, encoding: "utf8", env: { ...env(), PR_HEAD: git("rev-parse", "prd/throwaway-x") } },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.8.2");
    expect(target(repo)).toBe(realpathSync(release("0.8.2")));
    r = landLocal(pin("0.8.0"));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.8.0");
    expect(target(repo)).toBe(realpathSync(release("0.8.0")));
  });

  it("a landing in a project with no .risa-types makes none", () => {
    pinned({ linked: false });
    const r = landLocal(pin("0.8.2"));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(lstatSync(join(repo, ".risa-types"), { throwIfNoEntry: false })).toBeUndefined();
    expect(r.stdout).not.toContain("relinked");
  });

  it("a sync relinks its worktree when it brings a pin move, and leaves the link otherwise", () => {
    pinned();
    branch({ "web/b.ts": "2" });
    const wt = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", wt, "prd/throwaway-x");
    // A link off the pin: a sync that doesn't move the pin leaves it there.
    symlinkSync(release("0.8.2"), join(wt, ".risa-types"));
    const sync = () =>
      runGroup(process.execPath, [join(wt, "loops/commands/cli.ts"), "sync", "--force"], {
        cwd: wt,
        encoding: "utf8",
        env: env(),
      });
    commit({ "web/c.ts": "3" }, "no pin move");
    let r = sync();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("relinked");
    expect(target(wt)).toBe(realpathSync(release("0.8.2")));
    commit(pin("0.9.0"), "the pin moves");
    r = sync();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.9.0");
    expect(target(wt)).toBe(realpathSync(release("0.9.0")));
  });
});
