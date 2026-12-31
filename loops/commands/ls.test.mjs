// `prd status` (ls.sh) on a fixture registry: a held row shows its hold's date
// and reason when it has one, the hold alone when it doesn't (RISA-986). A
// throwaway repo with the scripts and the backlog CLI copied in and
// the fixture config without its stack and test database hooks: nothing here
// touches real containers, slots or worktrees.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const HERE = new URL("..", import.meta.url).pathname;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const BACKLOG = `# Backlog tracker

Intro.

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | standing, hold (2026-11-21: waits on the user) | — | — | standing fixes |
| \`beta\` | hold | — | — | [plan](beta-plan.md) |
| \`gamma\` | — | — | — | to write |
| \`delta\` | hold (2026-11-22: follows alpha: waits for the user's pick at its checkpoint) | — | — | chain |
| \`epsilon\` | hold (2026-11-23: the user, 2026-11-23: waits for the user's pick at its checkpoint) | — | — | chain |
| \`zeta\` | hold (2026-11-24: follows beta: waits for the user's pick at its checkpoint) | — | — | chain |
| \`theta\` | hold (2026-11-25: waiting for API: release approval) | — | — | own |
| \`iota\` | hold (2026-11-25: waiting for database: release approval) | — | — | own |
| \`eta\` | hold (2026-11-24: the user, 2026-11-24: a reason of its own, long enough that the short status cuts it before its end) | — | — | own |

## Items

### B-1 · bug · Something in gamma

- status: triaged
- prd: gamma
`;

