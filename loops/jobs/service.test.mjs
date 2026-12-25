// The service runner (jobs/service.ts, host.ts serviceHost, service-run.sh) against a stub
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
import { Worker } from "node:worker_threads";
import { beforeEach, describe, expect, it } from "vitest";
import { serviceHost } from "../config/host.ts";
import { copyOf } from "./service-config.ts";
import { ROOT, remove, restart, servicePath, stop, unitDrift, unitFor } from "./service.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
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
    RISA_SERVICE_PORT_WAIT_MS: "0",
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
      "/opt/risa/loops/jobs/service-run.sh",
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
      `ExecStart="/bin/bash" "/opt/risa/loops/jobs/service-run.sh" "${main}" "web" "--need" "test -f $$HOME/x" "--" "pnpm dev"`,
    ])
      expect(lines).toContain(line);
  });
});

describe("unitDrift", () => {
  for (const kind of /** @type {const} */ (["launchd", "systemd"]))
    it(`on ${kind}: null for the unit it wrote, else the old directory or the missing runner`, () => {
      const odd = svc({ needs: ['a & "b" $x %y'], main: join(root, 'my $ "main" & 100%') });
      const text = unitFor(odd, { root: ROOT, path: "/bin", kind });
      expect(unitDrift(odd, text)).toBeNull();
      expect(unitDrift({ ...odd, main: join(root, "moved") }, text)).toContain(odd.main);
      const gone = join(root, "no-release");
      expect(unitDrift(odd, unitFor(odd, { root: gone, path: "/bin", kind }))).toContain(
        join(gone, "loops", "jobs", "service-run.sh"),
      );
    });

  it("run from an installed release, names a unit running another installed release's runner (RISA-3551)", () => {
    const home = join(root, "home");
    const release = (/** @type {string} */ v, /** @type {string[]} */ ...folder) => {
      const dir = join(home, ".risa", "releases", v);
      mkdirSync(join(dir, "loops", ...folder), { recursive: true });
      writeFileSync(join(dir, "loops", ...folder, "service-run.sh"), "");
      return dir;
    };
    // The older one keeps its runner where releases up to v0.34 do.
    const old = release("v0.5.0");
    const pinned = release("v0.6.0", "jobs");
    const e = { HOME: home };
    for (const kind of /** @type {const} */ (["launchd", "systemd"])) {
      const text = unitFor(svc(), { root: old, path: "/bin", kind });
      expect(unitDrift(svc(), text, { root: pinned, env: e })).toBe("it runs v0.5.0's runner, not v0.6.0's");
      expect(unitDrift(svc(), text, { root: old, env: e })).toBeNull();
      // From a checkout, another release's runner still fits.
      expect(unitDrift(svc(), text, { root: ROOT, env: e })).toBeNull();
    }
  });

  it("compares the unit's directory by real path: a symlink to the checkout fits (RISA-2386)", () => {
    const link = join(root, "link");
    symlinkSync(main, link);
    const other = join(root, "other");
    mkdirSync(other);
    for (const kind of /** @type {const} */ (["launchd", "systemd"])) {
      const at = (/** @type {string} */ dir) =>
        unitFor(svc({ main: dir }), { root: ROOT, path: "/bin", kind });
      expect(unitDrift(svc({ main }), at(link))).toBeNull();
      expect(unitDrift(svc({ main: link }), at(main))).toBeNull();
      expect(unitDrift(svc({ main }), at(other))).toContain(other);
      expect(unitDrift(svc({ main }), at(join(root, "gone")))).toContain(join(root, "gone"));
    }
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
  it("carries the folder of the risa link on PATH once, after Node's, when no other tool is there", async () => {
    stub(join(root, "release", "bin"), "risa", "exit 0");
    const local = join(root, "local-bin");
    mkdirSync(local);
    symlinkSync(join(root, "release", "bin", "risa"), join(local, "risa"));
    const e = { ...env, PATH: `${local}:${env.PATH}` };
    const path = servicePath(e);
    const dirs = path.split(":");
    expect(dirs.filter((d) => d === local)).toEqual([local]);
    expect(dirs.slice(0, 2)).toEqual([join(root, "node24"), local]);
    const { file } = await restart(svc(), { env: e });
    expect(/<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(readFileSync(file, "utf8"))?.[1]).toBe(path);
  });

  it("names a folder risa shares with the tools once", () => {
    stub(join(root, "tools"), "risa", "exit 0");
    const dirs = servicePath(env).split(":");
    expect(dirs.filter((d) => d === join(root, "tools"))).toHaveLength(1);
  });
});

describe("restart and stop on launchd", () => {
  it("writes under the services folder without atLogin, and under LaunchAgents with it", async () => {
    const { file } = await restart(svc(), { env });
    expect(file).toBe(join(root, "services", `${LABEL}.plist`));
    expect(readFileSync(file, "utf8")).toContain("<key>KeepAlive</key>");
    expect(existsSync(join(root, "LaunchAgents", `${LABEL}.plist`))).toBe(false);
    const again = await restart(svc({ atLogin: true }), { env });
    expect(again.file).toBe(join(root, "LaunchAgents", `${LABEL}.plist`));
    expect(existsSync(again.file)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${again.file}.tmp`)).toBe(false);
  });

  it("boots a loaded service out, then bootstraps it, and stop boots it out", async () => {
    await restart(svc(), { env });
    const file = join(root, "services", `${LABEL}.plist`);
    expect(logged()).toEqual([`launchctl print ${domain}/${LABEL}`, `launchctl bootstrap ${domain} ${file}`]);
    expect(serviceHost(env).pidOf(LABEL)).toBe(4242);
    writeFileSync(calls, "");
    await restart(svc(), { env });
    expect(logged()).toEqual([
      `launchctl print ${domain}/${LABEL}`,
      `launchctl bootout ${domain}/${LABEL}`,
      `launchctl print ${domain}/${LABEL}`,
      `launchctl bootstrap ${domain} ${file}`,
    ]);
    writeFileSync(calls, "");
    stop(svc(), { env });
    expect(logged()).toEqual([`launchctl bootout ${domain}/${LABEL}`, `launchctl print ${domain}/${LABEL}`]);
    expect(serviceHost(env).pidOf(LABEL)).toBe(null);
  });

  it("waits for the port what it stopped still holds, and says when it stays taken (RISA-4671)", async () => {
    // Held on ::1 alone, as a dev server's `localhost` may be, by a thread that lets go after LIFE ms: the restart blocks this one.
    const holder = async (/** @type {number} */ life) => {
      const code = `const s = require("node:net").createServer().listen(0, "::1", () => require("node:worker_threads").parentPort.postMessage(s.address().port)); setTimeout(() => process.exit(), ${life});`;
      const thread = new Worker(code, { eval: true });
      const port = await new Promise((resolve, reject) => {
        thread.once("message", resolve);
        thread.once("error", reject);
      });
      return { port, thread };
    };
    const kept = await holder(60_000);
    try {
      await restart(svc({ port: kept.port }), { env });
      expect((await restart(svc({ port: kept.port }), { env })).warning).toContain("still taken");
    } finally {
      await kept.thread.terminate();
    }
    const brief = await holder(700);
    const patient = { ...env, RISA_SERVICE_PORT_WAIT_MS: "10000" };
    await restart(svc({ port: brief.port }), { env: patient });
    expect((await restart(svc({ port: brief.port }), { env: patient })).warning).toBeNull();
  });

  it("clears starts and backoffUntil from the state file, keeping its other fields", async () => {
    const dir = join(main, ".loops", ".services");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "web.json");
    writeFileSync(
      file,
      JSON.stringify({ sha: "abc123", startedAt: "2026-01-01T00:00:00Z", starts: [1, 2], backoffUntil: 9 }),
    );
    await restart(svc(), { env });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      sha: "abc123",
      startedAt: "2026-01-01T00:00:00Z",
    });
  });

  it("leaves a missing or unreadable state file alone", async () => {
    await restart(svc(), { env });
    const dir = join(main, ".loops", ".services");
    expect(existsSync(join(dir, "web.json"))).toBe(false);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "web.json"), "not json");
    await restart(svc(), { env });
    expect(readFileSync(join(dir, "web.json"), "utf8")).toBe("not json");
  });

  it("keeps the start history when a need fails", async () => {
    const dir = join(main, ".loops", ".services");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "web.json"), JSON.stringify({ sha: "abc", starts: [1] }));
    await expect(restart(svc({ needs: ["exit 3"] }), { env })).rejects.toThrow(/need failed/);
    expect(JSON.parse(readFileSync(join(dir, "web.json"), "utf8"))).toEqual({ sha: "abc", starts: [1] });
  });

  it("refuses on a failing need, naming it, and writes no unit", async () => {
    await expect(restart(svc({ needs: ["true", "exit 3"] }), { env })).rejects.toThrow(/need failed: exit 3/);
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
  it("writes to the user unit folder either way, starting it, or enabling it at login", async () => {
    const e = systemdEnv();
    const file = join(root, "systemd", `${LABEL}.service`);
    expect((await restart(svc(), { env: e })).file).toBe(file);
    expect(readFileSync(file, "utf8")).toContain("Restart=always");
    expect(logged()).toEqual([
      `systemctl --user is-active ${LABEL}.service`,
      "systemctl --user daemon-reload",
      `systemctl --user start ${LABEL}.service`,
    ]);
    expect(serviceHost(e).pidOf(LABEL)).toBe(4343);
    writeFileSync(calls, "");
    expect((await restart(svc({ atLogin: true }), { env: e })).file).toBe(file);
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

describe("a worktree copy's unit", () => {
  const WT = () => join(root, "Slice 4");
  const copy = (/** @type {Record<string, unknown>} */ extra = {}) =>
    copyOf(
      /** @type {any} */ (
        svc({
          dir: main,
          atLogin: true,
          envLines: ["ORIGIN={origin}", "HOME_DIR={main}"],
          env: { ORIGIN: "https://web.example", HOME_DIR: main },
          ...extra,
        })
      ),
      { worktree: WT(), port: 6100 },
    );
  const vars = (/** @type {string} */ text) =>
    Object.fromEntries(
      [
        ...(/<key>EnvironmentVariables<\/key>\s*<dict>([^]*?)<\/dict>/.exec(text)?.[1] ?? "").matchAll(
          /<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g,
        ),
      ].map((m) => [m[1], m[2]]),
    );
  beforeEach(() => mkdirSync(WT()));

  it("runs a record with dir set in that worktree, under the record's label", () => {
    const wt = WT();
    const text = unitFor(svc({ dir: wt, label: `${LABEL}.x` }), { root: "/opt/risa", path: "/bin" });
    expect(text).toMatch(new RegExp(`<key>Label</key>\\s*<string>${LABEL}\\.x</string>`));
    expect(text).toMatch(new RegExp(`<key>WorkingDirectory</key>\\s*<string>${wt}</string>`));
    const args = [...(/<array>([^]*)<\/array>/.exec(text)?.[1] ?? "").matchAll(/<string>([^<]*)<\/string>/g)];
    expect(args.map((m) => m[1]).slice(2, 4)).toEqual([wt, "web"]);
    const unit = unitFor(svc({ dir: wt }), { root: "/opt/risa", path: "/bin", kind: "systemd" }).split("\n");
    expect(unit).toContain(`WorkingDirectory=${wt}`);
    expect(unit).toContain(
      `ExecStart="/bin/bash" "/opt/risa/loops/jobs/service-run.sh" "${wt}" "web" "--" "pnpm dev"`,
    );
  });

  it("leaves a main record's unit as it was, dir or not", () => {
    for (const kind of /** @type {const} */ (["launchd", "systemd"]))
      expect(unitFor(svc({ dir: main, env: { A: "1" } }), { root: "/opt/risa", path: "/bin", kind })).toBe(
        unitFor(svc({ env: { A: "1" } }), { root: "/opt/risa", path: "/bin", kind }),
      );
  });

  it("gives a copy no login plist, and RISA_WORKTREE, the base RISA_SERVICE and its own PORT", async () => {
    const c = copy();
    expect(c.name).toBe("web@slice-4");
    const { file } = await restart(c, { env });
    expect(file).toBe(join(root, "services", `${LABEL}.slice-4.plist`));
    expect(existsSync(join(root, "LaunchAgents", `${LABEL}.slice-4.plist`))).toBe(false);
    const v = vars(readFileSync(file, "utf8"));
    expect(v).toMatchObject({
      PORT: "6100",
      RISA_SERVICE: "web",
      RISA_WORKTREE: "slice-4",
      ORIGIN: "http://127.0.0.1:6100",
      HOME_DIR: main,
    });
    expect(readFileSync(file, "utf8")).toMatch(
      new RegExp(`<key>WorkingDirectory</key>\\s*<string>${WT()}</string>`),
    );
    const sd = unitFor(c, { root: "/opt/risa", path: "/bin", kind: "systemd" }).split("\n");
    expect(sd).toContain('Environment="RISA_WORKTREE=slice-4"');
    expect(sd).toContain('Environment="RISA_SERVICE=web"');
    expect(sd).toContain('Environment="PORT=6100"');
  });

  it("clears only the copy's own starts and runs its needs in the worktree", async () => {
    const mainDir = join(main, ".loops", ".services");
    const wtDir = join(WT(), ".loops", ".services");
    mkdirSync(mainDir, { recursive: true });
    mkdirSync(wtDir, { recursive: true });
    const mainText = JSON.stringify({ sha: "abc", starts: [1, 2], backoffUntil: 9 });
    for (const n of ["web", "web@slice-4"]) writeFileSync(join(mainDir, `${n}.json`), mainText);
    writeFileSync(
      join(wtDir, "web@slice-4.json"),
      JSON.stringify({ sha: "def", starts: [3], backoffUntil: 7 }),
    );
    writeFileSync(join(WT(), "only-here"), "");
    await restart(copy({ needs: ["test -f only-here"] }), { env });
    expect(JSON.parse(readFileSync(join(wtDir, "web@slice-4.json"), "utf8"))).toEqual({ sha: "def" });
    for (const n of ["web", "web@slice-4"])
      expect(readFileSync(join(mainDir, `${n}.json`), "utf8")).toBe(mainText);
    await expect(restart(svc({ needs: ["test -f only-here"] }), { env })).rejects.toThrow(/need failed/);
  });

  it("removes a copy: unloads it and deletes its plist, and twice in a row is fine", async () => {
    const c = copy();
    const { file } = await restart(c, { env });
    writeFileSync(calls, "");
    remove(c, { env });
    expect(logged()).toEqual([
      `launchctl bootout ${domain}/${c.label}`,
      `launchctl print ${domain}/${c.label}`,
    ]);
    expect(existsSync(file)).toBe(false);
    expect(serviceHost(env).pidOf(c.label)).toBe(null);
    expect(() => remove(c, { env })).not.toThrow();
    expect(existsSync(file)).toBe(false);
  });

  it("removes a login plist too", async () => {
    const { file } = await restart(svc({ atLogin: true }), { env });
    expect(file).toBe(join(root, "LaunchAgents", `${LABEL}.plist`));
    remove(svc({ atLogin: true }), { env });
    expect(existsSync(file)).toBe(false);
  });

  it("removes a systemd unit: stops, disables, deletes and forgets it, twice in a row", async () => {
    const e = systemdEnv();
    const c = copy();
    const { file } = await restart(c, { env: e });
    expect(logged()).toContain(`systemctl --user start ${c.label}.service`);
    writeFileSync(calls, "");
    expect(remove(c, { env: e })).toEqual({ forgot: { ok: true, out: "" } });
    expect(logged()).toEqual([
      `systemctl --user stop ${c.label}.service`,
      `systemctl --user disable ${c.label}.service`,
      "systemctl --user daemon-reload",
    ]);
    expect(existsSync(file)).toBe(false);
    expect(() => remove(c, { env: e })).not.toThrow();
  });
});

describe("service-run.sh", () => {
  const RUN = join(HERE, "jobs", "service-run.sh");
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

  it("keeps a copy's state and log under the directory it runs in", () => {
    const wt = join(root, "wt");
    spawnSync("git", ["init", "-q", wt]);
    spawnSync("git", [
      "-C",
      wt,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "wt",
    ]);
    const r = runGroup("bash", [RUN, wt, "web@wt", "--", "true"], {
      cwd: wt,
      encoding: "utf8",
      limit: 30,
      env: { ...process.env, PORT: "6100", RISA_SERVICE: "web" },
    });
    expect(r.status).toBe(0);
    const head = spawnSync("git", ["-C", wt, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    const s = JSON.parse(readFileSync(join(wt, ".loops", ".services", "web@wt.json"), "utf8"));
    expect(s.sha).toBe(head);
    expect(existsSync(join(wt, ".loops", ".services", "web@wt.log"))).toBe(true);
    expect(existsSync(join(dir(), "web@wt.json"))).toBe(false);
  });
});
