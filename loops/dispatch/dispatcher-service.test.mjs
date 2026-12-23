// dispatch/dispatcher-service.ts with a stub launchctl or systemctl and temp unit
// folders: nothing here touches the real launchd or systemd.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  everyOf,
  installed,
  label,
  loaded,
  reload,
  remove,
  render,
  statusLines,
  write,
} from "./dispatcher-service.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const stub = (dir, name, body) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
/** The strings after a plist key's name, as the plist lists them. */
const strings = (text, key) => {
  const m = new RegExp(String.raw`<key>${key}</key>\s*<array>([\s\S]*?)</array>`).exec(text);
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((x) => x[1]);
};
const stringOf = (text, key) =>
  new RegExp(String.raw`<key>${key}</key>\s*<string>([^<]*)</string>`).exec(text)?.[1];

describe("everyOf", () => {
  it("reads v0.45.0's own lines, launchd's and systemd's", () => {
    const words = ["dispatch", "--every", "90", "--service"].map((w) => `    <string>${w}</string>`);
    expect(everyOf(words.join("\n"))).toBe(90);
    expect(everyOf('ExecStart="/opt/risa/bin/risa" dispatch --every 45 --service')).toBe(45);
    expect(everyOf('ExecStart="/opt/risa/bin/risa" dispatch --service')).toBeNull();
  });
});

describe("render", () => {
  const o = { main: "/home/x/repo", path: "/n/bin:/usr/bin", tool: "/opt/risa/loops", every: 60 };
  it("launchd: keeps the dispatcher alive after a failure, throttled, in a login session", () => {
    const text = render("launchd", o, "com.t.dispatcher");
    expect(strings(text, "ProgramArguments")).toEqual([
      "/opt/risa/bin/risa",
      "dispatch",
      "--every",
      "60",
      "--service",
    ]);
    expect(stringOf(text, "WorkingDirectory")).toBe("/home/x/repo");
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(text).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>30<\/integer>/);
    expect(stringOf(text, "LimitLoadToSessionType")).toBe("Aqua");
    // Background would hold the claude daemon and every session under it at priority 4 (RISA-4891)
    expect(stringOf(text, "ProcessType")).toBe("Standard");
    expect(stringOf(text, "StandardOutPath")).toBe("/home/x/repo/.loops/.dispatch.log");
    expect(stringOf(text, "StandardErrorPath")).toBe("/home/x/repo/.loops/.dispatch.log");
    expect(everyOf(text)).toBe(60);
  });
  it("systemd: restarts on failure, keeping its children", () => {
    const l = render("systemd", o, "com.t.dispatcher").split("\n");
    for (const line of [
      "WorkingDirectory=/home/x/repo",
      "Environment=PATH=/n/bin:/usr/bin",
      'ExecStart="/opt/risa/bin/risa" dispatch --every 60 --service',
      "Restart=on-failure",
      "RestartSec=30",
      "KillMode=process",
      "StandardOutput=append:/home/x/repo/.loops/.dispatch.log",
      "WantedBy=default.target",
    ])
      expect(l).toContain(line);
    expect(everyOf(l.join("\n"))).toBe(60);
  });
});

describe.each(["launchd", "systemd"])("the %s unit", (kind) => {
  let root, main, calls, flag, env;
  const names = () => lines(calls).map((l) => l.replace(/ gui\/\d+\S*| gui\/\d+/, ""));
  beforeAll(() => {
    root = tempDir("dispatcher-service-test-");
    main = join(root, "main");
    mkdirSync(join(main, ".loops"), { recursive: true });
    calls = join(root, "calls.log");
    flag = join(root, "loaded");
    const tools = join(root, "tools");
    for (const t of ["docker", "gh", "git", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
    stub(join(root, "node24"), "node", "echo v24.9.0");
    const common = {
      ...process.env,
      HOME: join(root, "home"),
      PATH: `${tools}:/usr/bin:/bin`,
      RISA_HOST_AUTOSTART: kind,
      RISA_NODE_BIN: join(root, "node24/node"),
    };
    if (kind === "launchd") {
      stub(
        join(root, "sbin"),
        "launchctl",
        `echo "$*" >> "${calls}"
case $1 in
  bootstrap) touch "${flag}" ;;
  bootout) [ -f "${flag}" ] || exit 3; rm -f "${flag}" ;;
  print) [ -f "${flag}" ] && echo "    pid = 4242" ;;
esac`,
      );
      env = {
        ...common,
        RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
        RISA_SERVICES_DIR: join(root, "services"),
        RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
        RISA_ITERM_APP: join(root, "iTerm.app"),
        RISA_HOST_TABS: "iterm",
      };
    } else {
      stub(
        join(root, "sbin"),
        "systemctl",
        `echo "$*" >> "${calls}"
case $2 in
  enable) touch "${flag}" ;;
  stop) rm -f "${flag}" ;;
  is-active) [ -f "${flag}" ] ;;
  show) echo 4242 ;;
esac`,
      );
      env = {
        ...common,
        RISA_SYSTEMD_USER_DIR: join(root, "systemd", "user"),
        RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
      };
    }
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => rmSync(calls, { force: true }));

  it("write writes the file and calls nothing; the same text again is unchanged", () => {
    expect(installed(env)).toBe(false);
    const r = write(main, { every: 60 }, env);
    expect(r.changed).toBe(true);
    expect(installed(env)).toBe(true);
    expect(everyOf(readFileSync(r.file, "utf8"))).toBe(60);
    expect(names()).toEqual([]);
    expect(write(main, { every: 60 }, env).changed).toBe(false);
    expect(write(main, { every: 90 }, env).changed).toBe(true);
    expect(names()).toEqual([]);
  });
  it("reload on an unloaded unit only loads it", () => {
    reload(env);
    const l = names();
    expect(l.some((c) => /^(bootout|stop)/.test(c))).toBe(false);
    expect(l.some((c) => (kind === "launchd" ? /^bootstrap/ : /^--user enable --now/).test(c))).toBe(true);
    expect(loaded(env)).toBe(true);
  });
  it("reload on a loaded unit unloads it, then loads", () => {
    rmSync(calls, { force: true });
    reload(env);
    const l = names();
    const [out, inn] =
      kind === "launchd"
        ? [l.findIndex((c) => /^bootout/.test(c)), l.findIndex((c) => /^bootstrap/.test(c))]
        : [l.findIndex((c) => /^--user stop/.test(c)), l.findIndex((c) => /^--user enable --now/.test(c))];
    expect(out).toBeGreaterThanOrEqual(0);
    expect(inn).toBeGreaterThan(out);
  });
  it("statusLines names the pid and the every read back", () => {
    const text = statusLines(env).join("\n");
    expect(text).toContain("installed");
    expect(text).toContain("pid: 4242");
    expect(text).toContain("every: 90s");
  });
  it("remove unloads and deletes", () => {
    expect(remove(env)).toBe(true);
    expect(names().some((c) => (kind === "launchd" ? /^bootout/ : /^--user stop/).test(c))).toBe(true);
    expect(installed(env)).toBe(false);
    expect(loaded(env)).toBe(false);
    expect(statusLines(env)[0]).toContain("not installed");
    expect(label()).toMatch(/^com\..+\.dispatcher$/);
  });
});