let root, main, release, home, env;
/** A throwaway repo at DIR with the scripts, the config reader, fleet/pin.ts and the backlog CLI. */
const repoAt = (/** @type {string} */ dir) => {
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  // The scripts, fleet/pin.ts, the backlog CLI and status-extra.ts (every Node part ls.sh prints,
  // RISA-4483) with what they import, not the modules the scripts run (shell: false). The env
  // names the test's own folders, so the machine's sessions and workers never reach the output.
  copyLoops(dir, {
    roots: [
      "loops/fleet/pin.ts",
      "loops/commands/status-extra.ts",
      "loops/commands/backlog-front.ts",
      "loops/commands/parked-lanes.ts",
      "loops/sessions/sessions.ts",
    ],
    extra: [
      ...readdirSync(HERE).filter((f) => f.endsWith(".sh")),
      ...readdirSync(join(HERE, "commands"))
        .filter((f) => f.endsWith(".sh"))
        .map((f) => `commands/${f}`),
      "shared/lib.sh",
      "dispatch/parked-mark.sh",
    ],
    shell: false,
  });
  cpSync(join(HERE, "../backlog"), join(dir, "backlog"), {
    recursive: true,
    filter: (src) => !/\.test\.mjs$/.test(src),
  });
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans/backlog.md"), BACKLOG);
  writeFileSync(join(dir, ".gitignore"), ".loops/\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "chore: init");
  return dir;
};
/** The fixture config without its stack and test database hooks, at NAME, its risaVersion PIN (none: unset). */
const configAt = (/** @type {string} */ name, /** @type {string | undefined} */ pin) => {
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$|^serve$/.test(h)) delete raw.hooks[h];
  if (pin === undefined) delete raw.risaVersion;
  else raw.risaVersion = pin;
  const config = join(root, name);
  writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
  return config;
};
beforeAll(() => {
  root = realpathSync(tempDir("ls-test-"));
  // HOME is the test's own: no machine config, and a release folder of its own.
  home = join(root, "home");
  main = repoAt(join(root, "repo"));
  // A repo standing as a release install, v0.2.0: ls.sh runs from it.
  release = repoAt(join(home, ".risa", "releases", "v0.2.0"));
  withoutParts(release);
  env = {
    ...process.env,
    ...compileCache(root),
    HOME: home,
    RISA_CONFIG: configAt("risa.json"),
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_BROWSER_LEASES: join(root, "leases/browser"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_USAGE_DIR: join(root, "usage"),
    RISA_NOTICES_DIR: join(root, "notices"),
  };
});
afterAll(() => removeTemp(root));

/** `prd status` from the tool at TOOL, on the config with risaVersion PIN. */
const status = (/** @type {string} */ tool, /** @type {string | null} */ pin = null) =>
  spawnSync("bash", [join(tool, "loops", "commands", "ls.sh")], {
    cwd: tool,
    encoding: "utf8",
    env:
      pin === null ? env : { ...env, RISA_CONFIG: configAt(`risa-${pin || "none"}.json`, pin || undefined) },
    input: "",
  });

/** TOOL's status without its Node parts (status-extra.test.mjs's): a blank module in their place. */
const withoutParts = (/** @type {string} */ tool) =>
  writeFileSync(join(tool, "loops/commands/status-extra.ts"), "");

describe("prd status: holds", () => {
  // The holds alone come from the Node parts: every later block reads ls.sh's own lines, many runs each.
  afterAll(() => withoutParts(main));

  // The full one with a pin another release's: from a checkout it warns of none (RISA-1050).
  it("--short groups holds sharing a reason after its date and setter; full status keeps a line a hold (RISA-1956)", () => {
    const pinned = { ...env, RISA_CONFIG: configAt("risa-0.1.8.json", "0.1.8") };
    const holds = (/** @type {string[]} */ args) => {
      const r = runGroup("bash", [join(main, "loops", "commands", "ls.sh"), ...args], {
        cwd: main,
        encoding: "utf8",
        env: pinned,
        input: "",
      });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).not.toContain("risa version:");
      return /^Holds\n((?: {2}.*\n)*)/m.exec(String(r.stdout))?.[1].trimEnd().split("\n");
    };
    const pick = "waits for the user's pick at its checkpoint";
    const own =
      "eta: on hold since 2026-11-24: the user, 2026-11-24: a reason of its own, long enough that the short status cuts it before its end";
    expect(holds(["--short"])).toEqual([
      "  alpha: on hold since 2026-11-21: waits on the user",
      "  beta: on hold",
      `  ${pick}, 3: delta, epsilon, zeta`,
      "  theta: on hold since 2026-11-25: waiting for API: release approval",
      "  iota: on hold since 2026-11-25: waiting for database: release approval",
      `  ${own.slice(0, 99).trimEnd()}…`,
    ]);
    expect(holds([])).toEqual([
      "  alpha: on hold since 2026-11-21: waits on the user",
      "  beta: on hold",
      `  delta: on hold since 2026-11-22: follows alpha: ${pick}`,
      `  epsilon: on hold since 2026-11-23: the user, 2026-11-23: ${pick}`,
      `  zeta: on hold since 2026-11-24: follows beta: ${pick}`,
      "  theta: on hold since 2026-11-25: waiting for API: release approval",
      "  iota: on hold since 2026-11-25: waiting for database: release approval",
      `  ${own}`,
    ]);
  });
});

describe("prd status: the pinned risa against the release running (RISA-1050)", () => {
  const WARNING = "risa version: this project pins v0.1.8 (risaVersion) but release v0.2.0 is running";

  it("a pin of 0.1.8 under release v0.2.0 prints one line naming both, first", () => {
    const r = status(release, "0.1.8");
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(r.stdout.startsWith(`${WARNING}\n\nNAME `)).toBe(true);
    expect(r.stdout.split("risa version:").length - 1).toBe(1);
  });

  it("prints nothing for an equal pin or no pin", () => {
    for (const pin of ["0.2.0", ""]) {
      const r = status(release, pin);
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).not.toContain("risa version:");
    }
  });
});

