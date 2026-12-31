// pnpm prd autostart (fleet/autostart.ts) with a stub launchctl and a temp LaunchAgents
// folder (test-support/autostart-fixture.ts): nothing here touches the real
// ~/Library/LaunchAgents, launchd or its units. The tabs host is named (RISA_HOST_TABS,
// RISA_ITERM_APP) so the tool list is the same on a Mac and on Linux.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobLabel, pathOf } from "./autostart.ts";
import { autostartFixture, stub } from "../test-support/autostart-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runShort } from "../test-support/test-temp.mjs";
import { label as dispatcherLabel } from "../dispatch/dispatcher-service.ts";
import { alive } from "../dispatch/state.ts";
const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HERE = new URL("..", import.meta.url).pathname;

describe("pnpm prd autostart (stub launchctl)", () => {
  let fx, root, agents, main, tools, calls, loadedFile, risaCalls, sleepers, run, holdLock;
  const file = () => join(agents, `${jobLabel()}.plist`);
  const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
  /** The watchdog job's launchctl calls, or the dispatcher's. */
  const launchctlCalls = (label = jobLabel()) => lines(calls).filter((l) => l.includes(label));
  /** The recorded `<tool command> dispatch --restart` calls. */
  const restarts = () => lines(risaCalls).filter((l) => l.includes("dispatch --restart"));
  const dispatcherFile = () => join(agents, `${dispatcherLabel()}.plist`);
  const lock = () => join(main, ".loops", ".dispatch.lock");

  beforeAll(() => {
    fx = autostartFixture("launchd", "autostart-test-");
    ({ root, main, tools, sleepers, run, holdLock, unitDir: agents } = fx);
    risaCalls = join(root, "risa.log");
    calls = join(root, "launchctl.log");
    loadedFile = join(root, `flag.${jobLabel()}`);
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
    // risa: records `dispatch --restart`; the real one would load the dispatcher's unit.
    stub(
      tools,
      "pnpm",
      `echo "$*" >> "${risaCalls}"\necho "\${RISA_NO_HAND_OVER-unset}" > "${join(root, "mark")}"\ntouch "${join(root, `flag.${dispatcherLabel()}`)}"`,
    );
  });
  afterAll(() => fx.cleanup());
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
      new RegExp(String.raw`^Installed .*${escaped(jobLabel())}\.plist: the watchdog runs at login`, "m"),
    );
    const text = readFileSync(file(), "utf8");
    expect(pathOf(text)).toBe(`${join(root, "node24")}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(text).toContain(`<string>${join(HERE, "..", "bin", "risa")}</string>`);
    expect(text).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/);
    expect(r.stdout).not.toMatch(/Automation/);
    expect(r.stdout).not.toMatch(/enable-linger/);
    if (existsSync("/usr/bin/plutil"))
      expect(runShort("/usr/bin/plutil", ["-lint", "-s", file()]).status).toBe(0);
    const uid = process.getuid();
    expect(launchctlCalls()).toEqual([`print gui/${uid}/${jobLabel()}`, `bootstrap gui/${uid} ${file()}`]);
    // the dispatcher's unit is written too; with no dispatcher running, the restart loads it
    expect(existsSync(dispatcherFile())).toBe(true);
    expect(readdirSync(agents).sort()).toEqual([`${dispatcherLabel()}.plist`, `${jobLabel()}.plist`].sort());
    expect(restarts()).toHaveLength(1);
    expect(launchctlCalls(dispatcherLabel())).toEqual([`print gui/${uid}/${dispatcherLabel()}`]); // only looked at: the restart loads it
  });

  it("is idempotent: a second install reloads the same plist, one job", () => {
    const before = readFileSync(file(), "utf8");
    const r = run("install");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Reloaded /);
    expect(readFileSync(file(), "utf8")).toBe(before);
    expect(readdirSync(agents).sort()).toEqual([`${dispatcherLabel()}.plist`, `${jobLabel()}.plist`].sort());
    expect(restarts()).toEqual([]); // the unit is loaded and nothing holds the lock
    const uid = process.getuid();
    expect(launchctlCalls()).toEqual([
      `print gui/${uid}/${jobLabel()}`,
      `bootout gui/${uid}/${jobLabel()}`,
      `print gui/${uid}/${jobLabel()}`,
      `bootstrap gui/${uid} ${file()}`,
    ]);
  });

  it("with a loose dispatcher holding the lock, install runs the restart", () => {
    holdLock({ unit: false });
    const r = run("install");
    expect(r.status, r.stderr).toBe(0);
    expect(restarts()).toHaveLength(1);
    // Risa's own call: never handed to a coordinator (sessions/hand-over.ts).
    expect(readFileSync(join(root, "mark"), "utf8").trim()).toBe("1");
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

  it("an agent program in a folder of its own is on the job's PATH, and one that isn't installed fails nothing", () => {
    const without = run("install");
    expect(without.stdout).not.toMatch(/Not found on this PATH/);
    const none = run("status");
    expect(none.status, none.stdout).toBe(0);
    expect(none.stdout).toMatch(/codex: doesn't resolve on the job's PATH \(only if you use it/);
    const own = join(root, "codex-bin");
    stub(own, "codex", "exit 0");
    try {
      const r = run("install", { PATH: `${own}:${tools}:${join(root, "sbin")}:/usr/bin:/bin` });
      expect(r.status, r.stderr).toBe(0);
      for (const f of [file(), dispatcherFile()]) {
        const dirs = pathOf(readFileSync(f, "utf8")).split(":");
        expect(dirs).toContain(own);
        // Behind the needed tools', though the installer's own PATH has it first.
        expect(dirs.indexOf(own)).toBeGreaterThan(dirs.indexOf(tools));
      }
      const there = run("status");
      expect(there.status, there.stdout).toBe(0);
      expect(there.stdout).toContain(`codex: ${join(own, "codex")}`);
    } finally {
      rmSync(own, { recursive: true });
      expect(run("install").status).toBe(0);
    }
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

  it("status shows the watchdog's last decision, its failed recovers and a spend limit, in that order", () => {
    const state = join(main, ".loops/.watchdog.json");
    const usage = join(main, ".loops/.usage");
    const lastAttempt = Date.parse("2026-11-24T10:05:00Z");
    writeFileSync(state, JSON.stringify({ lastLine: "nothing: all healthy", lastAttempt, failures: 2 }));
    const now = Date.now();
    const at = new Date(now).toISOString();
    const spend = { percent: 10, at, resetsAt: new Date(now + 24 * 3600_000).toISOString() };
    mkdirSync(usage, { recursive: true });
    writeFileSync(join(usage, "prd-a.json"), JSON.stringify({ session: "prd-a", windows: { spend } }));
    try {
      const lines = run("status").stdout.split("\n");
      const from = lines.indexOf("  last decision: nothing: all healthy");
      expect(lines.slice(from, from + 3)).toEqual([
        "  last decision: nothing: all healthy",
        "  last recover: 2026-11-24T10:05:00.000Z, 2 failed in a row (backing off)",
        expect.stringMatching(/^ {2}a spend limit is configured: the watchdog won't recover while limited/),
      ]);
      expect(lines[from + 3]).toMatch(/dispatcher service/);
      writeFileSync(state, "{");
      expect(run("status").stderr).toMatch(/^autostart: reading .*\.watchdog\.json failed: /m);
    } finally {
      rmSync(state);
      rmSync(usage, { recursive: true, force: true });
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
    expect(launchctlCalls()).toContain(`bootout gui/${process.getuid()}/${jobLabel()}`);
    expect(run("remove").stdout).toMatch(/No watchdog LaunchAgent was installed/);
    expect(restarts()).toHaveLength(1); // the second remove restarts nothing
    const s = run("status");
    expect(s.status).toBe(1);
    expect(s.stdout).toMatch(/autostart: not installed/);
    expect(s.stdout).toMatch(/dispatcher service: not installed/);
  });

  it("install skips the unit, and removes one, when the pinned release can't run it (RISA-4175)", () => {
    rmSync(join(root, `flag.${dispatcherLabel()}`), { force: true });
    // the running release is a copy under HOME/.risa/releases; the pinned one has no dispatcher-service.ts
    const releases = join(fx.env.HOME, ".risa", "releases");
    const running = join(releases, "v1.0.0");
    // autostart.ts loads install on demand, so it is a root of its own
    const roots = ["loops/dispatch/autostart.ts", "loops/fleet/autostart-install.ts"];
    copyLoops(running, { roots });
    cpSync(join(HERE, "..", "package.json"), join(running, "package.json"));
    mkdirSync(join(releases, "v1.0.1", "bin"), { recursive: true });
    writeFileSync(join(releases, "v1.0.1", "bin", "risa"), "");
    const config = join(root, "pinned.json");
    const own = JSON.parse(readFileSync(fx.env.RISA_CONFIG, "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, risaVersion: "1.0.1" }));
    mkdirSync(agents, { recursive: true });
    writeFileSync(dispatcherFile(), "stale unit");
    const r = runShort(
      process.execPath,
      [join(running, "loops/dispatch/autostart.ts"), "install", "--main", main],
      {
        encoding: "utf8",
        env: { ...fx.env, RISA_CONFIG: config, RISA_CONFIG_FOUND: "", RISA_NO_PIN: "" },
        limit: 120,
      },
    );
    expect(r.status, String(r.stderr)).toBe(0);
    expect(readdirSync(agents), String(r.stdout)).toEqual([`${jobLabel()}.plist`]);
    expect(existsSync(dispatcherFile())).toBe(false);
    expect(launchctlCalls(dispatcherLabel()).filter((l) => l.startsWith("bootstrap"))).toEqual([]);
    expect(restarts()).toEqual([]);
    expect(run("remove").status).toBe(0);
  });

  it("install on a stay-down project loads the unit stopped by --stop, with no restart (RISA-4174)", () => {
    const stay = join(main, ".loops/.stay-down.json");
    const state = join(main, ".loops/.dispatch.json");
    writeFileSync(stay, JSON.stringify({ at: "2026-11-24T10:00:00Z", why: "profiling" }));
    rmSync(lock(), { force: true });
    rmSync(state, { force: true });
    try {
      const r = run("install");
      expect(r.status, r.stderr).toBe(0);
      expect(JSON.parse(readFileSync(state, "utf8")).stopped.by).toBe("--stop");
      expect(launchctlCalls(dispatcherLabel()).filter((l) => l.startsWith("bootstrap"))).toHaveLength(1);
      expect(restarts()).toEqual([]);
    } finally {
      rmSync(stay);
      rmSync(state, { force: true });
      run("remove");
    }
  });

  it("remove restarts the dispatcher on the removed unit's --every (RISA-4176)", () => {
    expect(run("install").status).toBe(0);
    const unit = readFileSync(dispatcherFile(), "utf8");
    writeFileSync(dispatcherFile(), unit.replace("<string>60</string>", "<string>45</string>"));
    holdLock({ unit: true });
    rmSync(risaCalls, { force: true });
    const r = run("remove");
    expect(r.status, r.stderr).toBe(0);
    expect(lines(risaCalls)).toEqual(["prd dispatch --restart --every 45"]);
  });
});
