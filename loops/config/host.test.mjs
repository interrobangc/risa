// The host layer (host.ts): tabs, notifications, launchd and the CLIs, each
// against a stub osascript, tmux, notify-send, launchctl, claude, codex or gh that records its
// arguments (never the real ones), and Node in a made-up nvm folder.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agentTranscript } from "../sessions/context.ts";
import {
  CONFIG_DIR_VAR,
  accountKey,
  claudeAccount,
  claudeChoiceFor,
  claudeConfigDir,
  claudeEnv,
  claudeEnvPrefix,
  claudeInput,
  claudeProjects,
  claudeState,
  SESSION_DROPS,
  accountLoad,
  dropsFor,
  hasConversation,
  memoryOff,
  settingsFor,
  trustFolder,
  withSettings,
} from "./host.ts";
import { MODEL, writerArgs } from "../fleet/fleet-brief.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { readUsage, runStatusLine } from "../cost/usage.ts";
import {
  CLAUDE,
  CODEX,
  GH,
  NO_TABS,
  canOpenTabs,
  claudeBin,
  claudeName,
  gh,
  ghNoiseLine,
  hostTools,
  itermApp,
  bootstrapBusy,
  launchd,
  notify,
  nvmNode,
  onPath,
  openTab,
  TAB_EVENT_SECS,
  TAB_HUNG,
  serviceHost,
  tabsHost,
} from "./host.ts";
import { remove } from "./service.ts";
import { stampAccount } from "../sessions/slice-session.ts";

const HOST = new URL("./host.ts", import.meta.url).pathname;

let root, bin, empty, iterm, log, env;
const stub = (/** @type {string} */ name, /** @type {string} */ body) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const logged = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
const tab = (/** @type {string[]} */ args, extra = {}) =>
  spawnSync(process.execPath, [HOST, "tab", ...args], { encoding: "utf8", env: { ...env, ...extra } });

beforeAll(() => {
  root = tempDir("host-test-");
  bin = join(root, "bin");
  empty = join(root, "empty");
  mkdirSync(empty);
  iterm = join(root, "iTerm.app");
  mkdirSync(bin);
  mkdirSync(iterm);
  log = join(root, "calls");
});
afterAll(() => removeTemp(root));
beforeEach(() => {
  rmSync(log, { force: true });
  // osascript: each argument on a line, then the script from stdin; $FAIL is its exit.
  stub("osascript", `printf '%s\\n' "$@" >> "${log}"\ncat >> "${log}"\nexit \${FAIL:-0}`);
  env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, RISA_ITERM_APP: iterm };
});