describe("prd status: a topic down idle (RISA-5240)", () => {
  it("counts no lane for it, and says it is down and what brings it back, in both forms", () => {
    git(main, "worktree", "add", "-q", join(main, ".loops", "garden"), "-b", "prd/garden");
    const record = (/** @type {object} */ more) => {
      mkdirSync(join(root, "sessions"), { recursive: true });
      const fields = { kind: "prd", topic: "garden", pid: 999_999, started: "2027-01-15T01:00:00Z", ...more };
      writeFileSync(join(root, "sessions", "prd-garden.json"), JSON.stringify(fields));
    };
    record({});
    expect(status(main).stdout).toContain("PRD worktrees: 1 of 4");
    record({ idleEnd: { at: "2027-01-15T03:00:00Z", items: [], question: "a9" } });
    const short = runGroup("bash", [join(main, "loops", "commands", "ls.sh"), "--short"], {
      cwd: main,
      encoding: "utf8",
      env,
    });
    for (const out of [status(main).stdout, short.stdout]) {
      expect(out).toContain("PRD worktrees: 0 of 4");
      expect(out).toMatch(/^down: garden, .*back once a9 is answered/m);
    }
    // A read that fails is said, never shown as no topic down.
    const cli = join(main, "loops", "commands", "parked-lanes.ts");
    const code = readFileSync(cli, "utf8");
    writeFileSync(cli, 'console.error("boom"); process.exit(3);\n');
    const failed = status(main);
    writeFileSync(cli, code);
    expect(failed.stdout).toContain("PRD worktrees: 1 of 4");
    expect(failed.stdout).toMatch(/^parked: .*can't be read \(exit 3\)/m);
    expect(failed.stderr).toContain("boom");
    // One the dispatcher found parked holds no lane either, till somebody is in it again (RISA-5999).
    const state = join(main, ".loops", ".dispatch.json");
    writeFileSync(state, JSON.stringify({ parkedLanes: ["garden", "gone"] }, null, 2));
    record({});
    const parked = status(main).stdout;
    expect(parked).toContain("PRD worktrees: 0 of 4");
    expect(parked).toMatch(/^parked: garden, nobody in its worktree, its lane free/m);
    expect(parked).not.toContain("parked: gone");
    record({ pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString() });
    expect(status(main).stdout).toContain("PRD worktrees: 1 of 4");
    rmSync(state);
    rmSync(join(root, "sessions", "prd-garden.json"));
    git(main, "worktree", "remove", join(main, ".loops", "garden"));
  });
});

describe("prd status: its own steps are bounded (RISA-1129)", () => {
  /** A config whose stackReady and testDb hooks answer at once, or block for a minute under RISA_TEST_BLOCK=1. */
  let hooked;
  beforeAll(() => {
    const hook = join(root, "slow-hook.sh");
    writeFileSync(
      hook,
      [
        "[[ ${RISA_TEST_BLOCK:-} != 1 ]] || sleep 60",
        'case $1 in status) echo "test database: up (fixture)" ;; *) echo ready=1 ;; esac',
        "",
      ].join("\n"),
    );
    const raw = JSON.parse(readFileSync(configAt("risa-hooked.json"), "utf8"));
    raw.hooks.stackReady = `bash '${hook}'`;
    raw.hooks.testDb = `bash '${hook}'`;
    hooked = join(root, "risa-hooked.json");
    writeFileSync(hooked, `${JSON.stringify(raw, null, 2)}\n`);
    git(main, "worktree", "add", "-q", join(main, ".loops", "feat"), "-b", "feat");
  });
  const run = (/** @type {Record<string, string>} */ extra) =>
    spawnSync("bash", [join(main, "loops", "commands", "ls.sh")], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: hooked, RISA_STATUS_BOUND: "1", ...extra },
      input: "",
      timeout: 30_000,
    });

  it(
    "a hook that blocks is cut off at the bound and named in its place",
    () => {
      const r = run({ RISA_TEST_BLOCK: "1" });
      // Unbounded, the two hooks would block a minute each, past run's 30 s timeout (status null).
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/^feat +\? +feat .*\n^status: stackReady\b.*\bfeat\b.*\b1s$/m);
      expect(r.stdout).toMatch(/^status: testDb\b.*\b1s$/m);
      expect(r.stdout).not.toContain("test database: up");
      expect(r.stdout).toMatch(/^load: /m);
      expect(r.stdout).toMatch(/^disk: /m);
    },
    scaledWait(30_000),
  );

  it(
    "with nothing blocking, the output is as it was",
    () => {
      const r = run({});
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(r.stdout).not.toContain("skipped after");
      expect(r.stdout).toMatch(/^feat +- +feat +\+0 dev +clean +none +-$/m);
      expect(r.stdout).toMatch(/\n\ntest database: up \(fixture\)\n\n/);
      expect(r.stdout).toMatch(/\n\nload: .*\n(.*\n)?disk: /);
    },
    scaledWait(30_000),
  );
});

