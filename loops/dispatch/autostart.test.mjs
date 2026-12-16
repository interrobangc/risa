// pnpm prd autostart (dispatch/autostart.ts) with a stub launchctl and a temp LaunchAgents
// folder, or a stub systemctl and a temp systemd user folder, a temp HOME and stub
// tools: nothing here touches the real ~/Library/LaunchAgents, launchd, systemd or
// its units. The tabs host is named (RISA_HOST_TABS, RISA_ITERM_APP) so the tool
// list is the same on a Mac and on Linux.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  jobMainOf,
  jobPath,
  jobToolOf,
  LABEL,
  otherRelease,
  otherReleaseLine,
  pathOf,
  plist,
  runsRelease,
  unitPathOf,
  units,
} from "./autostart.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { label as dispatcherLabel } from "./dispatcher-service.ts";
import { alive } from "./state.ts";
const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HERE = new URL("..", import.meta.url).pathname;

describe("the plist", () => {
  it("runs the tool's own watchdog in the main checkout every five minutes, keeping its children, with the full path", () => {
    const text = plist({
      main: "/Users/someone/repo",
      path: "/n/bin:/t/bin:/usr/bin",
      tool: "/opt/risa/loops",
    });
    expect(text).toMatch(new RegExp(String.raw`<key>Label</key>\s*<string>${escaped(LABEL)}</string>`));
    expect(text).toMatch(
      /<array>\s*<string>\/opt\/risa\/bin\/risa<\/string>\s*<string>watchdog<\/string>\s*<\/array>/,
    );
    expect(text).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
    expect(text).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    expect(text).toMatch(/<key>WorkingDirectory<\/key>\s*<string>\/Users\/someone\/repo<\/string>/);
    expect(pathOf(text)).toBe("/n/bin:/t/bin:/usr/bin");
  });
  it("escapes what XML needs", () => {
    expect(pathOf(plist({ main: "/a&b", path: "/x<y>&z" }))).toBe("/x<y>&z");
    expect(plist({ main: "/a&b", path: "/p" })).toContain("<string>/a&amp;b</string>");
  });
  it("puts node's folder first, then each tool's once, then the system's", () => {
    expect(jobPath("/nvm/v24/bin", ["/usr/local/bin", null, "/usr/local/bin", "/opt/gh"])).toBe(
      "/nvm/v24/bin:/usr/local/bin:/opt/gh:/usr/bin:/bin:/usr/sbin:/sbin",
    );
  });
});

describe("the systemd units", () => {
  it("run the tool's own watchdog once in the main checkout, every five minutes after boot, keeping its children", () => {
    const { service, timer } = units({
      main: "/home/someone/my repo",
      path: "/n/bin:/t/bin:/usr/bin",
      tool: "/opt/risa tool/loops",
    });
    const lines = service.split("\n");
    for (const line of [
      "Type=oneshot",
      "WorkingDirectory=/home/someone/my repo",
      "Environment=PATH=/n/bin:/t/bin:/usr/bin",
      'ExecStart="/opt/risa tool/bin/risa" watchdog',
      "KillMode=process",
      "StandardOutput=append:/home/someone/my repo/.loops/.watchdog.log",
      "StandardError=append:/home/someone/my repo/.loops/.watchdog.log",
    ])
      expect(lines).toContain(line);
    expect(unitPathOf(service)).toBe("/n/bin:/t/bin:/usr/bin");
    const t = timer.split("\n");
    for (const line of ["OnStartupSec=30s", "OnUnitActiveSec=300s", "WantedBy=timers.target"])
      expect(t).toContain(line);
  });
  it("quote a PATH with a space and keep % literal", () => {
    const { service } = units({ main: "/m%x", path: "/a b:/c%d", tool: "/t" });
    expect(service).toContain('Environment="PATH=/a b:/c%%d"');
    expect(service).toContain("WorkingDirectory=/m%%x");
    expect(unitPathOf(service)).toBe("/a b:/c%d");
  });
});