describe("tabs", () => {
  it("open where iTerm2 is and osascript is on the PATH, and nowhere else", () => {
    expect(itermApp({})).toBe("/Applications/iTerm.app");
    expect(canOpenTabs(env)).toBe(true);
    expect(canOpenTabs({ ...env, RISA_ITERM_APP: join(root, "nowhere") })).toBe(false);
    expect(canOpenTabs({ ...env, PATH: empty })).toBe(false);
    expect(onPath("osascript", env)).toBe(join(bin, "osascript"));
    expect(hostTools(env)).toEqual(["osascript"]);
    expect(hostTools({ ...env, PATH: empty })).toEqual([]);
  });

  it("write the line to a new tab through osascript, its script on stdin", () => {
    const r = tab(["exec claude", "prd-a", "1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("iterm\n");
    const [dash, line, title, background, ...script] = logged().split("\n");
    expect([dash, line, title, background]).toEqual(["-", "exec claude", "prd-a", "1"]);
    expect(script.join("\n")).toContain('tell application "iTerm2"');
    expect(script.join("\n")).toContain("write text cmd");
  });

  it("exit NO_TABS naming where iTerm2 and tmux were looked for, without calling osascript", () => {
    const r = tab(["exec claude", "prd-a", "0"], { RISA_ITERM_APP: join(root, "nowhere") });
    expect(r.status).toBe(NO_TABS);
    expect(r.stdout.trim()).toBe(`${join(root, "nowhere")}, and no tmux on the PATH`);
    expect(logged()).toBe("");
  });

  it("pass osascript's failure on, never as NO_TABS", () => {
    expect(tab(["x", "t", "0"], { FAIL: "5" }).status).toBe(5);
    expect(tab(["x", "t", "0"], { FAIL: String(NO_TABS) }).status).toBe(1);
    expect(tab(["x", "t"]).status).toBe(2);
  });

  it("bound each AppleEvent, a timed-out one passed on rather than retried as a new window (RISA-2298)", () => {
    expect(tab(["x", "t", "0"]).status).toBe(0);
    const script = logged();
    expect(script).toContain(`with timeout of ${TAB_EVENT_SECS} seconds`);
    // Every try passes a timeout on: as many rethrows as tries.
    expect(script.match(/if n is -1712 then error m number n/g)?.length).toBe(
      script.match(/^\s*try$/gm)?.length,
    );
  });

  it("exit TAB_HUNG with a line naming the dialog when iTerm2 doesn't answer (RISA-2298)", () => {
    stub(
      "osascript",
      `echo "1105:1139: execution error: iTerm got an error: AppleEvent timed out. (-1712)" >&2\nexit 1`,
    );
    const r = tab(["x", "t", "1"]);
    expect(r.status).toBe(TAB_HUNG);
    expect(r.stderr).toContain("(-1712)");
    expect(r.stderr).toContain(`iTerm2 didn't answer within ${TAB_EVENT_SECS}s`);
    expect(r.stderr).toContain("dismiss any iTerm2 dialog");
  });
});

describe("tabs in tmux", () => {
  let tmux, sessions;
  beforeAll(() => {
    tmux = join(bin, "tmux");
    sessions = join(root, "tmux-sessions");
  });
  beforeEach(() => {
    rmSync(sessions, { recursive: true, force: true });
    mkdirSync(sessions);
    // tmux: its arguments joined by | on a line; has-session finds a session new-session
    // made: by its exact name after "=", else by prefix, as tmux matches -t.
    stub(
      "tmux",
      `printf '%s|' "$@" >> "${log}"; echo >> "${log}"
case $1 in
  has-session)
    case $3 in =*) [ -f "${sessions}/\${3#=}" ]; exit ;; esac
    for f in "${sessions}/$3"*; do [ -f "$f" ] && exit 0; done; exit 1 ;;
  new-session) touch "${sessions}/$4" ;;
esac
exit \${TMUX_FAIL:-0}`,
    );
  });
  const noIterm = () => ({ ...env, RISA_ITERM_APP: join(root, "nowhere"), RISA_TMUX: tmux });
  const calls = () => logged().split("\n").filter(Boolean);

  it("picks iTerm2, else tmux, else none; RISA_HOST_TABS takes only its own", () => {
    expect(tabsHost(env).kind).toBe("iterm");
    expect(tabsHost({ ...env, RISA_TMUX: tmux }).kind).toBe("iterm");
    expect(tabsHost(noIterm())).toEqual({ kind: "tmux", where: join(root, "nowhere") });
    expect(canOpenTabs(noIterm())).toBe(true);
    expect(tabsHost({ ...env, RISA_ITERM_APP: join(root, "nowhere") })).toEqual({
      kind: null,
      where: `${join(root, "nowhere")}, and no tmux on the PATH`,
    });
    expect(tabsHost({ ...env, RISA_TMUX: tmux, RISA_HOST_TABS: "tmux" }).kind).toBe("tmux");
    expect(tabsHost({ ...env, RISA_HOST_TABS: "tmux" }).kind).toBeNull();
    expect(tabsHost({ ...noIterm(), RISA_HOST_TABS: "iterm" }).kind).toBeNull();
  });

  it("finds tmux on the PATH only outside Vitest", () => {
    const e = { ...env, RISA_ITERM_APP: join(root, "nowhere") };
    expect(onPath("tmux", e)).toBe(tmux);
    expect(tabsHost({ ...e, VITEST: "true" }).kind).toBeNull();
    expect(tabsHost({ ...e, VITEST: "" }).kind).toBe("tmux");
  });

  it("opens the first tab with a detached session, then a window in it, named, with our PATH", () => {
    const e = noIterm();
    const path = /** @type {string} */ (e.PATH);
    expect(openTab({ line: "exec claude", title: "prd-a" }, e)).toEqual({ ok: true, code: 0 });
    expect(openTab({ line: "exec claude b", title: "prd-b" }, e)).toEqual({ ok: true, code: 0 });
    expect(openTab({ line: "exec claude c", title: "prd-c", background: true }, e)).toEqual({
      ok: true,
      code: 0,
    });
    expect(calls()).toEqual([
      "has-session|-t|=risa|",
      `new-session|-d|-s|risa|-n|prd-a|-e|PATH=${path}|exec claude|`,
      "has-session|-t|=risa|",
      `new-window|-t|=risa:|-n|prd-b|-e|PATH=${path}|exec claude b|`,
      "has-session|-t|=risa|",
      `new-window|-d|-t|=risa:|-n|prd-c|-e|PATH=${path}|exec claude c|`,
    ]);
  });

  it("makes its own session beside one its name prefixes, never a window in that one", () => {
    writeFileSync(join(sessions, "risa-x"), "");
    expect(openTab({ line: "x", title: "t" }, noIterm())).toEqual({ ok: true, code: 0 });
    expect(calls()).toEqual(["has-session|-t|=risa|", `new-session|-d|-s|risa|-n|t|-e|PATH=${env.PATH}|x|`]);
  });

  it("names the session from RISA_TMUX_SESSION, and passes tmux's failure on", () => {
    const e = { ...noIterm(), RISA_TMUX_SESSION: "fleet" };
    expect(openTab({ line: "x", title: "t" }, e).ok).toBe(true);
    expect(calls()[1]).toMatch(/^new-session\|-d\|-s\|fleet\|-n\|t\|/);
    expect(openTab({ line: "x", title: "t" }, { ...e, TMUX_FAIL: "4" })).toEqual({ ok: false, code: 4 });
  });

  it("prints the kind from the command line", () => {
    const r = tab(["exec claude", "prd-a", "1"], noIterm());
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "tmux\n", ""]);
    expect(calls()[1]).toMatch(/^new-session\|-d\|-s\|risa\|-n\|prd-a\|/);
    expect(tab(["x", "t", "0"], { ...noIterm(), TMUX_FAIL: String(NO_TABS) }).status).toBe(1);
  });
});

describe("notify", () => {
  it("shows a notification through osascript, and nothing without it", async () => {
    expect(await notify("Title", "the text", 5, env)).toBe("ok");
    expect(logged()).toContain("display notification (item 2 of argv) with title (item 1 of argv)");
    expect(logged()).toContain("Title\nthe text\n");
    expect(await notify("Title", "the text", 5, { ...env, PATH: empty })).toBeNull();
  });

  it("shows it through notify-send without osascript, and nothing with neither", async () => {
    const send = join(root, "send-bin");
    mkdirSync(send, { recursive: true });
    writeFileSync(
      join(send, "notify-send"),
      `#!/bin/sh\nprintf 'notify-send %s|%s\\n' "$1" "$2" >> "${log}"\n`,
    );
    chmodSync(join(send, "notify-send"), 0o755);
    const e = { ...env, PATH: empty, RISA_NOTIFY_SEND: join(send, "notify-send") };
    expect(await notify("Title", "the text", 5, e)).toBe("ok");
    expect(logged()).toBe("notify-send Title|the text\n");
    // Under Vitest one on the PATH isn't found: only the variable's.
    expect(await notify("Title", "the text", 5, { ...env, PATH: send })).toBeNull();
    expect(await notify("Title", "the text", 5, { ...env, PATH: empty })).toBeNull();
  });

  it("reports a failing osascript", async () => {
    stub("osascript", "exit 2");
    expect(await notify("Title", "the text", 5, env)).toBe("exit 2");
  });
});

