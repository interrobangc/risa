// The machine config (machine.ts): its loader, the work switch, and the bash
// side (lib.sh's find_repo and work_switch, the front door's refusals). Every machine
// config here is a temp file named by RISA_MACHINE_CONFIG; none is the machine's own.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, spawnGroup, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import {
  phoneOf,
  GIT_FLOOR,
  MachineConfigError,
  USAGE_LINES,
  accountModeOf,
  accountsOf,
  claudeConfigDirOf,
  configFor,
  gitTooOld,
  headlessKinds,
  installStepsOf,
  loadMachineConfig,
  machineConfigPath,
  machineProblems,
  permissionModeOf,
  repoEntry,
  usageLinesOf,
  workOffLine,
  workSwitch,
} from "./machine.ts";
import { installSteps } from "../fleet/install-hooks.ts";
import { checkGit } from "../test-support/test-global-setup.mjs";
import { lineWith } from "../test-support/line-with.ts";

const HERE = new URL("..", import.meta.url).pathname;
/** This repo's main checkout, as lib.sh finds it. */
const MAIN = execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
  .split("\n")[0]
  .replace(/^worktree /, "");

let tmp = "";
let n = 0;
beforeAll(() => {
  tmp = realpathSync(tempDir("machine-"));
});
afterAll(() => removeTemp(tmp));

/** A machine config file holding RAW (an object is written as JSON); its path. */
const machineFile = (/** @type {unknown} */ raw) => {
  const f = join(tmp, `machine-${n++}.json`);
  writeFileSync(f, typeof raw === "string" ? raw : JSON.stringify(raw));
  return f;
};

const SELF = { tool: { self: true } };

describe("configFor", () => {
  const has = (/** @type {string[]} */ files) => (/** @type {string} */ p) => files.includes(p);

  it("gives the checkout's own risa.json when it has one, else the main checkout's", () => {
    expect(
      configFor({ top: "/r/.loops/x", main: "/r", exists: has(["/r/.loops/x/risa.json", "/r/risa.json"]) }),
    ).toBe("/r/.loops/x/risa.json");
    expect(configFor({ top: "/r/.loops/x", main: "/r", exists: has(["/r/risa.json"]) })).toBe("/r/risa.json");
    expect(configFor({ top: "/r", main: "/r", exists: has(["/r/risa.json"]) })).toBe("/r/risa.json");
  });
});
const OTHER = { tool: {} };

describe("the loader", () => {
  it("lives in ~/.risa, or where RISA_MACHINE_CONFIG says; empty means none", () => {
    expect(machineConfigPath({ HOME: "/h" })).toBe("/h/.risa/machine.json");
    expect(machineConfigPath({ HOME: "/h", RISA_MACHINE_CONFIG: "/x/m.json" })).toBe("/x/m.json");
    expect(machineConfigPath({ HOME: "/h", RISA_MACHINE_CONFIG: "" })).toBeNull();
    expect(loadMachineConfig({ env: { RISA_MACHINE_CONFIG: "" } })).toBeNull();
    expect(loadMachineConfig({ path: join(tmp, "none.json") })).toBeNull();
  });

  it("takes a list of repos with a work switch and a Claude config folder", () => {
    const f = machineFile({
      repos: [
        { path: "/a", work: true },
        { path: "/b", work: false, claudeConfigDir: "/c" },
        { path: "/d", claudeConfigDir: { orchestrator: "/o", default: "/x" } },
      ],
    });
    const m = loadMachineConfig({ path: f });
    expect(m?.repos).toHaveLength(3);
    expect(repoEntry(m, "/b")?.work).toBe(false);
    expect(repoEntry(m, "/nowhere")).toBeNull();
    expect(claudeConfigDirOf(repoEntry(m, "/b"), "loop")).toBe("/c");
    expect(claudeConfigDirOf(repoEntry(m, "/d"), "orchestrator")).toBe("/o");
    expect(claudeConfigDirOf(repoEntry(m, "/d"), "loop")).toBe("/x");
    expect(claudeConfigDirOf(repoEntry(m, "/a"), "loop")).toBeNull();
  });

  it("keeps a headless list, and headlessKinds answers every kind whatever it lists, or with no config", () => {
    const m = loadMachineConfig({ path: machineFile({ repos: [], headless: ["plan"] }) });
    expect(m?.headless).toEqual(["plan"]);
    expect(headlessKinds(m)).toEqual(expect.arrayContaining(["prd", "backlog"]));
    expect(headlessKinds(null)).toEqual(headlessKinds(m));
  });

  it("names every problem, one line per field, with the file", () => {
    expect(machineProblems([])).toEqual([lineWith("JSON object")]);
    expect(machineProblems({ repo: [] })).toEqual([lineWith("repo: ", "unknown"), lineWith("repos: ")]);
    expect(
      machineProblems({
        repos: [
          { path: "rel", work: "yes", extra: 1 },
          { path: "/a", claudeConfigDir: "c" },
          { path: "/a", claudeConfigDir: { Bad: "/x", loop: "y" } },
          "x",
        ],
      }),
    ).toEqual([
      lineWith("repos.0.extra: ", "unknown"),
      lineWith("repos.0.path: "),
      lineWith("repos.0.work: "),
      lineWith("repos.1.claudeConfigDir: "),
      "repos.2.path: lists /a twice",
      lineWith("repos.2.claudeConfigDir.Bad: "),
      lineWith("repos.2.claudeConfigDir.loop: "),
      lineWith("repos.3: "),
    ]);
    const bad = machineFile({ repos: [{ path: "rel" }] });
    expect(() => loadMachineConfig({ path: bad })).toThrow(MachineConfigError);
    expect(() => loadMachineConfig({ path: bad })).toThrow(`${bad}: repos.0.path: `);
    expect(() => loadMachineConfig({ path: machineFile("{") })).toThrow(/: not JSON/);
  });
});

