// `risa tidy` and old releases (RISA-2112): the pure release rule, then tidy-cli.ts
// against a throwaway repo with a temp releases folder, link, machine config and
// watchdog job (a stub lsof and launchctl; no session, stack or GitHub is touched).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { RELEASE_KEEP } from "../build/tidy-facts.ts";
import { tidy } from "../build/tidy.ts";
import { removeRelease } from "./tidy-acts.ts";
import { processOf } from "../shared/processes.ts";
import { jobLabel, plist } from "../fleet/autostart.ts";
import { COURIER_LABEL, render as courierPlist } from "../fleet/courier-unit.ts";
import { execWord } from "../fleet/unit-words.ts";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { IDLE_LSOF } from "../test-support/idle-lsof.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.ts", import.meta.url).pathname;

describe("the release rule", () => {
  /** @param {string} name @param {object} [extra] */
  const folder = (name, extra = {}) => ({
    name,
    path: `/releases/${name}`,
    worktree: true,
    owner: "/repo",
    clean: true,
    ...extra,
  });
  // The newest 8 by version, not by name: v0.16.0 sorts below v0.3.0 as text.
  const newest = Array.from({ length: RELEASE_KEEP }, (_, i) => folder(`v0.${9 + i}.0`));
  /** @param {object[]} folders @param {object} [rest] */
  const sort = (folders, rest = {}) =>
    tidy({ releases: { dir: "/releases", folders: [...folders, ...newest], keep: [], ...rest } });
  /** @param {ReturnType<typeof tidy>["safe"]} list */
  const names = (list) => list.filter((f) => f.kind === "release").map((f) => f.target);

  it("keeps a release for each keep reason, and lists one outside them all as safe", () => {
    for (const why of [
      "the risa link /home/x/.local/bin/risa runs it",
      "/work/app pins it",
      "/work/app/.loops/lane pins it",
      "the watchdog job runs it",
      "the live session backlog started from it",
      "pid 42 works in it",
      "pid 43 runs it",
    ]) {
      const r = sort([folder("v0.2.0"), folder("v0.3.0")], { keep: [{ name: "v0.2.0", why }] });
      expect(names(r.safe), why).toEqual(["v0.3.0"]);
      expect(r.kept.find((f) => f.target === "v0.2.0")?.why, why).toContain(why);
    }
  });

  it("never lists the newest 8, and orders them by version", () => {
    const r = sort([folder("v0.2.0"), folder("v0.3.0")]);
    expect(names(r.safe).sort()).toEqual(["v0.2.0", "v0.3.0"]);
    expect(names(r.kept)).toEqual([]);
  });

  it("keeps every release while the keep set is unknown", () => {
    const r = sort([folder("v0.2.0")], { unknown: "the live session backlog records no release" });
    expect(names(r.safe)).toEqual([]);
    expect(r.kept.filter((f) => f.kind === "release").map((f) => f.why)).toEqual([
      "not checked: the live session backlog records no release",
    ]);
  });

  it("keeps a dirty release and one whose status can't be read", () => {
    const r = sort([
      folder("v0.2.0", { clean: false, unclean: "it has uncommitted changes" }),
      folder("v0.3.0", { clean: false, unclean: "its git status can't be read" }),
    ]);
    expect(names(r.safe)).toEqual([]);
    expect(names(r.kept).sort()).toEqual(["v0.2.0", "v0.3.0"]);
  });

  it("never lists a folder named otherwise", () => {
    const r = sort([folder("v0.2.0-rc.1"), folder("notes"), folder("v0.2")]);
    expect([...names(r.safe), ...names(r.kept)]).toEqual([]);
  });

  it("removes a worktree in its owning clone, and deletes a clone's folder", () => {
    const r = sort([folder("v0.2.0"), folder("v0.3.0", { worktree: false, owner: undefined })]);
    const wt = r.safe.find((f) => f.target === "v0.2.0");
    const clone = r.safe.find((f) => f.target === "v0.3.0");
    expect(wt).toMatchObject({ target: "v0.2.0", path: "/releases/v0.2.0", owner: "/repo" });
    expect(clone).toMatchObject({ target: "v0.3.0", how: "delete the folder" });
    expect(clone?.owner).toBeUndefined();
  });
});

describe("removeRelease", () => {
  /** @type {string} */ let root;
  beforeEach(() => {
    root = realpathSync(testTempDir("tidy-release-rm-"));
  });

  it("counts a folder gone before the action, or by a racing removal, as done", () => {
    expect(removeRelease({ path: join(root, "v0.1.0"), owner: root }, { git: () => true })).toBe("gone");
    expect(removeRelease({ path: join(root, "v0.1.1") })).toBe("gone");
    const raced = join(root, "v0.2.0");
    mkdirSync(raced);
    // Another project's tidy removes it first; this one's git then fails.
    const racing = (/** @type {string} */ _cwd, /** @type {string[]} */ args) => {
      if (args[1] === "remove") rmSync(raced, { recursive: true, force: true });
      return false;
    };
    expect(removeRelease({ path: raced, owner: root }, { git: racing })).toBe("gone");
    const stuck = join(root, "v0.3.0");
    mkdirSync(stuck);
    expect(removeRelease({ path: stuck, owner: root }, { git: () => false })).toBe("failed");
  });
});