describe("launchd", () => {
  let agents, launchctl, loadedFile, lingerFile;
  beforeAll(() => {
    agents = join(root, "LaunchAgents");
    launchctl = join(bin, "launchctl");
    loadedFile = join(root, "loaded");
    lingerFile = join(root, "linger");
  });
  beforeEach(() => {
    rmSync(loadedFile, { force: true });
    rmSync(lingerFile, { force: true });
    rmSync(`${lingerFile}.next`, { force: true });
    stub(
      "launchctl",
      `echo "launchctl $*" >> "${log}"
case $1 in
  bootstrap)
    case $3 in *bad*) echo "Bootstrap failed: 37: Operation already in progress" >&2; exit 37 ;; esac
    if [ -f "${lingerFile}" ]; then
      n=$(cat "${lingerFile}"); if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${lingerFile}"
        echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
      rm -f "${lingerFile}"
    fi
    touch "${loadedFile}" ;;
  bootout) rm -f "${loadedFile}"; [ -f "${lingerFile}.next" ] && mv "${lingerFile}.next" "${lingerFile}"; exit 0 ;;
  print)
    if [ -f "${lingerFile}" ]; then
      n=$(cat "${lingerFile}"); if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${lingerFile}"; exit 0; fi
      rm -f "${lingerFile}"
    fi
    [ -f "${loadedFile}" ] ;;
esac`,
    );
  });

  it("refuses under a test without the temp folder and stub", () => {
    expect(() => launchd({ VITEST: "true", RISA_LAUNCHCTL: launchctl })).toThrow(
      /a test must set RISA_LAUNCH_AGENTS_DIR and RISA_LAUNCHCTL/,
    );
  });

  it("loads, asks about and unloads a job in the user's domain", () => {
    const l = launchd({ ...env, RISA_LAUNCH_AGENTS_DIR: agents, RISA_LAUNCHCTL: launchctl });
    const domain = `gui/${process.getuid?.() ?? 0}`;
    expect(l.dir).toBe(agents);
    expect(l.fileOf("com.example.job")).toBe(join(agents, "com.example.job.plist"));
    const file = join(root, "job.plist");
    writeFileSync(file, "<plist/>");
    expect(l.loaded("com.example.job")).toBe(false);
    expect(l.load(file)).toEqual({ ok: true, out: "" });
    expect(l.loaded("com.example.job")).toBe(true);
    l.unload("com.example.job");
    expect(l.loaded("com.example.job")).toBe(false);
    expect(l.load(join(root, "missing.plist"))).toEqual({
      ok: false,
      out: `launchctl bootstrap failed: no such file: ${join(root, "missing.plist")}`,
    });
    expect(logged().split("\n").filter(Boolean)).toEqual([
      `launchctl print ${domain}/com.example.job`,
      `launchctl bootstrap ${domain} ${file}`,
      `launchctl print ${domain}/com.example.job`,
      `launchctl bootout ${domain}/com.example.job`,
      `launchctl print ${domain}/com.example.job`,
      `launchctl print ${domain}/com.example.job`,
    ]);
  });

  // RISA-2018, RISA-3299: bootout returns before launchd lets the job go, and a
  // bootstrap in that window fails with 5, leaving the service down.
  it("waits for a lingering bootout to finish before an unload returns", () => {
    const l = launchd({ ...env, RISA_LAUNCH_AGENTS_DIR: agents, RISA_LAUNCHCTL: launchctl });
    const file = join(root, "job.plist");
    writeFileSync(file, "<plist/>");
    expect(l.load(file).ok).toBe(true);
    writeFileSync(`${lingerFile}.next`, "3");
    l.unload("com.example.job");
    expect(l.loaded("com.example.job")).toBe(false);
    expect(l.load(file)).toEqual({ ok: true, out: "" });
    expect(logged().match(/launchctl bootstrap /g)).toHaveLength(2);
  });

  it("retries a bootstrap launchd is still busy with (error 5) until it loads", () => {
    const l = launchd({ ...env, RISA_LAUNCH_AGENTS_DIR: agents, RISA_LAUNCHCTL: launchctl });
    const file = join(root, "job.plist");
    writeFileSync(file, "<plist/>");
    writeFileSync(lingerFile, "2");
    expect(l.load(file)).toEqual({ ok: true, out: "" });
    expect(l.loaded("com.example.job")).toBe(true);
    expect(logged().match(/launchctl bootstrap /g)).toHaveLength(3);
  });

  it("fails a bootstrap with any other error at once", () => {
    const l = launchd({ ...env, RISA_LAUNCH_AGENTS_DIR: agents, RISA_LAUNCHCTL: launchctl });
    const file = join(root, "bad.plist");
    writeFileSync(file, "<plist/>");
    expect(l.load(file)).toEqual({
      ok: false,
      out: "launchctl bootstrap failed: Bootstrap failed: 37: Operation already in progress",
    });
    expect(logged().match(/launchctl bootstrap /g)).toHaveLength(1);
  });

  it("reads error 5 as launchd busy, by exit or by message", () => {
    expect(bootstrapBusy({ status: 5 })).toBe(true);
    expect(bootstrapBusy({ status: 1, stderr: "Bootstrap failed: 5: Input/output error" })).toBe(true);
    expect(bootstrapBusy({ status: 37, stderr: "Bootstrap failed: 37: Operation already in progress" })).toBe(
      false,
    );
  });
});

describe("removing a service forgets its unit (RISA-1468)", () => {
  const LABEL = "com.example.service-web";
  const svc = { name: "web", label: LABEL, command: "pnpm dev", port: 5175, main: "/nowhere" };
  let units, services, agents, hostEnv;
  beforeEach(() => {
    units = join(root, "systemd-user");
    services = join(root, "services");
    agents = join(root, "LaunchAgents");
    for (const d of [units, services, agents]) mkdirSync(d, { recursive: true });
    // systemctl: logs its arguments, and at daemon-reload whether the unit file is still
    // there; a fail-reload file beside the log fails the reload (the stub gets our env, not the host's).
    stub(
      "systemctl",
      `echo "systemctl $*" >> "${log}"
if [ "$2" = daemon-reload ]; then
  [ -f "${join(units, `${LABEL}.service`)}" ] && echo "unit still there" >> "${log}"
  [ -f "${join(root, "fail-reload")}" ] && { echo "bus gone" >&2; exit 1; }
fi
exit 0`,
    );
    // launchctl: logs its arguments; nothing is ever loaded (print fails, as launchd's does).
    stub("launchctl", `echo "launchctl $*" >> "${log}"; [ "$1" != print ] || exit 113`);
    hostEnv = {
      ...env,
      RISA_SYSTEMD_USER_DIR: units,
      RISA_SYSTEMCTL: join(bin, "systemctl"),
      RISA_LAUNCH_AGENTS_DIR: agents,
      RISA_LAUNCHCTL: join(bin, "launchctl"),
      RISA_SERVICES_DIR: services,
    };
  });

  it("runs systemctl --user daemon-reload on systemd, after the unit file is deleted", () => {
    const e = { ...hostEnv, RISA_HOST_AUTOSTART: "systemd" };
    const file = serviceHost(e).fileOf(LABEL);
    writeFileSync(file, "[Unit]\n");
    expect(remove(svc, { env: e })).toEqual({ forgot: { ok: true, out: "" } });
    expect(existsSync(file)).toBe(false);
    expect(logged().split("\n").filter(Boolean)).toEqual([
      `systemctl --user stop ${LABEL}.service`,
      `systemctl --user disable ${LABEL}.service`,
      "systemctl --user daemon-reload",
    ]);
  });

  it("reports a failed daemon-reload in the result, not as a throw", () => {
    const e = { ...hostEnv, RISA_HOST_AUTOSTART: "systemd" };
    writeFileSync(join(root, "fail-reload"), "");
    try {
      expect(remove(svc, { env: e })).toEqual({
        forgot: { ok: false, out: "systemctl --user daemon-reload failed: bus gone" },
      });
    } finally {
      rmSync(join(root, "fail-reload"));
    }
  });

  it("runs no reload on launchd", () => {
    const e = { ...hostEnv, RISA_HOST_AUTOSTART: "launchd" };
    const file = serviceHost(e).fileOf(LABEL);
    writeFileSync(file, "<plist/>");
    expect(remove(svc, { env: e })).toEqual({ forgot: { ok: true, out: "" } });
    expect(existsSync(file)).toBe(false);
    expect(logged()).not.toMatch(/systemctl|daemon-reload/);
    expect(logged()).toMatch(/^launchctl bootout /);
  });
});

