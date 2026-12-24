// The host layer (host.ts): notifications, launchd and the CLIs, each
// against a stub osascript, notify-send, launchctl or gh that records its
// arguments (never the real ones), and Node in a made-up nvm folder.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  gh,
  ghNoiseLine,
  hostTools,
  bootstrapBusy,
  launchd,
  notify,
  nvmNode,
  onPath,
  serviceHost,
} from "./host.ts";
import { remove } from "../jobs/service.ts";

const HOST = new URL("./host.ts", import.meta.url).pathname;

let root, bin, empty, log, env;
const stub = (/** @type {string} */ name, /** @type {string} */ body) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const logged = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

beforeAll(() => {
  root = tempDir("host-test-");
  bin = join(root, "bin");
  empty = join(root, "empty");
  mkdirSync(empty);
  mkdirSync(bin);
  log = join(root, "calls");
});
afterAll(() => removeTemp(root));
beforeEach(() => {
  rmSync(log, { force: true });
  // osascript: each argument on a line, then the script from stdin; $FAIL is its exit.
  stub("osascript", `printf '%s\\n' "$@" >> "${log}"\ncat >> "${log}"\nexit \${FAIL:-0}`);
  env = { ...process.env, PATH: `${bin}:/usr/bin:/bin` };
});

describe("hostTools", () => {
  it("names osascript when it is on the PATH, else nothing", () => {
    expect(onPath("osascript", env)).toBe(join(bin, "osascript"));
    expect(hostTools(env)).toEqual(["osascript"]);
    expect(hostTools({ ...env, PATH: empty })).toEqual([]);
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
    // Its name and arguments to the log, stdin to stdout, $FAIL its exit.
    stub("gh", `echo "gh $*" >> "${log}"\ncat\nexit \${FAIL:-0}`);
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

  it("bound gh at two minutes unless told otherwise, a caller's undefined limit too", () => {
    const limits = [];
    const run = (_args, { timeout }) => (limits.push(timeout), { code: 0, out: "", err: "" });
    for (const opts of [undefined, { timeout: undefined }, { timeout: 5 }]) gh(["api"], opts, run);
    expect(limits).toEqual([120_000, 120_000, 5]);
  });

  it("run gh from the command line with this process's stdio and exit", () => {
    const r = cli(["gh", "pr", "view", "7"], {}, "in");
    expect([r.status, r.stdout]).toEqual([0, "in"]);
    expect(cli(["gh", "x"], { FAIL: "4" }).status).toBe(4);
    expect(logged()).toBe("gh pr view 7\ngh x\n");
    // The agent programs are providers' to run.
    expect(cli(["claude", "-p", "ok"]).status).toBe(2);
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