describe("prd status: a worktree removed while it reads (RISA-2540)", () => {
  const realGit = String(process.env.PATH)
    .split(":")
    .map((d) => join(d, "git"))
    .find((f) => existsSync(f));
  const gone = () => join(main, ".loops", "gone");
  const stays = () => join(main, ".loops", "stays");
  /** The two slice worktrees: gone (slice/demo/1, removed mid-run) and stays (slice/demo/2), afresh. */
  const worktrees = () => {
    git(main, "worktree", "prune");
    if (!git(main, "branch", "--list", "prd/demo")) git(main, "branch", "prd/demo");
    for (const [dir, branch] of [
      [gone(), "slice/demo/1"],
      [stays(), "slice/demo/2"],
    ]) {
      if (existsSync(dir)) continue;
      const known = git(main, "branch", "--list", branch);
      git(main, "worktree", "add", "-q", ...(known ? [dir, branch] : ["-b", branch, dir, "prd/demo"]));
    }
  };
  /**
   * `prd status` with a git first on PATH that counts its calls with -C <gone> into a log and,
   * on the Nth (0: never), removes that folder before it runs the real git.
   */
  const run = (/** @type {number} */ n) => {
    const bin = testTempDir("ls-git-");
    const log = join(bin, "calls.log");
    writeFileSync(
      join(bin, "git"),
      [
        "#!/usr/bin/env bash",
        'prev=""',
        'for a in "$@"; do',
        '  if [[ $prev == -C && ${a%/} == "$RISA_TEST_GONE" ]]; then',
        '    echo "$*" >>"$RISA_TEST_LOG"',
        '    c=$(wc -l <"$RISA_TEST_LOG")',
        '    ((c != RISA_TEST_N)) || rm -rf "$RISA_TEST_GONE"',
        "    break",
        "  fi",
        "  prev=$a",
        "done",
        `exec '${realGit}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "git"), 0o755);
    const r = runGroup("bash", [join(main, "loops", "commands", "ls.sh")], {
      cwd: main,
      encoding: "utf8",
      env: {
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        RISA_TEST_GONE: gone(),
        RISA_TEST_LOG: log,
        RISA_TEST_N: String(n),
      },
      input: "",
    });
    const calls = existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
    return { status: r.status, stdout: String(r.stdout), stderr: String(r.stderr), calls };
  };
  const clean = (/** @type {{ status: number | null, stdout: string, stderr: string }} */ r) => {
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(r.stderr).not.toMatch(/fatal:|cannot change to/);
    expect(r.stdout).not.toMatch(/^ {2}gone: *$/m);
    expect(r.stdout).toMatch(/^stays +- +slice\/demo\/2 +\+0 prd\/demo +clean +none +-$/m);
    expect(r.stdout).toMatch(/^ {2}stays: \S/m);
  };

  it(
    "gone before its first read: no row, no Slices line, no fatal:, the other row intact",
    () => {
      worktrees();
      const r = run(1);
      expect(existsSync(gone())).toBe(false);
      clean(r);
      expect(r.stdout).not.toMatch(/^gone\b/m);
      expect(r.stdout).not.toMatch(/slice\/demo\/1/);
      expect(r.stdout).not.toMatch(/^ {2}gone:/m);
    },
    scaledWait(60_000),
  );

  it(
    "gone at a later read: no empty state line and no fatal:",
    () => {
      worktrees();
      const whole = run(0);
      clean(whole);
      expect(whole.stdout).toMatch(/^gone +- +slice\/demo\/1 /m);
      expect(whole.stdout).toMatch(/^ {2}gone: \S/m);
      // Its branch and HEAD come from the one worktree list (RISA-4457), so its own reads are few:
      // each run of ls.sh takes seconds, so the second and the last. The first is the case above.
      expect(whole.calls.length).toBeGreaterThan(1);
      for (const n of new Set([2, whole.calls.length])) {
        worktrees();
        const r = run(n);
        expect(existsSync(gone()), `call ${n}`).toBe(false);
        clean(r);
      }
    },
    scaledWait(120_000),
  );
});

// RISA-4457: status read each worktree's branch and HEAD with a git of its own, five times
// over, and the worktree list once per stack hook call: ~300 gits on a busy machine.
describe("prd status: one worktree list for the run (RISA-4457)", () => {
  it(
    "reads the worktree list once, and asks git the branch only of a folder the list lacks",
    () => {
      if (!git(main, "branch", "--list", "prd/four")) git(main, "branch", "prd/four");
      const four = [
        ["four", "prd/four"],
        ["four-1", "slice/four/1"],
        ["four-2", "slice/four/2"],
        ["four-3", "slice/four/3"],
      ].map(([name, branch]) => {
        const dir = join(main, ".loops", name);
        if (!existsSync(dir))
          git(
            main,
            "worktree",
            "add",
            "-q",
            ...(branch === "prd/four" ? [dir, branch] : ["-b", branch, dir, "prd/four"]),
          );
        return dir;
      });
      // A folder in .loops that is no worktree of the repo.
      const plain = join(main, ".loops", "notes");
      mkdirSync(plain, { recursive: true });
      const bin = testTempDir("ls-count-");
      const log = join(bin, "calls.log");
      const realGit = String(process.env.PATH)
        .split(":")
        .map((d) => join(d, "git"))
        .find((f) => existsSync(f));
      // Each git with the command line of the process that started it.
      writeFileSync(
        join(bin, "git"),
        `#!/usr/bin/env bash\nprintf '%s\\t%s\\n' "$(ps -o args= -p "$PPID")" "$*" >>"${log}"\nexec '${realGit}' "$@"\n`,
      );
      chmodSync(join(bin, "git"), 0o755);
      // The config in the checkout, as a project keeps it: the stack hook's main checkout is
      // then read from .git, not from a worktree list of its own.
      const config = join(main, "risa.json");
      writeFileSync(config, readFileSync(configAt("risa-count.json"), "utf8"));
      const r = runGroup("bash", [join(main, "loops", "commands", "ls.sh")], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, PATH: `${bin}:${process.env.PATH}`, RISA_CONFIG: config },
        input: "",
      });
      rmSync(config);
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      for (const dir of four) expect(r.stdout).toMatch(new RegExp(`^${dir.split("/").pop()} `, "m"));
      const own = readFileSync(log, "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => l.split("\t"))
        .filter(([parent]) => parent.includes("commands/ls.sh"))
        .map(([, args]) => args);
      expect(own.filter((a) => / worktree list --porcelain$/.test(a))).toHaveLength(1);
      expect(own.filter((a) => / branch --show-current$/.test(a))).toEqual([
        `-C ${plain} branch --show-current`,
      ]);
    },
    scaledWait(60_000),
  );
});