describe("the tags (RISA-6299)", () => {
  const repos = [{ path: "/Users/me/git/app" }];
  it("takes a tag off with a -, and refuses one named both with and without it", () => {
    expect(machineProblems({ repos, tags: ["iphone", "-ios-build"] })).toEqual([]);
    expect(machineProblems({ repos, tags: ["iphone", "-iphone"] })).toEqual([lineWith("tags.1: ", "iphone")]);
    expect(machineProblems({ repos, tags: ["-iphone", "iphone"] })).toEqual([lineWith("tags.1: ", "iphone")]);
  });
});

describe("the usage lines (RISA-1402)", () => {
  const repos = [{ path: "/a" }];

  it("absent is fine, and gives the defaults: drain 98% of the 5-hour window, 99% of the weekly, stop 99.5%", () => {
    expect(machineProblems({ repos })).toEqual([]);
    expect(usageLinesOf(null)).toEqual({
      drain: { fiveHour: 98, weekly: 99 },
      stop: { fiveHour: 99.5, weekly: 99.5 },
    });
    expect(usageLinesOf({ usage: {} })).toEqual(usageLinesOf(null));
    expect(USAGE_LINES.drain.fiveHour).toBe(98);
  });

  it("takes any part set, the rest the defaults, and the loader keeps it", () => {
    const usage = { drain: { weekly: 97 }, stop: { fiveHour: 99 } };
    expect(machineProblems({ repos, usage })).toEqual([]);
    expect(usageLinesOf({ usage })).toEqual({
      drain: { fiveHour: 98, weekly: 97 },
      stop: { fiveHour: 99, weekly: 99.5 },
    });
    expect(loadMachineConfig({ path: machineFile({ repos, usage }) })?.usage).toEqual(usage);
    expect(
      machineProblems({
        repos,
        usage: { drain: { fiveHour: 100, weekly: 100 }, stop: { fiveHour: 100, weekly: 100 } },
      }),
    ).toEqual([]);
  });

  it("an out-of-range line, a wrong shape and a drain line above its stop line are problems", () => {
    expect(machineProblems({ repos, usage: 98 })).toEqual([lineWith(/^usage: /)]);
    expect(
      machineProblems({
        repos,
        usage: { hold: {}, drain: { fiveHour: 0, weekly: 100.5, daily: 90 }, stop: { fiveHour: "99" } },
      }),
    ).toEqual([
      lineWith("usage.hold: ", "unknown"),
      lineWith("usage.drain.fiveHour: ", "100"),
      lineWith("usage.drain.weekly: ", "100"),
      lineWith("usage.drain.daily: ", "unknown"),
      lineWith("usage.stop.fiveHour: ", "100"),
    ]);
    expect(machineProblems({ repos, usage: { stop: [] } })).toEqual([lineWith("usage.stop: ")]);
    // Above its own stop line, or above the default one when the stop isn't set.
    expect(machineProblems({ repos, usage: { drain: { fiveHour: 99 }, stop: { fiveHour: 98.5 } } })).toEqual([
      lineWith("usage.drain.fiveHour: ", "99 ", "98.5"),
    ]);
    expect(machineProblems({ repos, usage: { drain: { weekly: 99.8 } } })).toEqual([
      lineWith("usage.drain.weekly: ", "99.8", "99.5"),
    ]);
    expect(() => loadMachineConfig({ path: machineFile({ repos, usage: { stop: { weekly: 0 } } }) })).toThrow(
      MachineConfigError,
    );
  });
});