describe("pnpm prd autostart (stub launchctl)", () => {
  let root, agents, main, tools, env, calls, loadedFile, risaCalls, sleepers;
  const run = (cmd, extra = {}) =>
    spawnSync(process.execPath, [join(HERE, "dispatch", "autostart.ts"), cmd, "--main", main], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const file = () => join(agents, `${LABEL}.plist`);
  const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
  /** The watchdog job's launchctl calls, or the dispatcher's. */
  const launchctlCalls = (label = LABEL) => lines(calls).filter((l) => l.includes(label));
  /** The recorded `<tool command> dispatch --restart` calls. */
  const restarts = () => lines(risaCalls).filter((l) => l.endsWith("dispatch --restart"));
  const dispatcherFile = () => join(agents, `${dispatcherLabel()}.plist`);
  const lock = () => join(main, ".loops", ".dispatch.lock");
  /** A stand-in dispatcher: a process holding the lock; the unit's pid is the stub's answer. */
  const holdLock = ({ unit }) => {
    const child = spawn("sleep", ["300"], { stdio: "ignore" }); // raw-child: a stand-in dispatcher, killed in afterAll
    sleepers.push(child);
    writeFileSync(lock(), `${child.pid}\n`);
    if (unit) writeFileSync(join(root, "dpid"), `${child.pid}\n`);
    return child.pid;
  };
  const stub = (dir, name, body) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };

  beforeAll(() => {
    root = tempDir("autostart-test-");
    sleepers = [];
    risaCalls = join(root, "risa.log");
    agents = join(root, "LaunchAgents");
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    calls = join(root, "launchctl.log");
    loadedFile = join(root, `flag.${LABEL}`);
    // launchctl: logs each call; `print` answers while bootstrapped; bootout of nothing fails.
    // Each job has its own flag, named by its label; the dispatcher's print answers the pid in `dpid`.
    stub(
      join(root, "sbin"),
      "launchctl",
      `echo "$*" >> "${calls}"
flag() { echo "${root}/flag.$(basename "$1" .plist)"; }
case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "$(flag "$3")" ;;
  bootout) [ -f "$(flag "$2")" ] || exit 3; rm -f "$(flag "$2")" ;;
  print)
    [ -f "$(flag "$2")" ] || exit 1
    case $2 in *dispatcher) [ -f "${root}/dpid" ] && echo "    pid = $(cat "${root}/dpid")" ;; esac
    exit 0 ;;
esac`,
    );
    tools = join(root, "tools");
    for (const t of ["docker", "gh", "git", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
    // risa: records `dispatch --restart`; the real one would load the dispatcher's unit.
    stub(tools, "pnpm", `echo "$*" >> "${risaCalls}"\ntouch "${join(root, `flag.${dispatcherLabel()}`)}"`);
    stub(join(root, "node24"), "node", "echo v24.9.0");
    mkdirSync(join(root, "iTerm.app"));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      PATH: `${tools}:/usr/bin:/bin`,
      RISA_HOST_AUTOSTART: "launchd",
      RISA_HOST_TABS: "iterm",
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_LAUNCH_AGENTS_DIR: agents,
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
      RISA_NODE_BIN: join(root, "node24/node"),
      RISA_USAGE_DIR: join(main, ".loops/.usage"),
    };
  });
  afterAll(() => {
    for (const c of sleepers) c.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    rmSync(calls, { force: true });
    rmSync(risaCalls, { force: true });
  });

  it("refuses to run under a test without the temp folder and stub", () => {
    const r = run("status", { RISA_LAUNCH_AGENTS_DIR: "", VITEST: "true" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/a test must set RISA_LAUNCH_AGENTS_DIR and RISA_LAUNCHCTL/);
  });

  it("refuses under a test with no autostart host named, or one it doesn't know, in one line", () => {
    for (const [value, msg] of [
      ["", /a test must set RISA_HOST_AUTOSTART/],
      ["nope", /RISA_HOST_AUTOSTART is nope, not launchd or systemd/],
    ]) {
      const r = run("install", { RISA_HOST_AUTOSTART: value, VITEST: "true" });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(msg);
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
    }
    expect(existsSync(file())).toBe(false);
  });

  it("install writes a valid plist with the full path and loads it", () => {
    const r = run("install");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      new RegExp(String.raw`^Installed .*${escaped(LABEL)}\.plist: the watchdog runs at login`, "m"),
    );
    const text = readFileSync(file(), "utf8");
    expect(pathOf(text)).toBe(`${join(root, "node24")}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(text).toContain(`<string>${join(HERE, "..", "bin", "risa")}</string>`);
    expect(text).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/);
    expect(r.stdout).not.toMatch(/Automation/);
    expect(r.stdout).not.toMatch(/enable-linger/);
    if (existsSync("/usr/bin/plutil"))
      expect(spawnSync("/usr/bin/plutil", ["-lint", "-s", file()]).status).toBe(0);
    const uid = process.getuid();
    expect(launchctlCalls()).toEqual([`print gui/${uid}/${LABEL}`, `bootstrap gui/${uid} ${file()}`]);
    // the dispatcher's unit is written too; with no dispatcher running, the restart loads it
    expect(existsSync(dispatcherFile())).toBe(true);
    expect(readdirSync(agents).sort()).toEqual([`${dispatcherLabel()}.plist`, `${LABEL}.plist`].sort());
    expect(restarts()).toHaveLength(1);
    expect(launchctlCalls(dispatcherLabel())).toEqual([`print gui/${uid}/${dispatcherLabel()}`]); // only looked at: the restart loads it
  });

  it("is idempotent: a second install reloads the same plist, one job", () => {
    const before = readFileSync(file(), "utf8");
    const r = run("install");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Reloaded /);
    expect(readFileSync(file(), "utf8")).toBe(before);
    expect(readdirSync(agents).sort()).toEqual([`${dispatcherLabel()}.plist`, `${LABEL}.plist`].sort());
    expect(restarts()).toEqual([]); // the unit is loaded and nothing holds the lock
    const uid = process.getuid();
    expect(launchctlCalls()).toEqual([
      `print gui/${uid}/${LABEL}`,
      `bootout gui/${uid}/${LABEL}`,
      `print gui/${uid}/${LABEL}`,
      `bootstrap gui/${uid} ${file()}`,
    ]);
  });

  it("with a loose dispatcher holding the lock, install runs the restart", () => {
    holdLock({ unit: false });
    const r = run("install");
    expect(r.status, r.stderr).toBe(0);
    expect(restarts()).toHaveLength(1);
    sleepers.at(-1).kill("SIGKILL");
    rmSync(lock());
  });

  it("a second install from another release rewrites the unit and restarts nothing", () => {
    const pid = holdLock({ unit: true });
    const was = readFileSync(dispatcherFile(), "utf8");
    const bin = join(HERE, "..", "bin", "risa");
    writeFileSync(dispatcherFile(), was.replace(bin, "/old/release/bin/risa"));
    rmSync(calls, { force: true });
    const r = run("install");
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(dispatcherFile(), "utf8")).toBe(was);
    expect(restarts()).toEqual([]);
    expect(launchctlCalls(dispatcherLabel()).filter((l) => /^(bootout|bootstrap)/.test(l))).toEqual([]);
    expect(alive(pid)).toBe(true);
    sleepers.at(-1).kill("SIGKILL");
    rmSync(lock());
    rmSync(join(root, "dpid"));
  });

  it("status says it's loaded and every tool resolves", () => {
    const r = run("status");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/dispatcher service: installed/);
    expect(r.stdout).toMatch(/loaded: yes/);
    expect(r.stdout).toMatch(/autostart: installed \(.*\), loaded/);
    expect(r.stdout).toMatch(/node: .*node24\/node \(v24\.9\.0\)/);
    expect(r.stdout).toContain(`claude: ${join(tools, "claude")}`);
  });

  it("status fails when only the dispatcher service is missing", () => {
    const was = readFileSync(dispatcherFile(), "utf8");
    rmSync(dispatcherFile());
    const r = run("status");
    writeFileSync(dispatcherFile(), was);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/autostart: installed \(.*\), loaded/);
    expect(r.stdout).toMatch(/dispatcher service: not installed/);
  });

  it("status names a tool that doesn't resolve on the job's PATH", () => {
    rmSync(join(tools, "claude"));
    try {
      const r = run("status");
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/claude: doesn't resolve on the job's PATH/);
      expect(r.stdout).toContain(`gh: ${join(tools, "gh")}`);
    } finally {
      stub(tools, "claude", "exit 0");
    }
  });

  it("install says which tools it couldn't find", () => {
    const r = run("install", { PATH: `${join(root, "sbin")}:/usr/bin:/bin` });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Not found on this PATH, so not on the job's: .*\bclaude\b/m);
    expect(run("status", { PATH: "/usr/bin:/bin" }).status).toBe(1);
    expect(run("install").status).toBe(0); // back to the full path
  });

  it("status shows a stay-down mark", () => {
    writeFileSync(
      join(main, ".loops/.stay-down.json"),
      JSON.stringify({ at: "2026-11-24T10:00:00Z", why: "profiling" }),
    );
    try {
      expect(run("status").stdout).toMatch(/stay-down since 2026-11-24T10:00:00Z \(profiling\)/);
    } finally {
      rmSync(join(main, ".loops/.stay-down.json"));
    }
  });

  it("remove stops the unit's dispatcher, deletes both units and restarts it loose", () => {
    const pid = holdLock({ unit: true });
    const r = run("remove");
    expect(r.status, r.stderr).toBe(0);
    expect(alive(pid)).toBe(false);
    expect(restarts()).toHaveLength(1);
    expect(launchctlCalls(dispatcherLabel())).toContain(
      `bootout gui/${process.getuid()}/${dispatcherLabel()}`,
    );
    expect(existsSync(dispatcherFile())).toBe(false);
    expect(r.stdout).toMatch(/Removed the watchdog's LaunchAgent/);
    expect(readdirSync(agents)).toEqual([]);
    expect(existsSync(loadedFile)).toBe(false);
    expect(launchctlCalls()).toContain(`bootout gui/${process.getuid()}/${LABEL}`);
    expect(run("remove").stdout).toMatch(/No watchdog LaunchAgent was installed/);
    expect(restarts()).toHaveLength(1); // the second remove restarts nothing
    const s = run("status");
    expect(s.status).toBe(1);
    expect(s.stdout).toMatch(/autostart: not installed/);
    expect(s.stdout).toMatch(/dispatcher service: not installed/);
  });
});

describe("pnpm prd autostart (stub systemctl)", () => {
  let root, units, main, tools, env, calls, active;
  const run = (cmd, extra = {}) =>
    spawnSync(process.execPath, [join(HERE, "dispatch", "autostart.ts"), cmd, "--main", main], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const service = () => join(units, `${LABEL}.service`);
  const timer = () => join(units, `${LABEL}.timer`);
  const systemctlCalls = () =>
    (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []).filter((l) =>
      /daemon-reload$/.test(l) ? true : l.includes(LABEL),
    );
  const stub = (dir, name, body) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };

  beforeAll(() => {
    root = tempDir("autostart-systemd-test-");
    units = join(root, "systemd", "user");
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    calls = join(root, "systemctl.log");
    active = join(root, "active");
    // systemctl: logs each call; enable --now makes the timer active, disable --now ends it.
    stub(
      join(root, "sbin"),
      "systemctl",
      `echo "$*" >> "${calls}"
[ "$1" = --user ] || exit 9
case $2 in
  enable) case $* in *${LABEL}.timer*) touch "${active}" ;; esac ;;
  disable) case $* in *${LABEL}.timer*) rm -f "${active}" ;; esac ;;
  is-active) case $* in *${LABEL}.timer*) [ -f "${active}" ] ;; *) [ -f "${active}.d" ] ;; esac ;;
