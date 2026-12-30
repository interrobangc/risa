// A found config from another checkout doesn't stick (RISA-1356): a slice agent's
// shell inherits RISA_CONFIG and its mark RISA_CONFIG_FOUND from its orchestrator's
// session, pointing at the PRD worktree's config. Run in a slice worktree whose config
// differs, a risa command, its check and the Node loader read the slice's; run in the
// PRD worktree, the PRD's; a pinned RISA_CONFIG (no mark) stays. On the sample project
// in a temp dir, with no machine config (find_repo's unlisted path).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

describe("a found config from the PRD worktree, in a slice worktree", () => {
  let root = "";
  let main = "";
  let prd = "";
  let slice = "";
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  // The orchestrator's environment: its found pair names the PRD worktree's config.
  const envFor = (/** @type {Record<string, string>} */ extra = {}) => {
    const env = { ...process.env, RISA_MACHINE_CONFIG: "", ...extra };
    delete env.RISA_MAIN;
    return env;
  };
  const found = () => {
    const config = join(prd, "risa.json");
    return envFor({ RISA_CONFIG: config, RISA_CONFIG_FOUND: config });
  };
  const run = (/** @type {string} */ cwd, /** @type {string[]} */ args, env = found()) => {
    const r = spawnSync(args[0] ?? "", args.slice(1), { cwd, encoding: "utf8", env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  // What lib.sh (every risa command's start) leaves in RISA_CONFIG.
  const libConfig = (/** @type {string} */ cwd, env = found()) =>
    run(
      cwd,
      ["bash", "-c", `source "${join(main, "loops/shared/lib.sh")}" && echo "$RISA_CONFIG"`],
      env,
    ).out.trim();
  // The config Node's loader reads there (a project test's loadConfig).
  const nodeConfig = (/** @type {string} */ cwd, env = found()) =>
    run(
      cwd,
      [
        "node",
        "--input-type=module",
        "-e",
        `const { loadConfig } = await import(${JSON.stringify(join(main, "loops/config/config.ts"))}); console.log(loadConfig().path);`,
      ],
      env,
    ).out.trim();

  beforeAll(() => {
    root = realpathSync(tempDir("slice-config-env-"));
    main = join(root, "main");
    makeRepo(main);
    // The check plan reads the tier data through the core's reader in ci.
    mkdirSync(join(main, "ci"));
    copyFileSync(join(import.meta.dirname, "../ci/tier-data.mjs"), join(main, "ci/tier-data.mjs"));
    prd = join(main, ".loops/x");
    slice = join(main, ".loops/x-1");
    git(main, "worktree", "add", "-q", "-b", "topic/x", prd);
    git(main, "worktree", "add", "-q", "-b", "part/x/1", slice, "topic/x");
    // The slice's config differs: its own check hook.
    writeFileSync(
      join(slice, "slice-check.sh"),
      '#!/usr/bin/env bash\necho "the slice\'s check: $*" | tee -a "${HOOK_MARK:-/dev/null}"\n',
      {
        mode: 0o755,
      },
    );
    const config = JSON.parse(readFileSync(join(slice, "risa.json"), "utf8"));
    config.hooks.check = "./slice-check.sh";
    writeFileSync(join(slice, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
    git(slice, "add", ".");
    git(slice, "commit", "-q", "--no-verify", "-m", "feat: the slice's own check");
  });
  afterAll(() => removeTemp(root));

  it("shared/lib.sh re-finds the slice's own config; in the PRD worktree it keeps the PRD's", () => {
    expect(libConfig(slice)).toBe(join(slice, "risa.json"));
    expect(libConfig(prd)).toBe(join(prd, "risa.json"));
  });

  it("Node's loader reads the slice's config in the slice, the PRD's in the PRD worktree", () => {
    expect(nodeConfig(slice)).toBe(join(slice, "risa.json"));
    expect(nodeConfig(prd)).toBe(join(prd, "risa.json"));
  });

  it("the slice check runs the slice config's check hook, not the PRD's", () => {
    // The slice check is quiet (check-run.sh): the hook's line goes to a mark file too.
    const mark = join(root, "hook-mark");
    const r = run(slice, [process.execPath, join(main, "loops/commands/cli.ts"), "check", "--quick", "t"], {
      ...found(),
      HOOK_MARK: mark,
      // No turn among the machine's checks, nor a wait for its load.
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_LOAD_GATE: "off",
    });
    expect(readFileSync(mark, "utf8")).toContain("the slice's check: slice");
    expect(r.out).not.toContain("sample check");
    expect(r.status).toBe(0);
  });

  it("a pinned RISA_CONFIG (no found mark) stays, in either worktree", () => {
    const pin = envFor({ RISA_CONFIG: join(prd, "risa.json") });
    expect(libConfig(slice, pin)).toBe(join(prd, "risa.json"));
    expect(nodeConfig(slice, pin)).toBe(join(prd, "risa.json"));
  });
});

// Another project's sessions folder doesn't stick (RISA-1910): a session's shell carries
// its project's RISA_SESSIONS_DIR (`<repo>/.loops/.sessions`), and a risa command run in
// another project's checkout read that project's sessions ("backlog is already live"). Two
// sample repos A and B, both in a temp machine config; B's backlog session is live.
describe("a session's RISA_SESSIONS_DIR, in another project's checkout", () => {
  let root = "";
  let a = "";
  let b = "";
  // Live for each session: this process, and for a second one of the same project a child of it, as
  // young as its record: an older process under a record's pid counts as another's.
  const live = process.pid;
  /** @type {ReturnType<typeof spawnGroup>} */
  let second;
  const envFor = (/** @type {string} */ sessions) => {
    const env = {
      ...process.env,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_SESSIONS_DIR: sessions,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_OPEN_START_WAIT: "0",
    };
    for (const k of ["RISA_MAIN", "RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_SESSION", "RISA_SESSION_NAME"])
      delete env[k];
    return env;
  };
  const risa = (/** @type {string} */ cwd, /** @type {string[]} */ args, /** @type {string} */ sessions) => {
    const r = runGroup(process.execPath, [join(cwd, "loops/commands/cli.ts"), ...args], {
      cwd,
      encoding: "utf8",
      env: envFor(sessions),
      limit: 60,
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const record = (/** @type {string} */ repo, /** @type {string} */ name, /** @type {object} */ rec) => {
    mkdirSync(join(repo, ".loops/.sessions"), { recursive: true });
    writeFileSync(join(repo, ".loops/.sessions", `${name}.json`), JSON.stringify(rec));
  };

  beforeAll(() => {
    root = realpathSync(tempDir("sessions-env-"));
    a = join(root, "alpha");
    b = join(root, "bravo");
    makeRepo(b);
    copyBacklog(b, { cli: false });
    // Of A only its config and records are read.
    mkdirSync(a);
    copyFileSync(join(b, "risa.json"), join(a, "risa.json"));
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: a }, { path: b }] }));
    // A fake osascript: no tab opens.
    mkdirSync(join(root, "bin"));
    mkdirSync(join(root, "iTerm.app"));
    writeFileSync(join(root, "bin/osascript"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(root, "bin/osascript"), 0o755);
    second = spawnGroup("sleep", ["300"], { stdio: "ignore" });
    const started = new Date().toISOString();
    record(a, "prd-alphaonly", { pid: live, started });
    record(b, "backlog", { pid: second.pid, started, kind: "backlog" });
    record(b, "prd-bravoonly", { pid: live, started });
  });
  afterAll(() => {
    second?.stopGroup();
    removeTemp(root);
  });

  // A pinned folder stays: commands/here.test.mjs.
  it("risa status in B lists B's sessions only; risa open backlog there finds B's own live", () => {
    const sessions = join(a, ".loops/.sessions");
    const status = risa(b, ["status", "--json"], sessions);
    expect(status.status, status.out).toBe(0);
    expect(
      JSON.parse(status.out)
        .sessions.map((/** @type {any} */ s) => s.name)
        .sort(),
    ).toEqual(["backlog", "prd-bravoonly"]);
    const open = risa(b, ["open", "backlog"], sessions);
    expect(open.out).toContain("backlog is already live");
  });
});