describe("the sessions' permission mode (RISA-1391)", () => {
  it("is auto without sessions.permissionMode, else the one it names; anything else is refused", () => {
    expect(permissionModeOf(null)).toBe("auto");
    expect(permissionModeOf(loadMachineConfig({ path: machineFile({ repos: [] }) }))).toBe("auto");
    const m = loadMachineConfig({
      path: machineFile({ repos: [], sessions: { permissionMode: "acceptEdits" } }),
    });
    expect(permissionModeOf(m)).toBe("acceptEdits");
    expect(machineProblems({ repos: [], sessions: { permissionMode: "yolo" } })).toEqual([
      lineWith(/^sessions\.permissionMode: /, "auto"),
    ]);
    expect(machineProblems({ repos: [], sessions: { mode: "auto" } })).toEqual([
      lineWith("sessions.mode: ", "unknown"),
    ]);
    expect(machineProblems({ repos: [], sessions: "auto" })).toEqual([lineWith(/^sessions: /)]);
  });
});

describe("followReleases", () => {
  it("false is fine; a non-boolean is one problem", () => {
    expect(machineProblems({ repos: [], followReleases: false })).toEqual([]);
    expect(machineProblems({ repos: [], followReleases: "no" })).toEqual([lineWith("followReleases: ")]);
  });
});