esac`,
    );
    tools = join(root, "tools");
    for (const t of ["docker", "gh", "git", "claude", "pnpm"]) stub(tools, t, "exit 0");
    stub(tools, "pnpm", `touch "${active}.d"`);
    stub(join(root, "node24"), "node", "echo v24.9.0");
    env = {
      ...process.env,
      HOME: join(root, "home"),
      PATH: `${tools}:/usr/bin:/bin`,
      RISA_HOST_AUTOSTART: "systemd",
      RISA_SYSTEMD_USER_DIR: units,
      RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
      RISA_NODE_BIN: join(root, "node24/node"),
      RISA_USAGE_DIR: join(main, ".loops/.usage"),
    };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => rmSync(calls, { force: true }));

  it("refuses to run under a test without the temp folder and stub", () => {
    const r = run("status", { RISA_SYSTEMD_USER_DIR: "", VITEST: "true" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/a test must set RISA_SYSTEMD_USER_DIR and RISA_SYSTEMCTL/);
  });

  it("status says it isn't installed before install", () => {
    const r = run("status");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/autostart: not installed/);
  });

  it("install writes the service and timer, starts them and names lingering", () => {
    const r = run("install");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Installed .*\.service and .*\.timer: the watchdog runs at login/m);
    expect(r.stdout).toMatch(/loginctl enable-linger \$USER keeps it running after logout/);
    expect(r.stdout).not.toMatch(/Automation/);
    const text = readFileSync(service(), "utf8");
    expect(unitPathOf(text)).toBe(`${join(root, "node24")}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(text).toContain(`ExecStart="${join(HERE, "..", "bin", "risa")}" watchdog`);
    expect(readFileSync(timer(), "utf8")).toContain("OnUnitActiveSec=300s");
    expect(systemctlCalls()).toEqual([
      `--user is-active ${LABEL}.timer`,
      "--user daemon-reload",
      `--user enable --now ${LABEL}.timer`,
      `--user start --no-block ${LABEL}.service`,
    ]);
  });

  it("is idempotent: a second install reloads the same units", () => {
    const before = readFileSync(service(), "utf8");
    const r = run("install");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Reloaded /);
    expect(readFileSync(service(), "utf8")).toBe(before);
    expect(readdirSync(units).sort()).toEqual(
      [`${LABEL}.service`, `${LABEL}.timer`, `${dispatcherLabel()}.service`].sort(),
    );
    expect(systemctlCalls()).toEqual([
      `--user is-active ${LABEL}.timer`,
      `--user disable --now ${LABEL}.timer`,
      `--user stop ${LABEL}.service`,
      "--user daemon-reload",
      `--user enable --now ${LABEL}.timer`,
      `--user start --no-block ${LABEL}.service`,
    ]);
  });

  it("status says it's installed and active; not active is exit 1", () => {
    const r = run("status");
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toMatch(/autostart: installed \(.*\.service, .*\.timer\), active/);
    expect(r.stdout).not.toMatch(/another release/);
    rmSync(active);
    try {
      const s = run("status");
      expect(s.status).toBe(1);
      expect(s.stdout).toMatch(/NOT active/);
    } finally {
      writeFileSync(active, "");
    }
  });

  it("remove disables, stops and deletes both", () => {
    const r = run("remove");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Removed the watchdog's systemd units/);
    expect(readdirSync(units)).toEqual([]);
    expect(existsSync(active)).toBe(false);
    expect(systemctlCalls()).toEqual([
      `--user is-active ${LABEL}.timer`,
      `--user disable --now ${LABEL}.timer`,
      `--user stop ${LABEL}.service`,
      "--user daemon-reload",
      "--user daemon-reload", // the dispatcher service's unit, forgotten
    ]);
    expect(run("remove").stdout).toMatch(/No watchdog systemd units were installed/);
  });
});

