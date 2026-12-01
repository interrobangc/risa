// risa service (service-cli.mjs) against a temp git repo as the main checkout, whose
// project config declares two services, a temp services file (RISA_SERVICES_CONFIG)
// opting into one, and a stub launchctl that logs each call: nothing here touches the
// real ~/.risa, ~/Library or launchd.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { testTempDir } from "./test-temp.mjs";

const CLI = new URL("./service-cli.mjs", import.meta.url).pathname;
const RISA = new URL("../bin/risa", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let calls;
/** @type {string} */ let servicesFile;
/** @type {NodeJS.ProcessEnv} */ let env;
/** @type {string} */ let label;

const stub = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ body) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};
const logged = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);
const optIn = (/** @type {Record<string, any>} */ services) =>
  writeFileSync(servicesFile, JSON.stringify({ repos: [{ path: main, services }] }));
const cli = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ extra = {}) => {
  const r = spawnSync("node", [CLI, ...args], { cwd: main, encoding: "utf8", env: { ...env, ...extra } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

beforeEach(() => {
  root = realpathSync(testTempDir("service-cli-test-"));
  main = join(root, "main");
  mkdirSync(main);
  const git = (/** @type {string[]} */ a) =>
    spawnSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
  git(["init", "-q"]);
  git(["commit", "-q", "--allow-empty", "-m", "first"]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  config.services = { web: { command: "pnpm dev" }, docs: { command: "pnpm docs:serve" } };
  writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
  label = `com.${config.name}.service-web`;
  servicesFile = join(root, "services.json");
  optIn({ web: { port: 5175 } });
  calls = join(root, "calls.log");
  const loaded = join(root, "loaded");
  stub(
    join(root, "sbin"),
    "launchctl",
    `echo "launchctl $*" >> "${calls}"
case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "${loaded}" ;;
  bootout) [ -f "${loaded}" ] || exit 3; rm -f "${loaded}" ;;
  print) [ -f "${loaded}" ] || exit 113; printf '%s\\n' "$2 = {" "	pid = 4242" "}" ;;
esac`,
  );
  const tools = join(root, "tools");
  for (const t of ["docker", "gh", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
  stub(join(root, "node24"), "node", "echo v24.9.0");
  env = {
    ...process.env,
    HOME: join(root, "home"),
    RISA_CONFIG: "",
    RISA_SERVICES_CONFIG: servicesFile,
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
    RISA_SYSTEMD_USER_DIR: join(root, "systemd"),
    RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
    RISA_NODE_BIN: join(root, "node24/node"),
    PATH: `${tools}:${process.env.PATH}`,
  };
  delete env.CLAUDECODE;
});

describe("risa service restart", () => {
  it("loads the opted-in service", () => {
    const r = cli(["restart", "web"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("restarted web");
    const plist = join(root, "services", `${label}.plist`);
    expect(existsSync(plist)).toBe(true);
    expect(logged()).toContain(`launchctl bootstrap gui/${process.getuid?.() ?? 0} ${plist}`);
  });

  it("refuses a declared but un-opted service, or an unknown name, naming the known one", () => {
    for (const name of ["docs", "nope"]) {
      const r = cli(["restart", name]);
      expect(r.status).toBe(2);
      expect(r.err).toMatch(new RegExp(`no service ${name}.*known: web`));
    }
    expect(logged()).toEqual([]);
  });
});

describe("risa service stop", () => {
  it("refuses under CLAUDECODE without --user, running no bootout; --user stops it", () => {
    expect(cli(["restart", "web"]).status).toBe(0);
    writeFileSync(calls, "");
    const refused = cli(["stop", "web"], { CLAUDECODE: "1" });
    expect(refused.status).toBe(2);
    expect(refused.err).toContain("only the user stops a service: run `! risa service stop web --user`");
    expect(logged()).toEqual([]);
    const r = cli(["stop", "web", "--user"], { CLAUDECODE: "1" });
    expect(r.status, r.err).toBe(0);
    expect(logged().some((l) => l.startsWith("launchctl bootout"))).toBe(true);
  });
});

describe("risa service status", () => {
  it("prints the line of an up service, and exits 1 for a down one", () => {
    const down = cli(["status"]);
    expect(down.status).toBe(1);
    expect(down.out.trim()).toBe("web  :5175  down");
    expect(cli(["restart", "web"]).status).toBe(0);
    const sha = spawnSync("git", ["-C", main, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    mkdirSync(join(main, ".loops", ".services"), { recursive: true });
    writeFileSync(
      join(main, ".loops", ".services", "web.json"),
      JSON.stringify({ startedAt: new Date().toISOString(), sha }),
    );
    const up = cli(["status", "web"]);
    expect(up.status, up.err).toBe(0);
    expect(up.out.trim()).toMatch(/^web {2}:5175 {2}up \d+s {2}current$/);
  });

  it("gives the stateOf records with --json", () => {
    const r = cli(["status", "--json"]);
    expect(r.status).toBe(1);
    const records = JSON.parse(r.out);
    expect(records).toEqual([expect.objectContaining({ name: "web", port: 5175, up: false, pid: null })]);
  });

  it("prints a file problem and still shows the other service", () => {
    optIn({ web: { port: 5175 }, docs: { port: 5176, colour: "blue" } });
    const r = cli(["status"]);
    const lines = r.out.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/services\.docs\.colour: unknown key/);
    expect(lines[1]).toBe("web  :5175  down");
  });
});

describe("bin/risa service", () => {
  it("prints the usage on --help", () => {
    const r = spawnSync(RISA, ["service", "--help"], { cwd: main, encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^usage: risa service restart <name>/);
  });
});