describe("builder.default (RISA-4691)", () => {
  it("is true or false, as is `sandbox` beside it, and the loader keeps it", () => {
    const file = join(tempDir("machine-builder-"), "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], builder: { default: false } }));
    expect(loadMachineConfig({ path: file })?.builder).toEqual({ default: false });
    expect(machineProblems({ repos: [], builder: { default: "no" } })).toHaveLength(1);
    expect(machineProblems({ repos: [], builder: { default: true, fixes: true } })).toHaveLength(1);
    expect(machineProblems({ repos: [], builder: { sandbox: true } })).toEqual([]);
    expect(machineProblems({ repos: [], builder: { sandbox: "on" } })).toHaveLength(1);
    expect(machineProblems({ repos: [], builder: false })).toHaveLength(1);
  });
});

describe("the usage notice's lines (RISA-6314)", () => {
  it("are one percent or a list of them; a drain or stop line is one", () => {
    const problems = (/** @type {unknown} */ usage) =>
      machineProblems({ repos: [], usage }).map((p) => p.split(":")[0]);
    expect(problems({ notice: { fiveHour: 90, weekly: [90, 97] } })).toEqual([]);
    for (const weekly of [[], [90, 101], [0], ["90"], [[90]]])
      expect(problems({ notice: { weekly } })).toEqual(["usage.notice.weekly"]);
    expect(problems({ drain: { weekly: [90, 97] } })).toEqual(["usage.drain.weekly"]);
  });
});

describe("phone (RISA-6312)", () => {
  it("names the sender's command line and, if it is kept here, the devices' file", () => {
    const file = join(tempDir("machine-phone-"), "machine.json");
    const phone = {
      sender: ["node", "/apps/console/cli.js", "push-notice"],
      devices: "/apps/phone/devices.json",
    };
    writeFileSync(file, JSON.stringify({ repos: [], phone }));
    expect(phoneOf(loadMachineConfig({ path: file }))).toEqual(phone);
    expect(phoneOf(null)).toBeNull();
    const fields = (/** @type {unknown} */ value) =>
      machineProblems({ repos: [], phone: value }).map((p) => p.split(":")[0]);
    expect(fields({ sender: ["ring"] })).toEqual([]);
    expect(fields("ring")).toEqual(["phone"]);
    for (const sender of [undefined, "ring", [], ["ring", ""], [7]])
      expect(fields({ sender })).toEqual(["phone.sender"]);
    expect(fields({ sender: ["ring"], devices: "devices.json" })).toEqual(["phone.devices"]);
    expect(fields({ sender: ["ring"], key: "x" })).toEqual(["phone.key"]);
  });
});

describe("accountMode", () => {
  it("a machine's three values are fine; another is a problem naming the key", () => {
    for (const accountMode of ["machine-locked", "balanced", "round-robin"])
      expect(machineProblems({ repos: [], accountMode })).toEqual([]);
    expect(machineProblems({ repos: [], accountMode: "locked" })).toEqual([
      lineWith("accountMode: ", "balanced", "round-robin", "machine-locked"),
    ]);
  });
  it("fleet-locked is refused, naming the command that sets it for the fleet (RISA-2660)", () => {
    const problems = machineProblems({ repos: [], accountMode: "fleet-locked" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("risa fleet account-mode");
  });
  it("accountModeOf is the machine's own setting, null when unset or with no config", () => {
    expect(accountModeOf(null)).toBeNull();
    expect(accountModeOf({ repos: [], path: "x" })).toBeNull();
    expect(accountModeOf({ repos: [], path: "x", accountMode: "machine-locked" })).toBe("machine-locked");
    expect(accountModeOf({ repos: [], path: "x", accountMode: "round-robin" })).toBe("round-robin");
  });
});

describe("the inbox session's model (RISA-1823)", () => {
  it("is sessions.inboxModel, a model name", () => {
    const opus = { repos: [], sessions: { inboxModel: "opus" } };
    expect(machineProblems(opus)).toEqual([]);
    expect(
      machineProblems({ repos: [], sessions: { permissionMode: "auto", inboxModel: "claude-sonnet-5-5" } }),
    ).toEqual([]);
    for (const inboxModel of ["", 5, "claude sonnet"])
      expect(machineProblems({ repos: [], sessions: { inboxModel } })).toEqual([
        lineWith("sessions.inboxModel: "),
      ]);
    expect(loadMachineConfig({ path: machineFile(opus) })?.sessions?.inboxModel).toBe("opus");
  });
});

describe("accounts", () => {
  const repos = [{ path: "/a" }];
  const two = [
    { name: "main", dir: "~/.claude" },
    { name: "work", dir: "/acct/work" },
  ];

  it("takes at least two { name, dir }, named once each, absolute or ~/ folders", () => {
    expect(machineProblems({ repos, accounts: two })).toEqual([]);
    const m = loadMachineConfig({ path: machineFile({ repos, accounts: two }) });
    expect(accountsOf(m)).toEqual(two);
    expect(accountsOf(loadMachineConfig({ path: machineFile({ repos }) }))).toEqual([]);
    expect(accountsOf(null)).toEqual([]);
  });

  it("names one entry, a duplicate name, a relative folder and an unknown key", () => {
    const list = lineWith(/^accounts: /, "two");
    expect(machineProblems({ repos, accounts: [two[0]] })).toEqual([list]);
    expect(machineProblems({ repos, accounts: {} })).toEqual([list]);
    expect(
      machineProblems({
        repos,
        accounts: [
          { name: "main", dir: "/a" },
          { name: "main", dir: "/b" },
          { name: "rel", dir: ".claude-x" },
          { name: "x", dir: "/c", plan: "max" },
          { name: "bad name", dir: "/d" },
          "y",
        ],
      }),
    ).toEqual([
      lineWith("accounts.1.name: ", "main"),
      lineWith("accounts.2.dir: "),
      lineWith("accounts.3.plan: ", "unknown"),
      lineWith("accounts.4.name: "),
      lineWith("accounts.5: "),
    ]);
  });
});

describe("the work switch", () => {
  const machine = (/** @type {object[]} */ repos) => ({ repos: /** @type {any} */ (repos), path: "/m.json" });

  it("no machine config: on, as today, even in the tool's own repo", () => {
    expect(workSwitch({ main: "/r", config: SELF, machine: null, env: {} }).on).toBe(true);
  });

  it("the tool's own repo defaults off, every other on", () => {
    const m = machine([{ path: "/r" }]);
    const self = workSwitch({ main: "/r", config: SELF, machine: m, env: {} });
    expect(self).toEqual({
      on: false,
      why: lineWith('"work": true', "/r", "/m.json"),
    });
    expect(workSwitch({ main: "/r", config: OTHER, machine: m, env: {} }).on).toBe(true);
    // A repo the file doesn't list follows the same defaults.
    expect(workSwitch({ main: "/s", config: SELF, machine: m, env: {} }).on).toBe(false);
    expect(workSwitch({ main: "/s", config: OTHER, machine: m, env: {} }).on).toBe(true);
  });

  it("the repo's own `work` wins over the default", () => {
    const m = machine([
      { path: "/r", work: true },
      { path: "/s", work: false },
    ]);
    expect(workSwitch({ main: "/r", config: SELF, machine: m, env: {} }).on).toBe(true);
    expect(workSwitch({ main: "/s", config: OTHER, machine: m, env: {} })).toEqual({
      on: false,
      why: lineWith('"work": false', "/s", "/m.json"),
    });
  });

  it("RISA_WORK_SELF=1 turns it on for the process that has it", () => {
    const m = machine([{ path: "/r", work: false }]);
    expect(workSwitch({ main: "/r", config: SELF, machine: m, env: { RISA_WORK_SELF: "1" } }).on).toBe(true);
    expect(workSwitch({ main: "/r", config: SELF, machine: m, env: { RISA_WORK_SELF: "0" } }).on).toBe(false);
  });

  it("the refusal is one line naming the switch and the variable", () => {
    const line = workOffLine("start", { why: '"work": false for /r in /m.json' });
    expect(line).toMatch(/^start: .*"work": false for \/r in \/m\.json.*RISA_WORK_SELF=1[^\n]*$/);
  });
});

describe("the bash side", () => {
  /** Runs SCRIPT in bash with lib.sh sourced, from CWD, with EXTRA in the environment. */
  const lib = (/** @type {string} */ script, /** @type {Record<string, string>} */ extra, cwd = HERE) =>
    spawnSync("bash", ["-c", `source ${join(HERE, "shared/lib.sh")}\n${script}`], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, RISA_WORK_SELF: "", ...extra },
    });

  it("no machine config: find_repo gives this repo and work_switch lets everything through", () => {
    const r = lib('echo "$main"; work_switch start; echo reached', { RISA_MACHINE_CONFIG: "" });
    expect(r.stdout).toBe(`${MAIN}\nreached\n`);
    const gone = lib('echo "$main"; work_switch start; echo reached', {
      RISA_MACHINE_CONFIG: join(tmp, "none.json"),
    });
    expect(gone.stdout).toBe(`${MAIN}\nreached\n`);
  });

  it("work: false stops start (exit 3, one line), and RISA_WORK_SELF=1 lifts it for that process only", () => {
    const f = machineFile({ repos: [{ path: MAIN, work: false }] });
    const r = lib("work_switch start; echo reached", { RISA_MACHINE_CONFIG: f });
    expect(r.status).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^start: [^\n]*RISA_WORK_SELF=1[^\n]*\n$/);
    expect(r.stderr).toEqual(lineWith('"work": false', MAIN, f));
    const lifted = lib(
      "work_switch start; echo reached; (unset RISA_WORK_SELF; work_switch start; echo again)",
      {
        RISA_MACHINE_CONFIG: f,
        RISA_WORK_SELF: "1",
      },
    );
    expect(lifted.stdout).toBe("reached\n");
    expect(lifted.status).toBe(3);
  });

  // The five front-door runs start together in one beforeAll (RISA-4423): one after
  // another inside one case, five node starts of about a second each passed 20 s at a
  // load of 13. Each command's case then reads its own run.
  describe("pnpm prd start, queue, plan and slice refuse; status-like reads don't ask", () => {
    /** @type {Map<string, Promise<{ status: number | null, stderr: string }>>} */
    const runs = new Map();
    const cli = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ env) =>
      new Promise((resolve, reject) => {
        const child = spawnGroup(process.execPath, [join(HERE, "commands/cli.ts"), ...args], {
          cwd: HERE,
          env,
          stdio: ["ignore", "ignore", "pipe"],
          onFinished: () => {},
        });
        let stderr = "";
        child.stderr?.setEncoding("utf8").on("data", (d) => (stderr += d));
        child.on("error", reject);
        child.on("close", (status) => {
          child.stopGroup();
          resolve({ status, stderr });
        });
      });
    const REFUSED = [
      ["start", "nope"],
      ["queue", "nope"],
      ["plan", "nope"],
      ["slice", "nope", "1"],
    ];
    /** Where a command that reads the project's store would make its clone. */
    const clones = () => join(tmp, "refused-clones");
    beforeAll(() => {
      const f = machineFile({ repos: [{ path: MAIN, work: false }] });
      const env = {
        ...process.env,
        RISA_MACHINE_CONFIG: f,
        RISA_WORK_SELF: "",
        RISA_INBOX_STORE: clones(),
      };
      for (const args of [...REFUSED, ["doc", "--help"]]) runs.set(args[0], cli(args, env));
    });

    it.each(REFUSED.map(([cmd]) => cmd))("%s exits 3 with the work switch's line", async (cmd) => {
      const r = await runs.get(cmd);
      expect(r?.status, cmd).toBe(3);
      expect(r?.stderr, cmd).toEqual(lineWith(`${cmd}: `, "RISA_WORK_SELF=1"));
    });

    it("a refusal reads nothing of the project's store, which may be a long fetch away (RISA-6076)", async () => {
      await Promise.all(runs.values());
      expect(existsSync(clones())).toBe(false);
    });

    it("doc --help doesn't ask", async () => {
      expect((await runs.get("doc"))?.stderr).not.toContain("work switch");
    });
  });

  it("a bad machine config stops the command with the loader's line", () => {
    const f = machineFile({ repos: [{ path: "rel" }] });
    const r = lib("echo reached", { RISA_MACHINE_CONFIG: f });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toEqual(lineWith(f, "repos.0.path: "));
  });

  it("find_repo takes the current directory's repo when the machine config lists it, with its risa.json", () => {
    const other = join(tmp, "other");
    mkdirSync(other, { recursive: true });
    execFileSync("git", ["init", "-q", other]);
    writeFileSync(join(other, "x"), "");
    const f = machineFile({ repos: [{ path: MAIN }, { path: other }] });
    const listed = spawnSync("node", [join(HERE, "config/machine.ts"), "repo", "--cwd", other], {
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: f },
    });
    expect(listed.stdout).toBe(`${other}\n${join(other, "risa.json")}\n`);
    const unlisted = spawnSync("node", [join(HERE, "config/machine.ts"), "repo", "--cwd", tmp], {
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: f },
    });
    expect(unlisted.status).toBe(1);
    // From this repo's directory, this repo (listed or not), and the fixture's config stays.
    const here = lib('echo "$main"', { RISA_MACHINE_CONFIG: f });
    expect(here.stdout).toBe(`${MAIN}\n`);
  });

  it("find_repo from a release takes an unlisted project's checkout when it has a config, else the release's", () => {
    // A fake HOME whose release folder is a git checkout of its own (as a tag's
    // clone is), and a project with the fixture's risa.json and a worktree.
    const home = join(tmp, "rel-home");
    const release = join(home, ".risa/releases/v9.9.9");
    mkdirSync(join(release, "loops"), { recursive: true });
    copyLoops(release, { roots: ["loops/config/machine.ts"], extra: ["shared/lib.sh"] });
    cpSync(join(HERE, "fixture-project/risa.json"), join(release, "risa.json"));
    const project = join(tmp, "rel-project");
    cpSync(join(HERE, "fixture-project"), project, { recursive: true });
    for (const dir of [release, project]) {
      execFileSync("git", ["init", "-q", "-b", "dev", dir]);
      execFileSync("git", [
        ..."-c user.email=t@example.com -c user.name=T -c commit.gpgsign=false".split(" "),
        ...["-C", dir, "commit", "-q", "--allow-empty", "-m", "init"],
      ]);
    }
    const wt = join(project, ".loops/x");
    execFileSync("git", ["-C", project, "add", "."]);
    execFileSync("git", [
      ..."-c user.email=t@example.com -c user.name=T -c commit.gpgsign=false".split(" "),
      "-C",
      project,
      "commit",
      "-q",
      "--no-verify",
      "-m",
      "files",
    ]);
    execFileSync("git", ["-C", project, "worktree", "add", "-q", "-b", "prd/x", wt]);
    const run = (/** @type {string} */ cwd, /** @type {Record<string, string>} */ extra = {}) =>
      spawnSync("bash", ["-c", `source ${join(release, "loops/shared/lib.sh")}\necho "$main|$RISA_MAIN"`], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, HOME: home, RISA_CONFIG: "", RISA_MACHINE_CONFIG: "", ...extra },
      });
    expect(run(project).stdout).toBe(`${project}|${project}\n`);
    expect(run(wt).stdout).toBe(`${project}|${project}\n`);
    // Outside any repo: the release folder, as before.
    const outside = join(tmp, "rel-outside");
    mkdirSync(outside, { recursive: true });
    expect(run(outside).stdout).toBe(`${release}|${release}\n`);
    // Unlisted with a machine config, and listed: the project.
    const other = machineFile({ repos: [{ path: MAIN }] });
    expect(run(project, { RISA_MACHINE_CONFIG: other }).stdout).toBe(`${project}|${project}\n`);
    const listed = machineFile({ repos: [{ path: project }] });
    expect(run(wt, { RISA_MACHINE_CONFIG: listed }).stdout).toBe(`${project}|${project}\n`);
    // Still a release under a HOME that isn't the one holding it (a test's own): the project (RISA-5343).
    expect(run(project, { HOME: join(tmp, "nobody") }).stdout).toBe(`${project}|${project}\n`);
  });
});

