// `risa tidy` and old releases (RISA-2112): the pure release rule, then tidy-cli.ts
// against a throwaway repo with a temp releases folder, link, machine config and
// watchdog job (a stub lsof and launchctl; no session, stack or GitHub is touched). What keeps a
// release is asked of its collector in this process, on the one fixture, each case putting back what
// it changed; the command itself is run where it removes, and where it must not.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RELEASE_KEEP } from "../build/tidy-facts.ts";
import { tidy } from "../build/tidy.ts";
import { removeRelease } from "./tidy-acts.ts";
import { collectReleases } from "./tidy-sources-machine.ts";
import { processOf } from "../shared/processes.ts";
import { jobLabel, plist } from "../fleet/autostart.ts";
import { COURIER_LABEL, render as courierPlist } from "../fleet/courier-unit.ts";
import { PREVIEW_LABEL, render as previewPlist } from "../fleet/preview-unit.ts";
import { execWord } from "../fleet/unit-words.ts";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { IDLE_LSOF } from "../test-support/idle-lsof.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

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
      lineWith(/^not checked: .*\bbacklog\b/),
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
  /** The release findings as the collector and the rule give them, in this process; EXTRA: over the environment. */
  const judged = (extra = {}) => {
    const releases = collectReleases({ main, env: { ...env, ...extra }, cwds: [], procs: new Map() });
    const { safe, kept } = tidy({ releases });
    const of = (/** @type {{ kind: string, target: string, why: string }[]} */ list) =>
      list.filter((f) => f.kind === "release").map((f) => `${f.target}: ${f.why}`);
    return { unknown: releases?.unknown, safe: of(safe), kept: of(kept).join("\n") };
  };
  const targets = (/** @type {string[]} */ list) => list.map((l) => l.split(":")[0]).sort();
  /** Runs git, throwing on a failure. */
  const gitAt = (/** @type {string[]} */ a) => {
    const r = runGroup("git", a, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed:\n${r.stderr}`);
    return String(r.stdout);
  };
  const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ a) => gitAt(["-C", dir, ...a]);
  const v = (/** @type {number} */ n) => `v0.${n}.0`;
  const there = (/** @type {number} */ n) => existsSync(join(releases, v(n)));

  beforeAll(() => {
    root = realpathSync(tempDir("tidy-releases-"));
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

  afterAll(() => removeTemp(root));

  it("keeps a release any project's job names, a service's too (RISA-5316, RISA-5274)", () => {
    const made = [join(root, "agents", "com.aaa.plist")];
    const job = (/** @type {string} */ dir, /** @type {string} */ label, /** @type {string} */ program) => {
      mkdirSync(join(root, dir), { recursive: true });
      made.push(join(root, dir, `${label}.plist`));
      writeFileSync(join(root, dir, `${label}.plist`), `<array>\n  <string>${program}</string>\n</array>\n`);
    };
    // A job file gone since the listing hides none after it.
    symlinkSync(join(root, "gone.plist"), made[0]);
    job("agents", "com.pond.dispatcher", join(releases, v(1), "bin", "risa"));
    job("services", "com.pond.service-web", join(releases, v(2), "loops", "service-run.sh"));
    const { unknown, safe, kept } = judged();
    for (const f of made) rmSync(f);
    expect([unknown, safe]).toEqual([undefined, []]);
    for (const n of [1, 2]) expect(kept).toMatch(new RegExp(`^v0\\.${n}\\.0: in use: `, "m"));
  });

  it.each([
    ["courier", COURIER_LABEL, courierPlist],
    ["preview server", PREVIEW_LABEL, previewPlist],
  ])("keeps the release the machine's %s runs (RISA-5548, RISA-6280)", (_, label, plistOf) => {
    const unit = { home: root, path: "/usr/bin", release: "0.2.0", tool: join(releases, v(2), "loops") };
    const file = join(root, "agents", `${label}.plist`);
    writeFileSync(file, plistOf("launchd", unit));
    const { unknown, safe } = judged();
    rmSync(file);
    expect([unknown, targets(safe)]).toEqual([undefined, [v(1)]]);
  });

  it("reads a systemd unit's command, its path escaped as systemd wants (RISA-5316)", () => {
    const odd = join(root, "50% $of");
    symlinkSync(releases, odd);
    const units = join(root, "units");
    mkdirSync(units);
    const entry = execWord(join(odd, v(1), "bin", "risa"));
    writeFileSync(join(units, "com.pond.dispatcher.service"), `[Service]\nExecStart=${entry} dispatch\n`);
    const { unknown, safe, kept } = judged({
      RISA_RELEASES_DIR: odd,
      RISA_HOST_AUTOSTART: "systemd",
      RISA_SYSTEMD_USER_DIR: units,
      RISA_SYSTEMCTL: join(root, "bin", "launchctl"),
    });
    expect(unknown).toBeUndefined();
    expect(targets(safe)).not.toContain(v(1));
    expect(kept).toMatch(/^v0\.1\.0: in use: the job /m);
  });

  /** FILE holding TEXT for RUN, then as it was. */
  const swapped = (/** @type {string} */ file, /** @type {string} */ text, /** @type {() => void} */ run) => {
    const was = readFileSync(file, "utf8");
    writeFileSync(file, text);
    try {
      run();
    } finally {
      writeFileSync(file, was);
    }
  };

  // Any one reading that fails leaves what is in use unknown, and then no release is unused (the rule's case above).
  it.each([
    [
      "a project config pinIn can't read",
      /'s pin can't be read/,
      (/** @type {() => void} */ run) => swapped(join(app, "risa.json"), '{ "risaVersion": 5 }', run),
    ],
    [
      "an unreadable watchdog job file",
      /job/,
      (/** @type {() => void} */ run) => {
        const job = join(root, "agents", `${jobLabel()}.plist`);
        const was = readFileSync(job, "utf8");
        rmSync(job);
        mkdirSync(job);
        run();
        rmSync(job, { recursive: true });
        writeFileSync(job, was);
      },
    ],
    [
      "another project's unreadable job file",
      /com\.pond\.dispatcher/,
      (/** @type {() => void} */ run) => {
        const job = join(root, "agents", "com.pond.dispatcher.plist");
        mkdirSync(job);
        run();
        rmSync(job, { recursive: true });
      },
    ],
    [
      "a live session record with no release",
      /backlog/,
      (/** @type {() => void} */ run) => {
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
        run();
        rmSync(join(root, "sessions"), { recursive: true });
      },
    ],
  ])("%s leaves none to remove", (_what, why, during) => {
    expect(targets(judged().safe)).toEqual([v(1), v(2)]);
    /** @type {ReturnType<typeof judged> | undefined} */
    let got;
    during(() => (got = judged()));
    expect(got?.unknown).toMatch(why);
    expect(got?.safe).toEqual([]);
  });

  it("a broken machine config removes nothing", () => {
    swapped(join(root, "machine.json"), "{", () => {
      expect(run(["--yes"])).toMatch(/^ {2}release +15 releases in .*\(not checked: /m);
    });
    for (let n = 1; n <= 14; n++) expect(there(n), v(n)).toBe(true);
  });

  it("lists the unused ones, and --yes removes only them", () => {
    const lists = JSON.parse(String(run(["--json"])));
    const of = (/** @type {"safe" | "kept"} */ list) =>
      lists[list]
        .filter((/** @type {{ kind: string }} */ f) => f.kind === "release")
        .map((/** @type {{ target: string, why: string }} */ f) => `${f.target}: ${f.why}`);
    expect(targets(of("safe"))).toEqual([v(1), v(2)]);
    const kept = of("kept").join("\n");
    expect(kept).toMatch(/^v0\.0\.9: unused, but it has no \.git/m);
    for (const n of [3, 4, 5, 6]) expect(kept).toMatch(new RegExp(`^v0\\.${n}\\.0: in use: `, "m"));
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
});