describe("the CLIs", () => {
  const cli = (/** @type {string[]} */ args, extra = {}, input = "") =>
    spawnSync(process.execPath, [HOST, ...args], { encoding: "utf8", input, env: { ...env, ...extra } });
  beforeEach(() => {
    // Each: its name and arguments to the log, stdin to stdout, $FAIL its exit.
    for (const name of ["gh", "codex", "claude", "claude-stub"])
      stub(name, `echo "${name} $*" >> "${log}"\ncat\nexit \${FAIL:-0}`);
  });

  it("name claude, codex and gh, claude as RISA_CLAUDE_BIN gives it", () => {
    expect([CLAUDE, CODEX, GH]).toEqual(["claude", "codex", "gh"]);
    expect(claudeBin({})).toBe("claude");
    expect(claudeBin({ RISA_CLAUDE_BIN: "/x/claude-stub" })).toBe("/x/claude-stub");
    expect(claudeName({ RISA_CLAUDE_BIN: "/x/claude-stub" })).toBe("claude-stub");
    expect(claudeName({})).toBe("claude");
  });

  it("run gh for its exit and trimmed stdout, stdin given or none", () => {
    const path = process.env.PATH;
    process.env.PATH = env.PATH;
    try {
      expect(gh(["pr", "list"], { input: "  out\n" })).toEqual({ ok: true, out: "out" });
      expect(gh(["api"], { cwd: root })).toEqual({ ok: true, out: "" });
    } finally {
      process.env.PATH = path;
    }
    expect(logged()).toBe("gh pr list\ngh api\n");
  });

  it("run each from the command line with this process's stdio and exit", () => {
    const r = cli(["gh", "pr", "view", "7"], {}, "in");
    expect([r.status, r.stdout]).toEqual([0, "in"]);
    expect(cli(["codex", "review"], { FAIL: "4" }).status).toBe(4);
    expect(cli(["claude", "-p", "ok"]).status).toBe(0);
    expect(cli(["claude", "-p", "ok"], { RISA_CLAUDE_BIN: join(bin, "claude-stub") }).status).toBe(0);
    expect(logged()).toBe("gh pr view 7\ncodex review\nclaude -p ok\nclaude-stub -p ok\n");
    const missing = cli(["gh", "x"], { PATH: empty });
    expect(missing.status).toBe(127);
    expect(missing.stderr).toMatch(/^host: gh: /);
  });

  // RISA-1451: gh's event-subscriptions preview warning is dropped from its relayed stderr.
  it("tell gh's preview warning from its other lines", () => {
    expect(ghNoiseLine("Event subscriptions are in preview and may not be enabled for your account\n")).toBe(
      true,
    );
    expect(ghNoiseLine("event subscriptions are in preview")).toBe(true);
    expect(ghNoiseLine("GraphQL: Something went wrong\n")).toBe(false);
    expect(ghNoiseLine("")).toBe(false);
  });

  it("relay gh's stderr in order without the preview warning, its exit passed through", () => {
    stub(
      "gh",
      [
        `printf 'an ordinary line\\n' >&2`,
        `printf 'Event subscriptions are in preview and may not be enabled for your account\\n' >&2`,
        `printf 'out\\n'`,
        `printf 'a last line' >&2`,
        `exit \${FAIL:-0}`,
      ].join("\n"),
    );
    const r = cli(["gh", "pr", "list"], { FAIL: "3" });
    expect(r.status).toBe(3);
    expect(r.stdout).toBe("out\n");
    expect(r.stderr).toBe("an ordinary line\na last line");
    expect(cli(["gh", "pr", "list"]).status).toBe(0);
  });
});