describe("the bash side, in a worktree", () => {
  // A temp repo with the fixture project's files, listed in a temp machine config,
  // and two worktrees: one with its own risa.json (another backlog file and id
  // prefix, its own planner additions), one with none.
  let main = "",
    own = "",
    bare = "",
    mainCfg = "",
    ownCfg = "",
    f = "";
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const item = (/** @type {string} */ id) =>
    `\n### ${id} · bug · ${id}'s item\n\n- status: inbox\n- prd:\n- owner:\n- commit:\n`;
  beforeAll(() => {
    main = join(tmp, "wt-main");
    own = join(tmp, "wt-own");
    bare = join(tmp, "wt-bare");
    cpSync(dirname(FIXTURE_CONFIG), main, { recursive: true });
    writeFileSync(join(main, "plans/backlog.md"), `# Backlog\n\n## PRDs\n\n## Items\n${item("B-1")}`);
    writeFileSync(join(main, "plans/w-backlog.md"), `# Backlog\n\n## PRDs\n\n## Items\n${item("W-1")}`);
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    git(main, "config", "user.email", "test@example.com");
    git(main, "config", "user.name", "Test");
    git(main, "config", "commit.gpgsign", "false");
    git(main, "add", ".");
    git(main, "commit", "-q", "--no-verify", "-m", "init");
    git(main, "worktree", "add", "-q", "-b", "own", own);
    git(main, "worktree", "add", "-q", "-b", "bare", bare);
    mainCfg = join(main, "risa.json");
    ownCfg = join(own, "risa.json");
    const cfg = JSON.parse(readFileSync(mainCfg, "utf8"));
    cfg.backlog.idPrefix = "W";
    cfg.backlog.zoneOverflowItem = "W-750";
    cfg.paths.backlog = "plans/w-backlog.md";
    writeFileSync(ownCfg, JSON.stringify(cfg, null, 2));
    writeFileSync(join(own, "docs/planner.md"), "# The worktree's planner additions\n\nAsk the worktree.\n");
    rmSync(join(bare, "risa.json"));
    f = machineFile({ repos: [{ path: main }] });
  });

  /** Sources lib.sh from CWD with the config pair given ("" is unset); prints both. */
  const found = (/** @type {string} */ cwd, /** @type {string} */ config, /** @type {string} */ mark) =>
    spawnSync(
      "bash",
      ["-c", `source ${join(HERE, "shared/lib.sh")}\necho "$RISA_CONFIG"; echo "\${RISA_CONFIG_FOUND:-}"`],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          RISA_MACHINE_CONFIG: f,
          RISA_WORK_SELF: "",
          RISA_CONFIG: config,
          RISA_CONFIG_FOUND: mark,
        },
      },
    );
  /** bin/risa from CWD with the config pair given. */
  const risa = (
    /** @type {string} */ cwd,
    /** @type {string} */ config,
    /** @type {string} */ mark,
    ...args
  ) =>
    spawnSync("bash", [join(HERE, "../bin/risa"), ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_MACHINE_CONFIG: f,
        RISA_WORK_SELF: "",
        RISA_CONFIG: config,
        RISA_CONFIG_FOUND: mark,
        BACKLOG_BY: "",
      },
    });

  it("machine.ts repo gives the worktree's own risa.json, else the main checkout's", () => {
    const repo = (/** @type {string} */ cwd) =>
      spawnSync("node", [join(HERE, "config/machine.ts"), "repo", "--cwd", cwd], {
        encoding: "utf8",
        env: { ...process.env, RISA_MACHINE_CONFIG: f },
      }).stdout;
    expect(repo(own)).toBe(`${main}\n${ownCfg}\n`);
    expect(repo(join(own, "docs"))).toBe(`${main}\n${ownCfg}\n`);
    expect(repo(bare)).toBe(`${main}\n${mainCfg}\n`);
    expect(repo(main)).toBe(`${main}\n${mainCfg}\n`);
  });

  it("find_repo takes the worktree's config when none is set or the set one is the found mark; a pin stays", () => {
    expect(found(own, "", "").stdout).toBe(`${ownCfg}\n${ownCfg}\n`);
    // A session's inheritance: the pair the main checkout's shell found.
    expect(found(own, mainCfg, mainCfg).stdout).toBe(`${ownCfg}\n${ownCfg}\n`);
    // No mark: RISA_CONFIG was set by hand, a pin.
    expect(found(own, mainCfg, "").stdout).toBe(`${mainCfg}\n\n`);
    expect(found(own, FIXTURE_CONFIG, mainCfg).stdout).toBe(`${FIXTURE_CONFIG}\n${mainCfg}\n`);
    // A worktree without its own risa.json reads the main checkout's.
    expect(found(bare, "", "").stdout).toBe(`${mainCfg}\n${mainCfg}\n`);
    expect(found(main, "", "").stdout).toBe(`${mainCfg}\n${mainCfg}\n`);
  });

  it("risa backlog from the worktree reads the main checkout's config; a pin wins", () => {
    for (const pair of [mainCfg, ownCfg]) {
      const r = risa(own, pair, pair, "backlog", "list");
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("B-1");
      expect(r.stdout).not.toContain("W-1");
    }
    const pinned = risa(own, ownCfg, "", "backlog", "list");
    expect(pinned.stdout).toContain("W-1");
    expect(pinned.stdout).not.toContain("B-1");
  });

  it("risa doc planner from the worktree prints the worktree's planner additions", () => {
    const r = risa(own, mainCfg, mainCfg, "doc", "planner");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Ask the worktree.");
    expect(r.stdout).not.toContain("The fixture project's planner additions");
  });
});

