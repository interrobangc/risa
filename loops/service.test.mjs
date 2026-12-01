// The service runner (service.mjs, host.mjs serviceHost, service-run.sh) against a stub
// launchctl or systemctl that logs each call, a temp HOME, LaunchAgents, services and
// systemd folders, a stub Node 24 and stub tools, and a temp git repo as the main
// checkout: nothing here touches the real ~/Library, ~/.risa, launchd or systemd.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { serviceHost } from "./host.mjs";
import { restart, servicePath, stop, unitFor } from "./service.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const LABEL = "com.example.service-web";
const domain = `gui/${process.getuid?.() ?? 0}`;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let calls;
/** @type {NodeJS.ProcessEnv} */ let env;

const stub = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ body) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
const logged = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);
const svc = (/** @type {Record<string, unknown>} */ extra = {}) => ({
  name: "web",
  label: LABEL,
  command: "pnpm dev",
  health: null,
  needs: [],
  port: 5175,
  serve: [],
  atLogin: false,
  main,
  ...extra,
});

beforeEach(() => {
  root = testTempDir("service-test-");
  main = join(root, "main");
  mkdirSync(main);
  calls = join(root, "calls.log");
  const loaded = join(root, "loaded");
  // launchctl: logs each call; `print` answers (with a pid) while bootstrapped.
  stub(
    join(root, "sbin"),
    "launchctl",
    `echo "launchctl $*" >> "${calls}"
case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "${loaded}" ;;
  bootout) [ -f "${loaded}" ] || exit 3; rm -f "${loaded}" ;;
  print) [ -f "${loaded}" ] || exit 113; printf '%s\\n' "$2 = {" "	state = running" "	pid = 4242" "}" ;;
esac`,
  );
  // systemctl: logs each call; is-active and MainPID answer while started.
  stub(
    join(root, "sbin"),
    "systemctl",
    `echo "systemctl $*" >> "${calls}"
case $2 in
  start|enable) touch "${loaded}" ;;
  stop) rm -f "${loaded}" ;;
  is-active) [ -f "${loaded}" ] ;;
  show) if [ -f "${loaded}" ]; then echo 4343; else echo 0; fi ;;
esac`,
  );
  const tools = join(root, "tools");
  for (const t of ["docker", "gh", "git", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
  stub(join(root, "node24"), "node", "echo v24.9.0");
  mkdirSync(join(root, "iTerm.app"));
  env = {
    ...process.env,
    HOME: join(root, "home"),
    PATH: `${tools}:/usr/bin:/bin`,
    RISA_HOST_AUTOSTART: "launchd",
    RISA_HOST_TABS: "iterm",
    RISA_ITERM_APP: join(root, "iTerm.app"),
    RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_SYSTEMD_USER_DIR: join(root, "systemd"),
    RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
    RISA_NODE_BIN: join(root, "node24/node"),
  };
});
const systemdEnv = () => ({ ...env, RISA_HOST_AUTOSTART: "systemd" });

describe("unitFor", () => {
  it("gives a plist that keeps the wrapper alive with PORT and the watchdog's PATH", () => {
    const path = servicePath(env);
    expect(path.startsWith(`${join(root, "node24")}:`)).toBe(true);
    expect(path.split(":")).toContain(join(root, "tools"));
    const text = unitFor(svc({ needs: ["docker info", "a & b"] }), { root: "/opt/risa", path });
    expect(text).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/);
    expect(text).toMatch(new RegExp(`<key>WorkingDirectory</key>\\s*<string>${main}</string>`));
    expect(text).toMatch(/<key>PORT<\/key>\s*<string>5175<\/string>/);
    expect(text).toMatch(/<key>RISA_SERVICE<\/key>\s*<string>web<\/string>/);
    expect(/<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]).toBe(path);
    const array = /<array>([^]*)<\/array>/.exec(text)?.[1] ?? "";
    const args = [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
    expect(args).toEqual([
      "/bin/bash",
      "/opt/risa/loops/service-run.sh",
      main,
      "web",
      "--need",
      "docker info",
      "--need",
      "a &amp; b",
      "--",
      "pnpm dev",
    ]);
  });

  it("gives a systemd unit that restarts always, with the same PATH", () => {
    const path = servicePath(env);
    const text = unitFor(svc({ needs: ["test -f $HOME/x"] }), { root: "/opt/risa", path, kind: "systemd" });
    const lines = text.split("\n");
    for (const line of [
      "Type=simple",
      "Restart=always",
      "RestartSec=10",
      `WorkingDirectory=${main}`,
      `Environment="PATH=${path}"`,
      'Environment="PORT=5175"',
      'Environment="RISA_SERVICE=web"',
      `ExecStart="/bin/bash" "/opt/risa/loops/service-run.sh" "${main}" "web" "--need" "test -f $$HOME/x" "--" "pnpm dev"`,
    ])
      expect(lines).toContain(line);
  });
});

describe("unitFor with the service's env", () => {
  const env1 = { ORIGIN: "https://a.example", NOTE: 'say "hi" there' };

  it("puts the env lines in the plist's EnvironmentVariables beside PORT and RISA_SERVICE, escaped", () => {
    const text = unitFor(svc({ env: env1 }), { root: "/opt/risa", path: "/bin" });
    const vars = /<key>EnvironmentVariables<\/key>\s*<dict>([^]*?)<\/dict>/.exec(text)?.[1] ?? "";
    const keys = [...vars.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(keys).toEqual([
      ["PATH", "/bin"],
      ["PORT", "5175"],
      ["RISA_SERVICE", "web"],
      ["ORIGIN", "https://a.example"],
      ["NOTE", "say &quot;hi&quot; there"],
    ]);
  });

  it("puts them in the systemd Environment= lines, escaped", () => {
    const text = unitFor(svc({ env: { ...env1, PCT: "50% \\ off" } }), {
      root: "/opt/risa",
      path: "/bin",
      kind: "systemd",
    });
    const lines = text.split("\n").filter((l) => l.startsWith("Environment="));
    expect(lines).toEqual([
      'Environment="PATH=/bin"',
      'Environment="PORT=5175"',
      'Environment="RISA_SERVICE=web"',
      'Environment="ORIGIN=https://a.example"',
      'Environment="NOTE=say \\"hi\\" there"',
      'Environment="PCT=50%% \\\\ off"',
    ]);
  });
});

describe("servicePath", () => {
  it("carries the folder of the risa link on PATH once, after Node's, when no other tool is there", () => {
    stub(join(root, "release", "bin"), "risa", "exit 0");
    const local = join(root, "local-bin");
    mkdirSync(local);
    symlinkSync(join(root, "release", "bin", "risa"), join(local, "risa"));
    const e = { ...env, PATH: `${local}:${env.PATH}` };
    const path = servicePath(e);
    const dirs = path.split(":");
    expect(dirs.filter((d) => d === local)).toEqual([local]);
    expect(dirs.slice(0, 2)).toEqual([join(root, "node24"), local]);
    const { file } = restart(svc(), { env: e });
    expect(/<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(readFileSync(file, "utf8"))?.[1]).toBe(path);
  });

  it("names a folder risa shares with the tools once", () => {
    stub(join(root, "tools"), "risa", "exit 0");
    const dirs = servicePath(env).split(":");
    expect(dirs.filter((d) => d === join(root, "tools"))).toHaveLength(1);
  });
});

describe("restart and stop on launchd", () => {
  it("writes under the services folder without atLogin, and under LaunchAgents with it", () => {
    const { file } = restart(svc(), { env });
    expect(file).toBe(join(root, "services", `${LABEL}.plist`));
    expect(readFileSync(file, "utf8")).toContain("<key>KeepAlive</key>");
    expect(existsSync(join(root, "LaunchAgents", `${LABEL}.plist`))).toBe(false);
    const again = restart(svc({ atLogin: true }), { env });
    expect(again.file).toBe(join(root, "LaunchAgents", `${LABEL}.plist`));
    expect(existsSync(again.file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${again.file}.tmp`)).toBe(false);
  });

  it("boots a loaded service out, then bootstraps it, and stop boots it out", () => {
    restart(svc(), { env });
    const file = join(root, "services", `${LABEL}.plist`);
    expect(logged()).toEqual([`launchctl print ${domain}/${LABEL}`, `launchctl bootstrap ${domain} ${file}`]);
    expect(serviceHost(env).pidOf(LABEL)).toBe(4242);
    writeFileSync(calls, "");
    restart(svc(), { env });
    expect(logged()).toEqual([
      `launchctl print ${domain}/${LABEL}`,
      `launchctl bootout ${domain}/${LABEL}`,
      `launchctl bootstrap ${domain} ${file}`,
    ]);
    writeFileSync(calls, "");
    stop(svc(), { env });
    expect(logged()).toEqual([`launchctl bootout ${domain}/${LABEL}`]);
    expect(serviceHost(env).pidOf(LABEL)).toBe(null);
  });

  it("clears starts and backoffUntil from the state file, keeping its other fields", () => {
    const dir = join(main, ".loops", ".services");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "web.json");
    writeFileSync(
      file,
      JSON.stringify({ sha: "abc123", startedAt: "2026-01-01T00:00:00Z", starts: [1, 2], backoffUntil: 9 }),
    );
    restart(svc(), { env });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      sha: "abc123",
      startedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("leaves a missing or unreadable state file alone", () => {
    restart(svc(), { env });
    const dir = join(main, ".loops", ".services");
    expect(existsSync(join(dir, "web.json"))).toBe(false);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "web.json"), "not json");
    restart(svc(), { env });
    expect(readFileSync(join(dir, "web.json"), "utf8")).toBe("not json");
  });

  it("keeps the start history when a need fails", () => {
    const dir = join(main, ".loops", ".services");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "web.json"), JSON.stringify({ sha: "abc", starts: [1] }));
    expect(() => restart(svc({ needs: ["exit 3"] }), { env })).toThrow(/need failed/);
    expect(JSON.parse(readFileSync(join(dir, "web.json"), "utf8"))).toEqual({ sha: "abc", starts: [1] });
  });

  it("refuses on a failing need, naming it, and writes no unit", () => {
    expect(() => restart(svc({ needs: ["true", "exit 3"] }), { env })).toThrow(/need failed: exit 3/);
    expect(existsSync(join(root, "services"))).toBe(false);
    expect(logged()).toEqual([]);
  });

  it("refuses under a test without the services folder", () => {
    expect(() => serviceHost({ ...env, VITEST: "true", RISA_SERVICES_DIR: "" })).toThrow(
      /a test must set RISA_SERVICES_DIR/,
    );
  });
});

describe("restart and stop on systemd", () => {
  it("writes to the user unit folder either way, starting it, or enabling it at login", () => {
    const e = systemdEnv();
    const file = join(root, "systemd", `${LABEL}.service`);
    expect(restart(svc(), { env: e }).file).toBe(file);
    expect(readFileSync(file, "utf8")).toContain("Restart=always");
    expect(logged()).toEqual([
      `systemctl --user is-active ${LABEL}.service`,
      "systemctl --user daemon-reload",
      `systemctl --user start ${LABEL}.service`,
    ]);
    expect(serviceHost(e).pidOf(LABEL)).toBe(4343);
    writeFileSync(calls, "");
    expect(restart(svc({ atLogin: true }), { env: e }).file).toBe(file);
    expect(logged()).toEqual([
      `systemctl --user is-active ${LABEL}.service`,
      `systemctl --user stop ${LABEL}.service`,
      `systemctl --user disable ${LABEL}.service`,
      "systemctl --user daemon-reload",
      `systemctl --user enable --now ${LABEL}.service`,
    ]);
    writeFileSync(calls, "");
    stop(svc(), { env: e });
    expect(logged()).toEqual([
      `systemctl --user stop ${LABEL}.service`,
      `systemctl --user disable ${LABEL}.service`,
    ]);
    expect(serviceHost(e).pidOf(LABEL)).toBe(null);
  });
});

describe("service-run.sh", () => {
  const RUN = join(HERE, "service-run.sh");
  const dir = () => join(main, ".loops", ".services");
  const state = () => JSON.parse(readFileSync(join(dir(), "web.json"), "utf8"));
  const run = (/** @type {string[]} */ args) =>
    runGroup("bash", [RUN, main, "web", ...args], {
      cwd: main,
      encoding: "utf8",
      limit: 30,
      env: { ...process.env, PORT: "5175", RISA_SERVICE: "web" },
    });
  beforeEach(() => {
    const git = (/** @type {string[]} */ a) =>
      spawnSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
    git(["init", "-q"]);
    git(["commit", "-q", "--allow-empty", "-m", "first"]);
  });

  it("with a passing need writes startedAt and sha, then execs the command with PORT", () => {
    const out = join(root, "port");
    const r = run(["--need", "true", "--", `echo "$PORT $RISA_SERVICE" > "${out}"`]);
    expect(r.status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("5175 web\n");
    const head = spawnSync("git", ["-C", main, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    const s = state();
    expect(s.sha).toBe(head);
    expect(Number.isNaN(Date.parse(s.startedAt))).toBe(false);
    expect(s.waitingOn).toBeUndefined();
    expect(readFileSync(join(dir(), "web.log"), "utf8")).toContain("service-run: web starts at");
  });

  it("with a failing need writes waitingOn, exits 1 and never runs the command", () => {
    const out = join(root, "ran");
    const r = run(["--need", "true", "--need", 'test -f "no such"', "--", `touch "${out}"`]);
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
    const s = state();
    expect(s.waitingOn).toBe('test -f "no such"');
    expect(Number.isNaN(Date.parse(s.at))).toBe(false);
    expect(s.startedAt).toBeUndefined();
  });

  it("moves a log over 5 MB to <name>.log.1", () => {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(join(dir(), "web.log"), Buffer.alloc(6 * 1024 * 1024, "x"));
    expect(run(["--", "echo hello"]).status).toBe(0);
    expect(statSync(join(dir(), "web.log.1")).size).toBe(6 * 1024 * 1024);
    const log = readFileSync(join(dir(), "web.log"), "utf8");
    expect(log).toContain("hello");
    expect(log.length).toBeLessThan(1024);
  });
});