describe("Node", () => {
  let nvm;
  beforeAll(() => {
    nvm = join(root, "nvm");
    for (const v of ["v22.1.0", "v24.2.0", "v24.10.1", "v24.9.9", "v240.0.0"])
      mkdirSync(join(nvm, "versions/node", v, "bin"), { recursive: true });
    mkdirSync(join(nvm, "versions/node", "v24.11.0"));
  });

  it("finds nvm's newest installed Node of a version", () => {
    const at = (/** @type {string} */ v) => join(nvm, "versions/node", v, "bin");
    expect(nvmNode("24", { NVM_DIR: nvm })).toBe(at("v24.10.1"));
    expect(nvmNode("v24.9", { NVM_DIR: nvm })).toBe(at("v24.9.9"));
    expect(nvmNode("22.1.0", { NVM_DIR: nvm })).toBe(at("v22.1.0"));
    expect(nvmNode("20", { NVM_DIR: nvm })).toBeNull();
    expect(nvmNode("24", { NVM_DIR: join(root, "no-nvm") })).toBeNull();
  });

  it("prints its folder from the command line, exit 1 with none", () => {
    const run = (/** @type {string[]} */ args) =>
      spawnSync(process.execPath, [HOST, "node-dir", ...args], {
        encoding: "utf8",
        env: { ...env, NVM_DIR: nvm },
      });
    expect(run(["24"]).stdout).toBe(`${join(nvm, "versions/node/v24.10.1/bin")}\n`);
    expect(run(["20"]).status).toBe(1);
    expect(run([]).status).toBe(2);
  });

  it("prints the same folder from host.mjs, which an older Node runs: no .ts import", () => {
    const finder = new URL("./host.mjs", import.meta.url).pathname;
    for (const script of [finder, HOST]) {
      const r = runGroup(process.execPath, [script, "node-dir", "24"], {
        encoding: "utf8",
        limit: 30,
        env: { ...env, NVM_DIR: nvm },
      });
      expect(r.stdout, script).toBe(`${join(nvm, "versions/node/v24.10.1/bin")}\n`);
    }
    expect(readFileSync(finder, "utf8")).not.toMatch(/(?:from|import|require)\b[\s(]*["'][^"']*\.ts["']/);
  });

  it("prints it from host.mjs on a Node with no Array.prototype.at, as Node 14 is (RISA-3936)", () => {
    const pre = join(root, "no-at.cjs");
    writeFileSync(pre, "delete Array.prototype.at;\n");
    const finder = new URL("./host.mjs", import.meta.url).pathname;
    const r = runGroup(process.execPath, ["-r", pre, finder, "node-dir", "24"], {
      encoding: "utf8",
      limit: 30,
      env: { ...env, NVM_DIR: nvm },
    });
    expect(r.stdout).toBe(`${join(nvm, "versions/node/v24.10.1/bin")}\n`);
  });
});

describe("Claude Code's files", () => {
  const HOST_CLI = (/** @type {string[]} */ args, extra = {}) =>
    spawnSync(process.execPath, [HOST, ...args], { encoding: "utf8", env: { ...env, ...extra } });
  let machine;
  beforeAll(() => {
    machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: join(root, "per-role"), claudeConfigDir: { orchestrator: "/acct/work" } },
          { path: join(root, "one"), claudeConfigDir: "/acct/one" },
        ],
      }),
    );
    for (const d of ["per-role", "one"]) mkdirSync(join(root, d));
  });

  it("chooses the folder: the variable, then the machine config's, then risa.json's, else none", () => {
    expect(claudeConfigDir({ env: { [CONFIG_DIR_VAR]: "/a" }, machine: "/b", project: "/c" })).toEqual({
      dir: "/a",
      from: CONFIG_DIR_VAR,
    });
    expect(claudeConfigDir({ env: {}, machine: "/b", project: "/c" })?.dir).toBe("/b");
    // Folders for other roles only: Claude Code's default for this one, not risa.json's.
    expect(claudeConfigDir({ env: {}, machine: null, project: "/c" })?.dir).toBeNull();
    expect(claudeConfigDir({ env: { HOME: "/h" }, project: "~/.claude-x" })?.dir).toBe("/h/.claude-x");
    expect(claudeConfigDir({ env: {}, project: "relative" })).toBeNull();
    expect(claudeConfigDir({ env: {} })).toBeNull();
    expect(() => claudeConfigDir({ env: { [CONFIG_DIR_VAR]: "rel" } })).toThrow(/absolute/);
  });

  it("takes RISA_CLAUDE_CONFIG_DIR naming Claude Code's default folder as the default: the variable unset", () => {
    const home = join(root, "home-var");
    for (const set of ["~/.claude", join(home, ".claude"), `${home}/.claude/`]) {
      const e = { HOME: home, [CONFIG_DIR_VAR]: set };
      const choice = claudeConfigDir({ env: e, machine: "/b" });
      expect(choice).toEqual({ dir: null, from: CONFIG_DIR_VAR });
      expect(claudeChoiceFor({ main: join(root, "one"), env: e })).toEqual(choice);
      expect(claudeEnv({ CLAUDE_CONFIG_DIR: "/inherited", X: "1" }, choice)).toEqual({ X: "1" });
      expect(claudeEnvPrefix(choice)).toBe("env -u CLAUDE_CONFIG_DIR ");
    }
    const other = claudeConfigDir({ env: { HOME: home, [CONFIG_DIR_VAR]: "~/.claude-work" } });
    expect(other).toEqual({ dir: join(home, ".claude-work"), from: CONFIG_DIR_VAR });
    expect(claudeEnv({}, other)).toEqual({ CLAUDE_CONFIG_DIR: join(home, ".claude-work") });
    expect(() => claudeConfigDir({ env: { HOME: home, [CONFIG_DIR_VAR]: ".claude" } })).toThrow(/absolute/);
  });

  it("reads the machine config's entry for the repo, per role", () => {
    const e = { ...env, RISA_MACHINE_CONFIG: machine };
    const at = (/** @type {string} */ repo, /** @type {string} */ role) =>
      claudeChoiceFor({ main: join(root, repo), role, env: e });
    expect(at("per-role", "orchestrator")?.dir).toBe("/acct/work");
    expect(at("per-role", "backlog")).toEqual({ dir: null, from: "the machine config" });
    expect(at("one", "backlog")?.dir).toBe("/acct/one");
    expect(at("elsewhere", "orchestrator")).toBeNull();
    expect(claudeChoiceFor({ main: join(root, "one"), env: { ...e, [CONFIG_DIR_VAR]: "/v" } })?.dir).toBe(
      "/v",
    );
  });

  it("takes the current account's folder after the repo's pin, the default folder as none", () => {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const state = join(root, "account.json");
    const accounts = join(root, "machine-accounts.json");
    const write = (/** @type {unknown[]} */ list) =>
      writeFileSync(
        accounts,
        JSON.stringify({
          repos: [
            { path: join(root, "one"), claudeConfigDir: "/acct/one" },
            { path: join(root, "per-role") },
          ],
          accounts: list,
        }),
      );
    write([
      { name: "main", dir: "~/.claude" },
      { name: "work", dir: "/acct/work2" },
    ]);
    const e = { ...env, HOME: home, RISA_MACHINE_CONFIG: accounts, RISA_ACCOUNT_STATE: state };
    const at = (/** @type {string} */ repo, extra = {}) =>
      claudeChoiceFor({ main: join(root, repo), role: "orchestrator", env: { ...e, ...extra } });
    writeFileSync(state, JSON.stringify({ account: "work" }));
    expect(at("per-role")).toEqual({ dir: "/acct/work2", from: "the current account (work)" });
    expect(at("one")?.dir).toBe("/acct/one");
    expect(at("one", { [CONFIG_DIR_VAR]: "/v" })?.dir).toBe("/v");
    expect(at("per-role", { [CONFIG_DIR_VAR]: "/v" })?.dir).toBe("/v");
    // session.sh's lines too: the host layer as the CLI loads account.ts.
    const lines = HOST_CLI(["claude-session", "prd", join(root, "per-role")], e);
    expect([lines.stderr, lines.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR=/acct/work2"]);
    // The main account, at Claude Code's default folder: the variable unset.
    writeFileSync(state, JSON.stringify({ account: "main" }));
    const main = at("per-role");
    expect(main).toEqual({ dir: null, from: "the current account (main)" });
    expect(claudeEnv({ CLAUDE_CONFIG_DIR: "/inherited" }, main)).toEqual({});
    // No accounts: today's choice.
    expect(at("elsewhere", { RISA_MACHINE_CONFIG: machine })).toBeNull();
    expect(at("per-role", { RISA_MACHINE_CONFIG: machine })?.dir).toBe("/acct/work");
    expect(at("elsewhere")?.from).toBe("the current account (main)");
    expect(accountKey("~/.claude", { HOME: home })).toBeNull();
    expect(accountKey(join(home, ".claude/"), { HOME: home })).toBeNull();
    expect(accountKey("~/.claude-work", { HOME: home })).toBe(join(home, ".claude-work"));
    expect(accountKey(null)).toBeNull();
    expect(claudeAccount({ HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude") })).toBeNull();
  });

  it("opens a headless slice on its orchestrator's account, not the current one (RISA-2733)", () => {
    const home = join(root, "home-slice");
    const personal = join(root, "claude-personal");
    const sessions = join(root, "sessions-slice");
    for (const d of [home, personal, sessions]) mkdirSync(d, { recursive: true });
    const config = join(root, "machine-slice.json");
    writeFileSync(
      config,
      JSON.stringify({
        repos: [{ path: join(root, "per-role") }],
        accounts: [
          { name: "work", dir: "~/.claude" },
          { name: "personal", dir: personal },
        ],
      }),
    );
    const state = join(root, "account-slice.json");
    writeFileSync(state, JSON.stringify({ account: "work" }));
    /** @type {Record<string, string | undefined>} */
    const e = {
      ...env,
      HOME: home,
      RISA_MACHINE_CONFIG: config,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: sessions,
    };
    for (const k of ["CLAUDE_CONFIG_DIR", CONFIG_DIR_VAR]) delete e[k];
    const launch = (/** @type {string} */ name) =>
      HOST_CLI(["claude-session", "slice", join(root, "per-role"), name], e).stdout.split("\n")[0];
    const record = (/** @type {string} */ name) => join(sessions, `${name}.json`);
    // The orchestrator runs on personal: its slice's record and launch carry that folder.
    const orchestrator = { ...e, CLAUDE_CONFIG_DIR: personal };
    expect(stampAccount(sessions, "t", 1, { continuing: false, env: orchestrator })).toEqual({
      dir: personal,
      made: true,
    });
    expect(JSON.parse(readFileSync(record("slice-t-1"), "utf8")).account).toBe("personal");
    expect(launch("slice-t-1")).toBe(`CLAUDE_CONFIG_DIR=${personal}`);
    // A --continue from a caller naming none keeps it.
    expect(stampAccount(sessions, "t", 1, { continuing: true, env: e }).dir).toBeUndefined();
    expect(launch("slice-t-1")).toBe(`CLAUDE_CONFIG_DIR=${personal}`);
    // No account on the caller: today's default, the current account (work, the variable unset).
    expect(stampAccount(sessions, "t", 2, { continuing: false, env: e })).toEqual({
      dir: undefined,
      made: false,
    });
    expect(existsSync(record("slice-t-2"))).toBe(false);
    expect(launch("slice-t-2")).toBe("CLAUDE_CONFIG_DIR");
  });

  it("takes a repo pin of Claude Code's default folder as the default: the variable unset", () => {
    const home = join(root, "home-pin");
    mkdirSync(home, { recursive: true });
    const pins = join(root, "machine-pins.json");
    writeFileSync(
      pins,
      JSON.stringify({
        repos: [
          { path: join(root, "one"), claudeConfigDir: join(home, ".claude") },
          { path: join(root, "per-role"), claudeConfigDir: { orchestrator: `${home}/.claude/` } },
          { path: join(root, "other"), claudeConfigDir: join(home, ".claude-pin") },
        ],
      }),
    );
    mkdirSync(join(root, "other"), { recursive: true });
    const e = { ...env, HOME: home, RISA_MACHINE_CONFIG: pins };
    const at = (/** @type {string} */ repo) =>
      claudeChoiceFor({ main: join(root, repo), role: "orchestrator", env: e });
    for (const repo of ["one", "per-role"]) {
      expect(at(repo)).toEqual({ dir: null, from: "the machine config" });
      expect(claudeEnv({ CLAUDE_CONFIG_DIR: join(home, ".claude"), X: "1" }, at(repo))).toEqual({ X: "1" });
    }
    expect(at("other")?.dir).toBe(join(home, ".claude-pin"));
    expect(claudeEnv({}, at("other"))).toEqual({ CLAUDE_CONFIG_DIR: join(home, ".claude-pin") });
    // session.sh's lines: the variable unset, not exported.
    const lines = HOST_CLI(["claude-session", "prd", join(root, "one")], e);
    expect([lines.stderr, lines.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR"]);
  });

  it("sets CLAUDE_CONFIG_DIR, unsets it for the default, and leaves it alone with nothing set", () => {
    const base = { CLAUDE_CONFIG_DIR: "/inherited", X: "1" };
    expect(claudeEnv(base, { dir: "/acct", from: "" })).toEqual({ CLAUDE_CONFIG_DIR: "/acct", X: "1" });
    expect(claudeEnv(base, { dir: null, from: "" })).toEqual({ X: "1" });
    expect(claudeEnv(base, null)).toEqual(base);
    expect(claudeEnvPrefix({ dir: "/my acct", from: "" })).toBe("CLAUDE_CONFIG_DIR='/my acct' ");
    expect(claudeEnvPrefix({ dir: null, from: "" })).toBe("env -u CLAUDE_CONFIG_DIR ");
    expect(claudeEnvPrefix(null)).toBe("");
  });

  it("gives every claude it starts the folder: the CLI's claude and session.sh's lines", () => {
    stub("claude-env", `echo "dir=\${CLAUDE_CONFIG_DIR-unset}" >> "${log}"`);
    const claude = { RISA_CLAUDE_BIN: join(bin, "claude-env") };
    expect(HOST_CLI(["claude", "-p"], { ...claude, [CONFIG_DIR_VAR]: "/acct" }).status).toBe(0);
    expect(HOST_CLI(["claude", "-p"], { ...claude, CLAUDE_CONFIG_DIR: "" }).status).toBe(0);
    expect(logged()).toBe("dir=/acct\ndir=\n");
    const lines = (/** @type {string} */ kind, extra = {}) =>
      HOST_CLI(["claude-session", kind, join(root, "per-role")], { RISA_MACHINE_CONFIG: machine, ...extra });
    const prd = lines("prd").stdout.split("\n");
    expect([prd[0], prd[2], prd[3]]).toEqual(["CLAUDE_CONFIG_DIR=/acct/work", "hooks", ""]);
    expect(JSON.parse(prd[1] ?? "").hooks).toEqual(
      JSON.parse(readFileSync(settingsFor("prd") ?? "", "utf8")).hooks,
    );
    expect(lines("hotfix").stdout).toBe("CLAUDE_CONFIG_DIR\n\n\n");
    const inbox = lines("inbox", { RISA_MACHINE_CONFIG: "", CLAUDE_CONFIG_DIR: empty }).stdout.split("\n");
    expect([inbox[0], inbox[2]]).toEqual(["", "hooks"]);
    expect(JSON.parse(inbox[1] ?? "").effortLevel).toBe("low");
    expect(settingsFor("plan")).toBe(settingsFor("prd"));
    expect(settingsFor("hotfix")).toBeNull();
    const bad = lines("prd", { [CONFIG_DIR_VAR]: "rel" });
    expect([bad.status, bad.stderr]).toEqual([2, expect.stringMatching(/absolute/)]);
  });

  it("says why it couldn't record a folder trusted when the project's config is at fault (RISA-2675)", () => {
    const main = join(root, "two-configs");
    mkdirSync(join(main, ".risa"), { recursive: true });
    writeFileSync(join(main, ".risa", "config.json"), "{}");
    writeFileSync(join(main, "risa.json"), "{}");
    const state = join(root, "two-configs.claude.json");
    writeFileSync(state, JSON.stringify({ userID: "u-1" }));
    expect(trustFolder(main, { main, state })).toMatch(
      new RegExp(
        `^couldn't record .*two-configs trusted in .*two-configs\\.claude\\.json: .*two project configs`,
      ),
    );
    expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ userID: "u-1" });
  });

  it("reads the transcripts and the trusted folders from the folder in use", () => {
    expect(claudeProjects({ CLAUDE_CONFIG_DIR: "/acct" })).toBe("/acct/projects");
    expect(claudeState({ CLAUDE_CONFIG_DIR: "/acct" })).toBe("/acct/.claude.json");
    expect(claudeState({ HOME: "/home/sam" })).toBe("/home/sam/.claude.json");
    expect(claudeState({ HOME: "/home/sam", CLAUDE_CONFIG_DIR: "/acct" })).toBe("/acct/.claude.json");
    expect(claudeState({ HOME: "/home/sam", RISA_CLAUDE_CONFIG: "/c.json" })).toBe("/c.json");
    expect(claudeState({})).toBe(join(homedir(), ".claude.json"));
    expect(claudeProjects({})).toMatch(/\/\.claude\/projects$/);
    const projects = claudeProjects({ CLAUDE_CONFIG_DIR: join(root, "acct") });
    mkdirSync(join(projects, "-w"), { recursive: true });
    writeFileSync(join(projects, "-w", "s.jsonl"), "{}\n");
    expect([hasConversation("/w", projects), hasConversation("/w", join(root, "other"))]).toEqual([
      true,
      false,
    ]);
    // The context watch sizes the transcript Claude Code names, so it follows the folder too.
    const transcript = join(root, "acct/projects/-w/s.jsonl");
    expect(agentTranscript({ agent_id: "a1", transcript_path: transcript })).toBe(
      join(root, "acct/projects/-w/s/subagents/agent-a1.jsonl"),
    );
  });

  it("reads Claude Code's input in one place", () => {
    const c = claudeInput(
      JSON.stringify({
        hook_event_name: "StopFailure",
        session_id: "s",
        error: "rate_limit",
        agent_id: "agent-x",
        rate_limits: { five_hour: { used_percentage: 40, resets_at: 9 } },
      }),
    );
    expect(c).toMatchObject({ event: "StopFailure", sessionId: "s", error: "rate_limit", agent: "x" });
    expect(c?.windows.fiveHour).toMatchObject({ percent: 40, resetsAt: 9 });
    expect([claudeInput("nope"), claudeInput("[]")]).toEqual([null, null]);
  });

  it("keeps each account's usage apart; with no folder set, one usage as before", () => {
    const usage = join(root, "usage");
    const now = Date.parse("2026-11-26T12:00:00Z");
    const input = (/** @type {number} */ p) =>
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: p, resets_at: now / 1000 + 3600 } } });
    const at = (/** @type {Record<string, string>} */ e) => ({ RISA_USAGE_DIR: usage, ...e });
    runStatusLine(input(90), at({ RISA_SESSION_NAME: "prd-w", CLAUDE_CONFIG_DIR: "/acct/work" }), now);
    runStatusLine(input(20), at({ RISA_SESSION_NAME: "backlog" }), now);
    expect(claudeAccount({ CLAUDE_CONFIG_DIR: "/acct/work" })).toBe("/acct/work");
    expect(claudeAccount({})).toBeNull();
    const pct = (/** @type {Record<string, string>} */ e) =>
      readUsage(usage, { now, env: at(e) }).fiveHour?.percent;
    expect(pct({ CLAUDE_CONFIG_DIR: "/acct/work" })).toBe(90);
    expect(pct({})).toBe(20);
    expect(readUsage(usage, { now, env: at({}), account: "/acct/work" }).fiveHour?.percent).toBe(90);
  });
});