describe("the git floor", () => {
  /** An environment whose PATH starts at a stub `git` printing VERSION. */
  const stubGit = (/** @type {string} */ version) => {
    const dir = join(tmp, `git-${n++}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "git"), `#!/bin/sh\necho "git version ${version}"\n`);
    chmodSync(join(dir, "git"), 0o755);
    return { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` };
  };
  const OLD = lineWith(/^git: /, "2.24.3", "2.28");

  it("2.28 is the floor; an older or unreadable version is too old", () => {
    expect(GIT_FLOOR).toBe("2.28");
    expect(gitTooOld("git version 2.24.3")).toBe(true);
    expect(gitTooOld("git version 2.27.9")).toBe(true);
    expect(gitTooOld("git version 1.99.0")).toBe(true);
    expect(gitTooOld("git version 2.28.0")).toBe(false);
    expect(gitTooOld("git version 2.56.1\n")).toBe(false);
    expect(gitTooOld("git version 2.39.3 (Apple Git-146)")).toBe(false);
    expect(gitTooOld("git version 3.0.0")).toBe(false);
    expect(gitTooOld("command not found")).toBe(true);
    expect(gitTooOld("")).toBe(true);
  });

  it("machine.ts check refuses an old git with one line and exit 2, and takes 2.28", () => {
    const check = (/** @type {string} */ version) =>
      spawnSync(process.execPath, [join(HERE, "config/machine.ts"), "check"], {
        encoding: "utf8",
        env: { ...stubGit(version), RISA_MACHINE_CONFIG: "" },
      });
    const old = check("2.24.3");
    expect(old.status).toBe(2);
    expect(old.stdout).toBe("");
    expect(old.stderr).toMatch(/^.*\n$/);
    expect(old.stderr).toEqual(OLD);
    const ok = check("2.28.0");
    expect(ok.status).toBe(0);
    expect(ok.stderr).toBe("");
  });

  it("loops/machine.mjs check exits and prints as the module's does, on a good config and a broken one", () => {
    const good = join(tempDir("risa-door-"), "machine.json");
    writeFileSync(good, JSON.stringify({ repos: [] }));
    const broken = join(tempDir("risa-door-"), "machine.json");
    writeFileSync(broken, "{");
    for (const [config, status] of /** @type {const} */ ([
      [good, 0],
      [broken, 2],
    ])) {
      const [door, module] = ["machine.mjs", "config/machine.ts"].map((script) => {
        const r = spawnSync(process.execPath, [join(HERE, script), "check"], {
          encoding: "utf8",
          env: { ...process.env, RISA_MACHINE_CONFIG: config },
        });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      });
      expect(module.status).toBe(status);
      expect(door).toEqual(module);
    }
  });

  it("loops/machine.mjs check exits 3 for bad account links alone, naming the set-up that mends them", () => {
    const root = tempDir("risa-door-");
    const [main, work] = ["main", "work"].map((name) => ({ name, dir: join(root, name) }));
    for (const { dir } of [main, work]) mkdirSync(dir);
    writeFileSync(join(main.dir, "settings.json"), "{}");
    const config = join(root, "machine.json");
    writeFileSync(config, JSON.stringify({ repos: [], accounts: [main, work] }));
    const r = runGroup(process.execPath, [join(HERE, "machine.mjs"), "check"], {
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: config },
    });
    expect(r.status).toBe(3);
    expect(r.stderr).toEqual(lineWith(/^accounts: work: /, "settings.json", "risa account setup work"));
  });

  it("the test run's global setup throws the one line on an old git and returns on 2.28", () => {
    expect(() => checkGit(stubGit("2.24.3"))).toThrow(OLD);
    expect(checkGit(stubGit("2.28.0"))).toBeUndefined();
  });
});

describe("the machine's install steps (RISA-1801)", () => {
  it("a list of non-empty strings is valid; a string or an empty one is a problem", () => {
    expect(machineProblems({ repos: [], install: ["echo hi"] })).toEqual([]);
    expect(machineProblems({ repos: [], install: "echo" })).toHaveLength(1);
    expect(machineProblems({ repos: [], install: [""] })).toHaveLength(1);
  });

  it("installStepsOf is [] without the key", () => {
    expect(installStepsOf({ repos: [], path: "x" })).toEqual([]);
    expect(installStepsOf(null)).toEqual([]);
    expect(installStepsOf({ repos: [], path: "x", install: ["a"] })).toEqual(["a"]);
  });

  it("installSteps runs the project's step first, the machine's from home", () => {
    const steps = installSteps({
      repos: ["/r/app"],
      configs: { "/r/app": { config: { name: "app", hooks: { install: "p" } } } },
      machine: { install: ["m"] },
      home: "/home/me",
    });
    expect(steps).toEqual([
      { where: "app", cwd: "/r/app", command: "p" },
      { where: "machine", cwd: "/home/me", command: "m" },
    ]);
  });
});
