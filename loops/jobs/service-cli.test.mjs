// risa service (service-cli.ts) against a temp git repo as the main checkout, whose
// project config declares two services, a temp services file (RISA_SERVICES_CONFIG)
// opting into one, and a stub launchctl that logs each call: nothing here touches the
// real ~/.risa, ~/Library or launchd. The worktree cases call runService in this
// process with a git worktree of the temp main checkout and an injected listening probe,
// so no port is ever probed.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runService } from "./service-cli.ts";
import { ServiceCliError, servicesHere } from "./services-here.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./service-cli.ts", import.meta.url).pathname;
const RISA = new URL("../../bin/risa", import.meta.url).pathname;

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
  mkdirSync(loaded);
  // One loaded marker per label, so a main service and its copies load apart.
  stub(
    join(root, "sbin"),
    "launchctl",
    `echo "launchctl $*" >> "${calls}"
case $1 in
  bootstrap) [ -f "$3" ] || exit 5; touch "${loaded}/$(basename "$3" .plist)" ;;
  bootout) [ -f "${loaded}/$(basename "$2")" ] || exit 3; rm -f "${loaded}/$(basename "$2")" ;;
  print) [ -f "${loaded}/$(basename "$2")" ] || exit 113; printf '%s\\n' "$2 = {" "	pid = 4242" "}" ;;
esac`,
  );
  const tools = join(root, "tools");
  for (const t of ["docker", "gh", "claude", "osascript", "pnpm"]) stub(tools, t, "exit 0");
  stub(join(root, "node24"), "node", "echo v24.9.0");
  env = {
    ...process.env,
    HOME: join(root, "home"),
    // The main checkout's own, pinned: a child of the checkout's tool with none refuses (RISA-4212).
    RISA_CONFIG: join(main, "risa.json"),
    RISA_SERVICES_CONFIG: servicesFile,
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
    RISA_SYSTEMD_USER_DIR: join(root, "systemd"),
    RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
    RISA_NODE_BIN: join(root, "node24/node"),
    RISA_TAILSCALE: join(root, "no-tailscale"),
    PATH: `${tools}:${process.env.PATH}`,
  };
  delete env.CLAUDECODE;
});