describe("otherRelease (RISA-1436): the installed job runs another release's watchdog", () => {
  let root;
  beforeAll(() => {
    root = tempDir("autostart-other-");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  // The unit folders are the env's: nothing calls launchctl or systemctl.
  const launchdEnv = (dir) => ({
    VITEST: "true",
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: dir,
    RISA_LAUNCHCTL: join(root, "no-launchctl"),
  });
  const systemdEnv = (dir) => ({
    VITEST: "true",
    RISA_HOST_AUTOSTART: "systemd",
    RISA_SYSTEMD_USER_DIR: dir,
    RISA_SYSTEMCTL: join(root, "no-systemctl"),
  });

  // The old prd.sh form, as installed jobs hold it, written by hand.
  const oldPlist = (loops) =>
    `<key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${join(loops, "prd.sh")}</string>
    <string>watchdog</string>
  </array>
  <key>StandardOutPath</key>
  <string>${join(root, "main", ".loops", ".watchdog.log")}</string>`;
  const oldService = (loops) => `[Service]\nExecStart=/bin/bash "${join(loops, "prd.sh")}" watchdog\n`;

  it("names another checkout's prd.sh on launchd, and the log's unknown-key error", () => {
    const dir = join(root, "agents");
    const main = join(root, "main");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(main, ".loops"), { recursive: true });
    const env = launchdEnv(dir);
    expect(otherRelease({ env })).toBeNull(); // nothing installed
    writeFileSync(join(dir, `${LABEL}.plist`), plist({ main, path: "/usr/bin", tool: HERE }));
    expect(otherRelease({ env })).toBeNull(); // this release's
    const file = join(dir, `${LABEL}.plist`);
    writeFileSync(file, oldPlist(HERE));
    expect(otherRelease({ env })).toBeNull(); // this release's, in the old form
    writeFileSync(file, oldPlist("/old/risa-v0.5.0/loops"));
    expect(otherRelease({ env })).toEqual({ file, runs: "/old/risa-v0.5.0/loops/prd.sh", log: null });
    writeFileSync(join(main, ".loops/.watchdog.log"), "watchdog: ok\nhub: unknown key tool.self\n");
    const r = otherRelease({ env });
    expect(r?.log).toBe("hub: unknown key tool.self");
    expect(otherReleaseLine(r, "risa")).toBe(
      `watchdog: the autostart job runs another release's watchdog (/old/risa-v0.5.0/loops/prd.sh), its log ends "hub: unknown key tool.self", so recovery may have stopped: risa autostart install`,
    );
  });

  it("names another checkout's prd.sh on systemd, and nothing for this release's", () => {
    const dir = join(root, "systemd");
    mkdirSync(dir, { recursive: true });
    const env = systemdEnv(dir);
    expect(otherRelease({ env })).toBeNull();
    const write = (tool) => {
      const u = units({ main: join(root, "main2"), path: "/usr/bin", tool });
      writeFileSync(join(dir, `${LABEL}.service`), u.service);
      writeFileSync(join(dir, `${LABEL}.timer`), u.timer);
    };
    write(HERE);
    expect(otherRelease({ env })).toBeNull();
    const file = join(dir, `${LABEL}.service`);
    writeFileSync(file, oldService(HERE));
    expect(otherRelease({ env })).toBeNull(); // this release's, in the old form
    writeFileSync(file, oldService("/old/risa 50%%/loops"));
    expect(otherRelease({ env })).toMatchObject({ runs: "/old/risa 50%/loops/prd.sh", log: null });
    expect(otherRelease({ env, tool: "/old/risa 50%/loops" })).toBeNull();
  });

  // The bin/risa form, written by hand.
  const risaPlist = (release) =>
    `<key>ProgramArguments</key>
  <array>
    <string>${release}/bin/risa</string>
    <string>--no-pin</string>
    <string>watchdog</string>
  </array>`;
  const risaService = (release) => `[Service]\nExecStart="${release}/bin/risa" --no-pin watchdog\n`;

  it("jobToolOf reads a bin/risa job's entry, unescaped", () => {
    expect(jobToolOf("launchd", risaPlist("/old/a&amp;b"))).toBe("/old/a&b/bin/risa");
    expect(jobToolOf("systemd", risaService("/old/a 50%% $$x"))).toBe("/old/a 50% $x/bin/risa");
  });

  it("runsRelease is true for a bin/risa job of this release, false for another's", () => {
    const release = join(HERE, "..").replace(/\/$/, "");
    for (const [kind, job] of [
      ["launchd", risaPlist],
      ["systemd", risaService],
    ]) {
      expect(runsRelease(kind, job(release))).toBe(true);
      expect(runsRelease(kind, job("/old/risa"))).toBe(false);
      expect(runsRelease(kind, job("/old/a 50%% $$x"), "/old/a 50% $x/loops")).toBe(kind === "systemd");
    }
  });

  it("otherRelease names another release's bin/risa job, and nothing for this one's", () => {
    const dir = join(root, "risa-agents");
    mkdirSync(dir, { recursive: true });
    const env = launchdEnv(dir);
    const file = join(dir, `${LABEL}.plist`);
    writeFileSync(file, risaPlist(join(HERE, "..").replace(/\/$/, "")));
    expect(otherRelease({ env })).toBeNull();
    writeFileSync(file, risaPlist("/old/risa-v0.5.0"));
    expect(otherRelease({ env })).toEqual({ file, runs: "/old/risa-v0.5.0/bin/risa", log: null });
  });

  it("a pin-following job (RISA-1785) on an installed release runs this release's whatever release it names, until its launcher is gone; a checkout's compares as before", () => {
    const home = join(root, "pin-home");
    const releases = join(home, ".risa", "releases");
    const at = (/** @type {string} */ tag) => join(releases, tag);
    const launcher = join(at("v0.5.0"), "bin", "risa");
    mkdirSync(join(at("v0.5.0"), "bin"), { recursive: true });
    writeFileSync(launcher, "");
    const checkout = join(root, "pin-checkout");
    mkdirSync(join(checkout, "bin"), { recursive: true });
    writeFileSync(join(checkout, "bin", "risa"), "");
    const gone = join(at("v0.4.0"), "loops");
    const main = join(root, "pin-main");
    mkdirSync(join(main, ".git"), { recursive: true });
    const pin = (/** @type {object} */ config) =>
      writeFileSync(join(main, "risa.json"), JSON.stringify(config));
    pin({ risaVersion: "0.5.0" });
    for (const kind of /** @type {const} */ (["launchd", "systemd"])) {
      const job = (/** @type {string} */ tool) =>
        kind === "launchd" ? plist({ main, path: "/p", tool }) : units({ main, path: "/p", tool }).service;
      expect(jobToolOf(kind, job(join(at("v0.5.0"), "loops")))).toBe(launcher);
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), HERE, home)).toBe(true);
      expect(runsRelease(kind, job(gone), HERE, home)).toBe(false);
      // A checkout's launcher doesn't follow the pin (pinTarget): it is that checkout's watchdog.
      expect(runsRelease(kind, job(join(checkout, "loops")), HERE, home)).toBe(false);
      expect(runsRelease(kind, job(join(checkout, "loops")), join(checkout, "loops"), home)).toBe(true);
      // A project with no pin (or no checkout): the launcher runs its own release.
      pin({});
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), HERE, home)).toBe(false);
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), join(at("v0.5.0"), "loops"), home)).toBe(
        true,
      );
      pin({ risaVersion: "0.5.0" });
      expect(
        runsRelease(
          kind,
          job(join(at("v0.5.0"), "loops")).replaceAll(main, join(root, "nowhere")),
          HERE,
          home,
        ),
      ).toBe(false);
      // The old forms of another release are still another release's.
      expect(
        runsRelease(kind, (kind === "launchd" ? risaPlist : risaService)(at("v0.5.0")), HERE, home),
      ).toBe(false);
    }
    const dir = join(root, "pin-agents");
    mkdirSync(dir, { recursive: true });
    const env = { ...launchdEnv(dir), HOME: home };
    const file = join(dir, `${LABEL}.plist`);
    writeFileSync(file, plist({ main, path: "/p", tool: join(at("v0.5.0"), "loops") }));
    expect(otherRelease({ env })).toBeNull();
    pin({});
    expect(otherRelease({ env })).toEqual({ file, runs: launcher, log: null });
    pin({ risaVersion: "0.5.0" });
    writeFileSync(file, plist({ main, path: "/p", tool: join(checkout, "loops") }));
    expect(otherRelease({ env })).toEqual({ file, runs: join(checkout, "bin", "risa"), log: null });
    writeFileSync(file, plist({ main, path: "/p", tool: gone }));
    const r = otherRelease({ env });
    expect(r).toMatchObject({ file, runs: join(at("v0.4.0"), "bin", "risa"), gone: true });
    expect(otherReleaseLine(/** @type {any} */ (r), "risa")).toContain(
      `launcher ${join(at("v0.4.0"), "bin", "risa")} is gone`,
    );
  });

  it("jobMainOf reads the job's project dir back from the plist and the service (RISA-1463)", () => {
    expect(jobMainOf("launchd", plist({ main: "/Users/someone/a&b repo", path: "/usr/bin" }))).toBe(
      "/Users/someone/a&b repo",
    );
    const { service, timer } = units({ main: "/home/someone/my 50% repo", path: "/usr/bin", tool: "/t" });
    expect(jobMainOf("systemd", service)).toBe("/home/someone/my 50% repo");
    expect(jobMainOf("systemd", timer)).toBeNull();
    expect(jobMainOf("launchd", "")).toBeNull();
    expect(jobMainOf("systemd", "[Service]\nType=oneshot\n")).toBeNull();
  });

  it("is nothing when no autostart host can be told", () => {
    expect(otherRelease({ env: { VITEST: "true" } })).toBeNull();
    expect(jobToolOf("launchd", "")).toBeNull();
  });
});