describe("tidy-cli.ts and old releases", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let app;
  /** @type {string} */ let releases;
  /** @type {Record<string, string | undefined>} */ let env;

  const run = (/** @type {string[]} */ args, extra = {}) => {
    const r = runGroup(process.execPath, [CLI, ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
    if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  /** @param {"safe" | "kept"} list */
  const listed = (list) => {
    const lists = JSON.parse(String(run(["--json"])));
    return lists[list]
      .filter((/** @type {{ kind: string }} */ f) => f.kind === "release")
      .map((/** @type {{ target: string, why: string }} */ f) => `${f.target}: ${f.why}`);
  };
  /** Runs git, throwing on a failure. */
  const gitAt = (/** @type {string[]} */ a) => {
    const r = runGroup("git", a, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed:\n${r.stderr}`);
    return String(r.stdout);
  };
  const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ a) => gitAt(["-C", dir, ...a]);
  const v = (/** @type {number} */ n) => `v0.${n}.0`;
  const there = (/** @type {number} */ n) => existsSync(join(releases, v(n)));

  beforeEach(() => {
    root = realpathSync(testTempDir("tidy-releases-"));
    main = join(root, "repo");
    app = join(root, "app");
    releases = join(root, "releases");
    const bin = join(root, "bin");
    const agents = join(root, "agents");
    for (const d of [main, app, releases, bin, agents, join(root, "link")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(bin, "lsof"), IDLE_LSOF);
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(bin, "launchctl"), "#!/bin/sh\nexit 1\n");
    for (const f of ["lsof", "osascript", "launchctl"]) chmodSync(join(bin, f), 0o755);
    for (const d of [main, app]) {
      gitAt(["init", "-q", "-b", "dev", d]);
      for (const [k, val] of [
        ["user.email", "test@example.com"],
        ["user.name", "Test"],
        ["commit.gpgsign", "false"],
      ])
        gitIn(d, ["config", k, val]);
    }
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_MAIN: main,
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_ASK_NOTIFY: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_TMP_ROOT: join(root, "tmp"),
      RISA_RELEASES_DIR: releases,
      RISA_BIN_LINK: join(root, "link", "risa"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: agents,
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: join(bin, "launchctl"),
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
    // The tool's repo: its releases are its worktrees (risa ship) or clones (risa install).
    env.RISA_CONFIG = stubHookConfig(main);
    fixtureTierData(main);
    mkdirSync(join(main, "bin"));
    writeFileSync(join(main, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    gitIn(main, ["add", "."]);
    gitIn(main, ["commit", "-q", "-m", "chore: init"]);
    // A newer release's own config, with a key this one doesn't know and a pin pinIn
    // refuses: the releases' worktrees are skipped, so it never makes the keep set unknown.
    gitIn(main, ["checkout", "-q", "-b", "newer"]);
    writeFileSync(join(main, "risa.json"), '{ "futureKey": true, "risaVersion": "next" }\n');
    gitIn(main, ["commit", "-q", "-am", "feat: newer"]);
    gitIn(main, ["checkout", "-q", "dev"]);
    for (let n = 1; n <= 14; n++)
      if (n !== 2)
        gitIn(main, ["worktree", "add", "-q", "--detach", join(releases, v(n)), n === 14 ? "newer" : "dev"]);
    gitIn(main, ["branch", "-q", "-D", "newer"]);
    gitAt(["clone", "-q", main, join(releases, v(2))]);
    // Never touched: named otherwise; and one a crashed removal left without its .git.
    for (const d of ["notes", "v0.1", "v0.0.9"]) mkdirSync(join(releases, d));
    writeFileSync(join(releases, "v0.0.9", "left.txt"), "x\n");

    // v0.3.0 linked, v0.4.0 the app's pin, v0.5.0 its lane's older one, v0.6.0 the watchdog's.
    symlinkSync(join(releases, v(3), "bin", "risa"), env.RISA_BIN_LINK ?? "");
    writeFileSync(join(app, "risa.json"), '{ "risaVersion": "0.5.0" }\n');
    gitIn(app, ["add", "."]);
    gitIn(app, ["commit", "-q", "-m", "chore: init"]);
    gitIn(app, ["worktree", "add", "-q", "-b", "lane", join(app, ".loops", "lane")]);
    writeFileSync(join(app, "risa.json"), '{ "risaVersion": "0.4.0" }\n');
    gitIn(app, ["commit", "-q", "-am", "chore: bump the pin"]);
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: app }] }));
    writeFileSync(
      join(agents, `${jobLabel()}.plist`),
      plist({ main, path: "/usr/bin", tool: join(releases, v(6), "loops") }),
    );
  });

  it("lists the unused ones, removes nothing without --yes, and --yes removes only them", () => {
    expect(
      listed("safe")
        .map((l) => l.split(":")[0])
        .sort(),
    ).toEqual([v(1), v(2)]);
    const kept = listed("kept").join("\n");
    expect(kept).toMatch(/^v0\.0\.9: unused, but it has no \.git/m);
    for (const n of [3, 4, 5, 6]) expect(kept).toMatch(new RegExp(`^v0\\.${n}\\.0: in use: `, "m"));
    run([]);
    for (let n = 1; n <= 14; n++) expect(there(n), v(n)).toBe(true);
    const out = run(["--yes"]);
    expect(out).toMatch(/^removed release v0\.1\.0$/m);
    expect(out).toMatch(/^removed release v0\.2\.0$/m);
    expect([there(1), there(2)]).toEqual([false, false]);
    for (let n = 3; n <= 14; n++) expect(there(n), v(n)).toBe(true);
    for (const d of ["notes", "v0.1", "v0.0.9"]) expect(existsSync(join(releases, d)), d).toBe(true);
    const worktrees = gitIn(main, ["worktree", "list", "--porcelain"]);
    expect(worktrees).not.toContain(join(releases, v(1)));
    expect(worktrees).toContain(join(releases, v(3)));
  });

  it("keeps a release any project's job names, a service's too (RISA-5316, RISA-5274)", () => {
    const job = (/** @type {string} */ dir, /** @type {string} */ label, /** @type {string} */ program) => {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, `${label}.plist`), `<array>\n  <string>${program}</string>\n</array>\n`);
    };
    // A job file gone since the listing hides none after it.
    symlinkSync(join(root, "gone.plist"), join(root, "agents", "com.aaa.plist"));
    job("agents", "com.pond.dispatcher", join(releases, v(1), "bin", "risa"));
    job("services", "com.pond.service-web", join(releases, v(2), "loops", "service-run.sh"));
    const out = run(["--yes"]);
    expect(out).not.toMatch(/^removed release/m);
    expect([there(1), there(2)]).toEqual([true, true]);
  });

  it("keeps the release the machine's courier runs (RISA-5548)", () => {
    const unit = { home: root, path: "/usr/bin", release: "0.2.0", tool: join(releases, v(2), "loops") };
    writeFileSync(join(root, "agents", `${COURIER_LABEL}.plist`), courierPlist("launchd", unit));
    run(["--yes"]);
    expect([there(1), there(2)]).toEqual([false, true]);
  });

  it("reads a systemd unit's command, its path escaped as systemd wants (RISA-5316)", () => {
    const odd = join(root, "50% $of");
    mkdirSync(odd);
    renameSync(releases, join(odd, "releases"));
    gitIn(main, ["worktree", "repair", ...[1, 3].map((n) => join(odd, "releases", v(n)))]);
    const units = join(root, "units");
    mkdirSync(units);
    const entry = execWord(join(odd, "releases", v(1), "bin", "risa"));
    writeFileSync(join(units, "com.pond.dispatcher.service"), `[Service]\nExecStart=${entry} dispatch\n`);
    Object.assign(env, {
      RISA_RELEASES_DIR: join(odd, "releases"),
      RISA_HOST_AUTOSTART: "systemd",
      RISA_SYSTEMD_USER_DIR: units,
      RISA_SYSTEMCTL: join(root, "bin", "launchctl"),
    });
    expect(listed("kept").join("\n")).toMatch(/^v0\.1\.0: in use: the job /m);
  });

  it.each([
    ["a broken machine config", () => writeFileSync(join(root, "machine.json"), "{")],
    [
      "a project config pinIn can't read",
      () => writeFileSync(join(app, "risa.json"), '{ "risaVersion": 5 }'),
    ],
    [
      "an unreadable watchdog job file",
      () => {
        const job = join(root, "agents", `${jobLabel()}.plist`);
        rmSync(job);
        mkdirSync(job);
      },
    ],
    [
      "another project's unreadable job file",
      () => mkdirSync(join(root, "agents", "com.pond.dispatcher.plist")),
    ],
    [
      "a live session record with no release",
      () => {
        const self = processOf(process.pid);
        mkdirSync(join(root, "sessions"), { recursive: true });
        writeFileSync(
          join(root, "sessions", "backlog.json"),
          JSON.stringify({
            name: "backlog",
            kind: "backlog",
            pid: process.pid,
            started: new Date(self?.startedMs ?? 0).toISOString(),
          }),
        );
      },
    ],
  ])("%s removes nothing", (_what, make) => {
    make();
    const out = run(["--yes"]);
    expect(out).toMatch(/^ {2}release +15 releases in .*\(not checked: /m);
    for (let n = 1; n <= 14; n++) expect(there(n), v(n)).toBe(true);
  });
});