describe("Claude Code's unused load (RISA-1323)", () => {
  const HOST_CLI = (/** @type {string[]} */ args, extra = {}) =>
    spawnSync(process.execPath, [HOST, ...args], { encoding: "utf8", env: { ...env, ...extra } });
  /** The account's folder: a plugin it turns on, one it doesn't, its own skill and a synced one. */
  let home;
  beforeAll(() => {
    home = join(root, "acct-load");
    mkdirSync(join(home, "skills", "own-skill"), { recursive: true });
    writeFileSync(join(home, "skills", "own-skill", "SKILL.md"), "---\nname: own-skill\n---\n");
    mkdirSync(join(home, "skills", "synced", "bucket"), { recursive: true });
    writeFileSync(
      join(home, "skills", "synced", "bucket", "manifest.json"),
      JSON.stringify({ skills: [{ name: "docx" }, { name: "pdf" }] }),
    );
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ enabledPlugins: { "lint@tools": true, "off@tools": false } }),
    );
  });
  const ROLES = ["orchestrator", "planner", "slice", "side", "backlog", "inbox", "tender"];
  const at = (/** @type {string} */ role, keep = /** @type {string[] | undefined} */ (undefined)) =>
    dropsFor(role, { env: { CLAUDE_CONFIG_DIR: home }, keep });

  it("reads what the account's folder brings every session", () => {
    expect(accountLoad(home)).toEqual({ plugins: ["lint@tools"], skills: ["docx", "own-skill", "pdf"] });
    expect(accountLoad(join(root, "no-such-folder"))).toEqual({ plugins: [], skills: [] });
  });

  it("drops the claude.ai connectors, the plugins and the skills for every managed role", () => {
    for (const role of ROLES) {
      const s = at(role);
      expect(s?.disableClaudeAiConnectors, role).toBe(true);
      expect(s?.env).toEqual({
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        CLAUDE_CODE_DISABLE_ARTIFACT: "1",
        CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
      });
      expect(s?.enabledPlugins).toEqual({
        "cc-plugin-easel@builtin": false,
        "cc-plugin-plugin-authoring@builtin": false,
        "cc-plugin-mermaid@builtin": false,
        "lint@tools": false,
      });
      expect(s?.disableBundledSkills).toBe(true);
      expect(s?.skillOverrides).toEqual({ docx: "off", "own-skill": "off", pdf: "off" });
    }
    // The user's own sessions drop nothing.
    for (const role of ["hotfix", "recovery"]) expect(at(role)).toBeNull();
  });

  it("brings one back with a keep, and keeps the project's own MCP servers", () => {
    const kept = at("orchestrator", ["plugins"]);
    expect(kept?.enabledPlugins).toBeUndefined();
    expect(kept?.disableClaudeAiConnectors).toBe(true);
    expect(at("backlog", ["connectors", "skills"])).toEqual({ enabledPlugins: expect.any(Object), env: {} });
    expect(at("inbox", [...SESSION_DROPS])).toBeNull();
    // No MCP setting at all: .mcp.json's servers load as before; the built-in tools stay.
    for (const role of ROLES) {
      const keys = Object.keys(at(role) ?? {});
      expect(
        keys.filter((k) => /mcp|tools|permissions/i.test(k)),
        role,
      ).toEqual([]);
    }
  });

  it("carries the drops on each launch: session.sh's settings, headless's and the tender's print run", () => {
    const cfg = join(root, "keep-config.json");
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      cfg,
      JSON.stringify({ ...raw, roles: { ...raw.roles, planner: { session: { keep: ["skills"] } } } }),
    );
    const lines = (/** @type {string} */ kind, /** @type {string[]} */ rest = []) => {
      const r = HOST_CLI(["claude-session", kind, root, ...rest], {
        RISA_MACHINE_CONFIG: "",
        RISA_CLAUDE_CONFIG_DIR: home,
        RISA_CONFIG: cfg,
      });
      expect(r.stderr).toBe("");
      return r.stdout.split("\n");
    };
    for (const kind of ["prd", "plan", "slice", "side", "backlog", "inbox"]) {
      const [, settings, hooks] = lines(kind);
      const s = JSON.parse(settings ?? "");
      expect(s.disableClaudeAiConnectors, kind).toBe(true);
      expect(s.enabledPlugins["cc-plugin-easel@builtin"], kind).toBe(false);
      // risa.json's keep brings the planner's skills back.
      expect(s.disableBundledSkills, kind).toBe(kind === "plan" ? undefined : true);
      expect(hooks, kind).toBe(["slice", "side"].includes(kind) ? "" : "hooks");
    }
    // The tender goes as the kind backlog, by its name.
    expect(JSON.parse(lines("backlog", ["tender"])[1] ?? "").disableBundledSkills).toBe(true);
    expect(lines("hotfix")).toEqual([`CLAUDE_CONFIG_DIR=${home}`, "", "", ""]);
    // Headless: the kind's settings with the drops over them, the env blocks merged.
    const merged = withSettings({ env: { RISA_X: "1" }, hooks: { Stop: [] } }, at("slice"));
    expect(merged?.env).toMatchObject({ RISA_X: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
    expect(merged?.hooks).toEqual({ Stop: [] });
    // The tender's print run (fleet-brief.ts): its settings after the flags it had.
    const args = writerArgs({ CLAUDE_CONFIG_DIR: home, RISA_CONFIG: cfg });
    expect(args.slice(0, 7)).toEqual([
      "-p",
      "--model",
      MODEL,
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ]);
    expect(args[7]).toBe("--settings");
    expect(JSON.parse(args[8] ?? "").disableClaudeAiConnectors).toBe(true);
  });
});