describe("servicesHere's config", () => {
  it("a found RISA_CONFIG naming a removed worktree gives way to the cwd's; a pin stays", () => {
    const gone = join(main, ".loops/gone/risa.json");
    const found = servicesHere({ env: { ...env, RISA_CONFIG: gone, RISA_CONFIG_FOUND: gone }, cwd: main });
    expect(found.services.map((s) => s.name)).toContain("web");
    expect(() => servicesHere({ env: { ...env, RISA_CONFIG: gone }, cwd: main })).toThrow(ServiceCliError);
  });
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

/** A git worktree of the main checkout at ROOT/NAME; its real path. */
const worktreeAdd = (/** @type {string} */ name) => {
  const dir = join(root, name);
  spawnSync("git", ["-C", main, "worktree", "add", "-q", "-b", name, dir]);
  return realpathSync(dir);
};
/** runService in CWD with the test env, no port listening; refusals as { code, err }. */
const run = async (/** @type {string} */ cwd, /** @type {string[]} */ args, extra = {}) => {
  try {
    const r = await runService(args, { env: { ...env, ...extra }, cwd, listening: () => false });
    return { code: r.code, out: r.out.join("\n"), err: r.err.join("\n") };
  } catch (e) {
    if (!(e instanceof ServiceCliError)) throw e;
    return { code: e.code, out: "", err: e.message };
  }
};
const ports = () => JSON.parse(readFileSync(join(main, ".loops", ".services", "ports.json"), "utf8"));
/** Mark SVC's state file in DIR started on DIR's HEAD. */
const started = (/** @type {string} */ dir, /** @type {string} */ name) => {
  const sha = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  mkdirSync(join(dir, ".loops", ".services"), { recursive: true });
  writeFileSync(
    join(dir, ".loops", ".services", `${name}.json`),
    JSON.stringify({ startedAt: new Date().toISOString(), sha }),
  );
};

describe("risa service in a worktree", () => {
  beforeEach(() => optIn({ web: { port: 5175, worktreePorts: [5300, 5309] } }));

  it("restart records a port and writes a unit under the copy's label", async () => {
    const wt = worktreeAdd("wt-one");
    const r = await run(wt, ["restart", "web"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("restarted web@wt-one on port 5300");
    expect(ports()).toEqual({ web: { [wt]: 5300 } });
    const plist = join(root, "services", `${label}.wt-one.plist`);
    expect(existsSync(plist)).toBe(true);
    const text = readFileSync(plist, "utf8");
    expect(text).toContain(`<string>${wt}</string>`);
    expect(text).toContain("<key>RISA_WORKTREE</key>");
    expect(logged()).toContain(`launchctl bootstrap gui/${process.getuid?.() ?? 0} ${plist}`);
    const again = await run(wt, ["restart", "web"]);
    expect(again.out).toContain("on port 5300");
  });

  it("restart of a service with no range and no restartOnLand restarts the main checkout's service (RISA-3770)", async () => {
    optIn({ web: { port: 5175 } });
    const wt = worktreeAdd("wt-one");
    const r = await run(wt, ["restart", "web"]);
    expect(r.code, r.err).toBe(0);
    const plist = join(root, "services", `${label}.plist`);
    expect(logged()).toContain(`launchctl bootstrap gui/${process.getuid?.() ?? 0} ${plist}`);
    expect(existsSync(join(root, "services", `${label}.wt-one.plist`))).toBe(false);
    expect(existsSync(join(main, ".loops", ".services", "ports.json"))).toBe(false);
  });

  it("stop of a service with no range refuses with exit 2, naming the main checkout", async () => {
    optIn({ web: { port: 5175 } });
    const wt = worktreeAdd("wt-one");
    const r = await run(wt, ["stop", "web"], { CLAUDECODE: "1" });
    expect(r.code).toBe(2);
    expect(r.err).toContain(main);
    expect(logged()).toEqual([]);
  });

  it("restart of a restartOnLand service with no range refuses, naming that the landing restarts it (RISA-2741)", async () => {
    optIn({ web: { port: 5175, restartOnLand: true } });
    const wt = worktreeAdd("wt-one");
    const r = await run(wt, ["restart", "web"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("web has no worktreePorts range");
    expect(r.err).toContain("restartOnLand");
    expect(r.err).toContain("restarted web on <sha7>");
    expect(r.err).not.toContain("risa service restart web");
    expect(logged()).toEqual([]);
    expect(existsSync(join(main, ".loops", ".services", "ports.json"))).toBe(false);
  });

  it("stop under CLAUDECODE stops the copy without --user", async () => {
    const wt = worktreeAdd("wt-one");
    expect((await run(wt, ["restart", "web"])).code).toBe(0);
    writeFileSync(calls, "");
    const r = await run(wt, ["stop", "web"], { CLAUDECODE: "1" });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe("stopped web@wt-one");
    expect(logged()).toContain(`launchctl bootout gui/${process.getuid?.() ?? 0}/${label}.wt-one`);
  });

  it("status lists this worktree's copies, and its exit follows them", async () => {
    const wt = worktreeAdd("wt-one");
    const none = await run(wt, ["status"]);
    expect(none).toMatchObject({ code: 0, out: "no service copies in this worktree" });
    expect((await run(wt, ["restart", "web"])).code).toBe(0);
    started(wt, "web@wt-one");
    const up = await run(wt, ["status"]);
    expect(up.code, up.out).toBe(0);
    expect(up.out).toMatch(/^web@wt-one {2}:5300 {2}up \d+s {2}current$/);
    await run(wt, ["stop", "web"]);
    const down = await run(wt, ["status", "--json"]);
    expect(down.code).toBe(1);
    expect(JSON.parse(down.out)).toEqual([
      expect.objectContaining({ name: "web@wt-one", port: 5300, worktree: wt, up: false }),
    ]);
  });
});

describe("risa service status in main, with copies", () => {
  beforeEach(() => optIn({ web: { port: 5175, worktreePorts: [5300, 5309] } }));

  it("lists each copy; a down copy leaves the exit at 0 with the main services up", async () => {
    const wt = worktreeAdd("wt-one");
    expect((await run(wt, ["restart", "web"])).code).toBe(0);
    await run(wt, ["stop", "web"]);
    expect((await run(main, ["restart", "web"])).code).toBe(0);
    started(main, "web");
    const r = await run(main, ["status"]);
    expect(r.code, r.out).toBe(0);
    const lines = r.out.split("\n");
    expect(lines[0]).toMatch(/^web {2}:5175 {2}up \d+s {2}current$/);
    expect(lines[1]).toBe(`web@wt-one  port 5300  ${wt}  down`);
    const json = JSON.parse((await run(main, ["status", "--json"])).out);
    expect(json).toEqual([
      expect.objectContaining({ name: "web", worktree: null, up: true }),
      expect.objectContaining({ name: "web@wt-one", port: 5300, worktree: wt, gone: false, up: false }),
    ]);
  });

  it("warns of funnel to a copy's port under its line; the exit follows the main services", async () => {
    const wt = worktreeAdd("wt-one");
    expect((await run(wt, ["restart", "web"])).code).toBe(0);
    const host = "box.example.ts.net";
    const tailscale = join(root, "tailscale");
    stub(root, "tailscale", `echo '${JSON.stringify({ AllowFunnel: { [`${host}:5300`]: true } })}'`);
    const r = await run(main, ["status"], { RISA_TAILSCALE: tailscale });
    expect(r.code).toBe(1);
    expect(r.out.split("\n")).toEqual([
      "web  :5175  down",
      `web@wt-one  port 5300  ${wt}  up`,
      `  funnel is on for ${host}:5300`,
    ]);
    const inside = await run(wt, ["status"], { RISA_TAILSCALE: tailscale });
    expect(inside.out.split("\n")[1]).toBe(`  funnel is on for ${host}:5300`);
  });

  it("marks a copy whose worktree is gone, and the next restart elsewhere reaps it", async () => {
    const one = worktreeAdd("wt-one");
    expect((await run(one, ["restart", "web"])).code).toBe(0);
    const unit = join(root, "services", `${label}.wt-one.plist`);
    expect(existsSync(unit)).toBe(true);
    rmSync(one, { recursive: true, force: true });
    const r = await run(main, ["status"]);
    expect(r.code).toBe(1);
    expect(r.out.split("\n")).toEqual(["web  :5175  down", `web@wt-one  port 5300  ${one}  worktree gone`]);
    const two = worktreeAdd("wt-two");
    const again = await run(two, ["restart", "web"]);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toContain("restarted web@wt-two on port 5300");
    expect(existsSync(unit)).toBe(false);
    expect(ports()).toEqual({ web: { [two]: 5300 } });
  });

  it("is unchanged on a machine with no ranges", async () => {
    optIn({ web: { port: 5175 } });
    const r = cli(["status"]);
    expect(r.status).toBe(1);
    expect(r.out).toBe("web  :5175  down\n");
    expect(existsSync(join(main, ".loops", ".services", "ports.json"))).toBe(false);
    const json = JSON.parse(cli(["status", "--json"]).out);
    expect(json).toEqual([expect.objectContaining({ name: "web", worktree: null })]);
  });
});

describe("risa service status with a stale unit", () => {
  it("flags a unit written for another checkout, naming the restart; a fresh restart clears it", async () => {
    expect((await run(main, ["restart", "web"])).code).toBe(0);
    started(main, "web");
    const plist = join(root, "services", `${label}.plist`);
    const old = join(root, "old-main");
    writeFileSync(
      plist,
      readFileSync(plist, "utf8").replaceAll(`<string>${main}</string>`, `<string>${old}</string>`),
    );
    const stale = await run(main, ["status"]);
    expect(stale.code).toBe(1);
    const lines = stale.out.split("\n");
    expect(lines[0]).toMatch(/^web {2}:5175 {2}up /);
    expect(lines[1]).toMatch(/^ {2}unit stale: .*: risa service restart web$/);
    expect(lines[1]).toContain(old);
    expect(JSON.parse((await run(main, ["status", "--json"])).out)[0].drift).toContain(old);
    expect((await run(main, ["restart", "web"])).code).toBe(0);
    started(main, "web");
    const fresh = await run(main, ["status"]);
    expect(fresh.code, fresh.out).toBe(0);
    expect(fresh.out).not.toContain("unit stale");
    expect(JSON.parse((await run(main, ["status", "--json"])).out)[0].drift).toBeNull();
  });
});

describe("risa service with a portless service (RISA-3421)", () => {
  it("restarts it and shows it in status with no port", () => {
    optIn({ web: {} });
    const r = cli(["restart", "web"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("restarted web");
    const text = readFileSync(join(root, "services", `${label}.plist`), "utf8");
    expect(text).not.toContain("<key>PORT</key>");
    const s = cli(["status", "web"]);
    expect(s.out.trim()).toMatch(/^web {2}up\b/);
    expect(s.out).not.toContain(":0");
  });
});

describe("bin/risa service", () => {
  it("prints the usage on --help", () => {
    const r = spawnSync(RISA, ["service", "--help"], { cwd: main, encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^usage: risa service restart <name>/);
  });
});