describe("the memory reader's answer (RISA-3626)", () => {
  it("an exit 2 after a warning is a quiet 'not retired'; an exit 3 or an uncaught throw is a failure, said in one line each", () => {
    const dir = join(root, "memory-readers");
    mkdirSync(dir, { recursive: true });
    const reader = (/** @type {string} */ name, /** @type {string} */ body) => {
      writeFileSync(join(dir, name), body);
      return join(dir, name);
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const warned = reader("warned.mjs", "console.error('config: could not tell');\nprocess.exit(2);\n");
      expect(memoryOff(dir, env, { script: warned })).toBe(false);
      expect(said).not.toHaveBeenCalled();
      const crashed = reader("crashed.mjs", "console.error('memory-retired: boom');\nprocess.exit(3);\n");
      expect(memoryOff(dir, env, { script: crashed })).toBe(false);
      const threw = reader("threw.mjs", "throw new Error('a transitive import failed');\n");
      expect(memoryOff(dir, env, { script: threw })).toBe(false);
      expect(
        said.mock.calls.map((c) => ["crashed.mjs", "threw.mjs"].find((n) => String(c[0]).includes(n))),
      ).toEqual(["crashed.mjs", "threw.mjs"]);
    } finally {
      said.mockRestore();
    }
  });
});
