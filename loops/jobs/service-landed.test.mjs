// The restart after a landing (service-landed.ts) against a temp git repo as the main
// checkout, a temp services file (RISA_SERVICES_CONFIG), a fake host kept in memory,
// and sleep, post and spawn given as arguments: nothing here touches the real
// ~/.risa, launchd or a notice board, and nothing sleeps for real.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { FOUND_FIXTURE } from "../test-support/test-env.mjs";
import { landedDir, readLanded, request, wait } from "./service-landed.ts";
import { servicesBehind } from "./service-opted.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const CLI = new URL("./service-landed.ts", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let servicesFile;
/** @type {NodeJS.ProcessEnv} */ let env;
/** @type {string} */ let label;
/** @type {Record<string, any>} */ let config;

const git = (/** @type {string[]} */ a) =>
  spawnSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
    encoding: "utf8",
  });
const head = () => git(["rev-parse", "HEAD"]).stdout.trim();
const optIn = (/** @type {Record<string, any>} */ services) =>
  writeFileSync(servicesFile, JSON.stringify({ repos: [{ path: main, services }] }));
const declare = (/** @type {Record<string, any>} */ web) => {
  config.services = { web: { command: "pnpm dev", ...web } };
  writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
};

/** A host kept in memory: a loaded label has a pid. */
function fakeHost(/** @type {string[]} */ up = []) {
  const loaded = new Set(up);
  const h = {
    kind: /** @type {const} */ ("launchd"),
    loads: 0,
    fileOf: (/** @type {string} */ l) => join(root, "units", `${l}.plist`),
    loaded: (/** @type {string} */ l) => loaded.has(l),
    load: (/** @type {string} */ l) => {
      loaded.add(l);
      h.loads++;
      return { ok: true, out: "" };
    },
    unload: (/** @type {string} */ l) => void loaded.delete(l),
    pidOf: (/** @type {string} */ l) => (loaded.has(l) ? 4242 : null),
  };
  return h;
}

/** What a test records: the notices, the sleeps, the spawns and the printed lines. */
function recorder() {
  const r = {
    notices: /** @type {string[]} */ ([]),
    sleeps: /** @type {number[]} */ ([]),
    spawns: /** @type {{ args: string[], env: NodeJS.ProcessEnv, log: string }[]} */ ([]),
    lines: /** @type {string[]} */ ([]),
  };
  // The time each sleep moves on, for a wait that polls health until a time.
  let at = 0;
  return {
    r,
    clock: () => at,
    post: (/** @type {string} */ t) => void r.notices.push(t),
    sleep: async (/** @type {number} */ ms) => {
      r.sleeps.push(ms);
      at += ms;
    },
    spawn: (/** @type {string[]} */ args, /** @type {{ env: NodeJS.ProcessEnv, log: string }} */ o) =>
      void r.spawns.push({ args, ...o }),
    log: (/** @type {string} */ l) => void r.lines.push(l),
  };
}

beforeEach(() => {
  root = realpathSync(testTempDir("service-landed-test-"));
  main = join(root, "main");
  mkdirSync(main);
  git(["init", "-q"]);
  git(["commit", "-q", "--allow-empty", "-m", "first"]);
  config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  declare({});
  label = `com.${config.name}.service-web`;
  servicesFile = join(root, "services.json");
  optIn({ web: { port: 5175, restartOnLand: true } });
  const { RISA_NOTICES_DIR: _n, RISA_SESSION: _s, RISA_SERVICE_DEBOUNCE_S: _d, ...rest } = process.env;
  env = {
    ...rest,
    HOME: join(root, "home"),
    ...FOUND_FIXTURE,
    RISA_SERVICES_CONFIG: servicesFile,
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_HOST_AUTOSTART: "launchd",
    RISA_NODE_BIN: process.execPath,
    RISA_SERVICE_PORT_WAIT_MS: "0",
  };
});

// RISA-6403: what a machine has to restart when its checkout moved without a landing of its own.
describe("servicesBehind", () => {
  const runs = (/** @type {string} */ sha) => {
    mkdirSync(landedDir(main), { recursive: true });
    writeFileSync(join(landedDir(main), "web.json"), JSON.stringify({ sha }));
  };

  it("names a running service on another commit than HEAD, until a restart on HEAD is asked for", () => {
    declare({});
    optIn({ web: { port: 5175, restartOnLand: true } });
    const host = fakeHost([label]);
    runs("0ld");
    expect(servicesBehind(main, env, host)).toEqual({
      head: head(),
      services: [{ name: "web", sha: "0ld" }],
    });
    request({ main, sha: head(), env: { ...env, RISA_SERVICE_LANDED_NO_SPAWN: "1" }, log: () => {} });
    expect(servicesBehind(main, env, host)).toBeNull();
  });

  it("names none that is on HEAD, is down, or doesn't opt in", () => {
    declare({});
    optIn({ web: { port: 5175, restartOnLand: true } });
    runs(head());
    expect(servicesBehind(main, env, fakeHost([label]))).toBeNull();
    runs("0ld");
    expect(servicesBehind(main, env, fakeHost())).toBeNull();
    optIn({ web: { port: 5175 } });
    expect(servicesBehind(main, env, fakeHost([label]))).toBeNull();
  });
});

describe("request", () => {
  it("with no service opted in, writes nothing, spawns nothing and says nothing", () => {
    optIn({ web: { port: 5175 } });
    const t = recorder();
    expect(request({ main, sha: head(), env, ...t })).toBeNull();
    expect(existsSync(landedDir(main))).toBe(false);
    // Nor with no services file at all.
    rmSync(servicesFile);
    expect(request({ main, sha: head(), env, ...t })).toBeNull();
    expect(existsSync(landedDir(main))).toBe(false);
    expect(t.r).toEqual({ notices: [], sleeps: [], spawns: [], lines: [] });
  });

  it("writes landed.json, spawns the waiter with the env given and prints one line", () => {
    const t = recorder();
    const sha = head();
    const req = request({ main, sha, env, ...t, now: 1234 });
    expect(req?.names).toEqual(["web"]);
    expect(readLanded(main)).toEqual({ id: req?.id, sha, at: 1234 });
    expect(readdirSync(landedDir(main))).toEqual(["landed.json"]);
    expect(t.r.spawns).toHaveLength(1);
    expect(t.r.spawns[0].args).toEqual(["wait", "--main", main, "--id", req?.id]);
    expect(t.r.spawns[0].env).toEqual(env);
    expect(t.r.spawns[0].log).toBe(join(landedDir(main), "landed.log"));
    expect(t.r.lines).toHaveLength(1);
    expect(t.r.lines[0]).toContain("web");
    request({ main, sha, env: { ...env, RISA_NOTICES_DIR: "/elsewhere" }, ...t });
    expect(t.r.spawns[1].env.RISA_NOTICES_DIR).toBe("/elsewhere");
    expect(t.r.notices).toEqual([]);
  });

  it("skips the spawn under RISA_SERVICE_LANDED_NO_SPAWN=1", () => {
    const t = recorder();
    request({ main, sha: head(), env: { ...env, RISA_SERVICE_LANDED_NO_SPAWN: "1" }, ...t });
    expect(t.r.spawns).toEqual([]);
    expect(readLanded(main)).not.toBeNull();
  });

  it("with --skip, notifies only when some service opts in, and writes no request", () => {
    const t = recorder();
    const skip = "off the trunk";
    request({ main, sha: head(), env, ...t, skip });
    expect(t.r.notices).toEqual([lineWith("not restarted", skip)]);
    expect(t.r.spawns).toEqual([]);
    expect(readLanded(main)).toBeNull();
    optIn({ web: { port: 5175, restartOnLand: false } });
    const quiet = recorder();
    request({ main, sha: head(), env, ...quiet, skip });
    expect(quiet.r.notices).toEqual([]);
  });

  it("run in a hotfix worktree whose config predates the service, still restarts it from the main checkout's", async () => {
    // RISA-2019: landing/land.sh exports the worktree's config as a found RISA_CONFIG; the
    // service was declared on the trunk after the hotfix branched.
    const worktree = join(root, "hotfix");
    mkdirSync(worktree);
    const { services: _, ...older } = config;
    writeFileSync(join(worktree, "risa.json"), JSON.stringify(older));
    const found = join(worktree, "risa.json");
    const landing = { ...env, RISA_CONFIG: found, RISA_CONFIG_FOUND: found };
    mkdirSync(landedDir(main), { recursive: true });
    writeFileSync(join(landedDir(main), "web.json"), JSON.stringify({ startedAt: 1, sha: "0".repeat(40) }));
    const t = recorder();
    const host = fakeHost([label]);
    const req = request({ main, sha: head(), env: landing, ...t });
    expect(req?.names).toEqual(["web"]);
    const r = await wait({ main, id: /** @type {string} */ (req?.id), env: landing, ...t, host });
    expect(r.restarted).toEqual(["web"]);
    expect(host.loads).toBe(1);
    expect(t.r.notices).toEqual([lineWith("restarted web", head().slice(0, 7))]);
  });

  it("with an opted-in service the config doesn't declare, posts a notice naming it", () => {
    const { services: _, ...older } = config;
    writeFileSync(join(main, "risa.json"), JSON.stringify(older));
    const t = recorder();
    expect(request({ main, sha: head(), env, ...t })).toBeNull();
    expect(readLanded(main)).toBeNull();
    expect(t.r.notices).toHaveLength(1);
    expect(t.r.notices[0]).toEqual(lineWith("not restarted", "web"));
  });
});

describe("wait", () => {
  it("after two requests in a row, the first waiter exits and the second restarts once", async () => {
    const t = recorder();
    const host = fakeHost();
    const first = request({ main, sha: head(), env, ...t });
    const second = request({ main, sha: head(), env, ...t });
    const a = await wait({ main, id: /** @type {string} */ (first?.id), env, ...t, host });
    expect(a).toEqual({ restarted: [], stopped: true });
    expect(host.loads).toBe(0);
    const b = await wait({ main, id: /** @type {string} */ (second?.id), env, ...t, host });
    expect(b).toEqual({ restarted: ["web"], stopped: false });
    expect(host.loads).toBe(1);
    expect(t.r.sleeps).toEqual([60_000, 60_000]);
    expect(t.r.notices).toEqual([lineWith("restarted web", head().slice(0, 7))]);
  });

  it("takes the debounce from RISA_SERVICE_DEBOUNCE_S", async () => {
    const t = recorder();
    const req = request({ main, sha: head(), env, ...t });
    await wait({
      main,
      id: /** @type {string} */ (req?.id),
      env: { ...env, RISA_SERVICE_DEBOUNCE_S: "0" },
      ...t,
      host: fakeHost(),
    });
    expect(t.r.sleeps).toEqual([0]);
  });

  it("stops before its restart when a newer request comes during its preflight", async () => {
    // The preflight itself stands in for the next landing: it replaces landed.json.
    declare({ preflight: `echo '{"id":"newer","sha":"x","at":1}' > .loops/.services/landed.json` });
    const t = recorder();
    const host = fakeHost();
    const req = request({ main, sha: head(), env, ...t });
    const r = await wait({ main, id: /** @type {string} */ (req?.id), env, ...t, host });
    expect(r).toEqual({ restarted: [], stopped: true });
    expect(host.loads).toBe(0);
    expect(t.r.notices).toEqual([]);
  });

  it("on a failing preflight, notifies with its log and restarts nothing; the preflight has no PORT", async () => {
    declare({ preflight: "env > preflight-env.txt; echo broken build; exit 3" });
    const t = recorder();
    const host = fakeHost();
    const req = request({ main, sha: head(), env, ...t });
    await wait({ main, id: /** @type {string} */ (req?.id), env: { ...env, PORT: "9999" }, ...t, host });
    expect(host.loads).toBe(0);
    const log = join(landedDir(main), "web.preflight.log");
    expect(t.r.notices).toHaveLength(1);
    expect(t.r.notices[0]).toContain(log);
    expect(t.r.notices[0]).toContain("exit 3");
    expect(readFileSync(log, "utf8")).toContain("broken build");
    const vars = readFileSync(join(main, "preflight-env.txt"), "utf8").split("\n");
    expect(vars.some((v) => v.startsWith("PORT="))).toBe(false);
    expect(vars).toContain("RISA_PREFLIGHT=1");
    expect(vars).toContain("RISA_SERVICE=web");
  });

  it("on a failing need, notifies with the need and restarts nothing", async () => {
    declare({ needs: ["false"], preflight: "true" });
    const t = recorder();
    const host = fakeHost();
    const req = request({ main, sha: head(), env, ...t });
    await wait({ main, id: /** @type {string} */ (req?.id), env, ...t, host });
    expect(host.loads).toBe(0);
    expect(t.r.notices[0]).toContain("`false` failed");
  });

  it("leaves a service already up on HEAD alone", async () => {
    mkdirSync(landedDir(main), { recursive: true });
    writeFileSync(join(landedDir(main), "web.json"), JSON.stringify({ startedAt: 1, sha: head() }));
    const t = recorder();
    const host = fakeHost([label]);
    const req = request({ main, sha: head(), env, ...t });
    const r = await wait({ main, id: /** @type {string} */ (req?.id), env, ...t, host });
    expect(r).toEqual({ restarted: [], stopped: false });
    expect(host.loads).toBe(0);
    expect(t.r.notices).toEqual([]);
  });

  /** A landing of web (and worker, with no health) whose wait runs on a fake clock. */
  async function land(/** @type {Record<string, any>} */ web, /** @type {Record<string, any>} */ opts = {}) {
    config.services = { web: { command: "true", ...web }, worker: { command: "true" } };
    writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
    optIn({ web: { port: 5175, restartOnLand: true }, worker: { port: 5176, restartOnLand: true } });
    mkdirSync(landedDir(main), { recursive: true });
    writeFileSync(join(landedDir(main), "web.json"), JSON.stringify({ startedAt: 1, sha: "0".repeat(40) }));
    const t = recorder();
    const host = opts.host ?? fakeHost([label]);
    const sleep = async (/** @type {number} */ ms) => {
      await t.sleep(ms);
      opts.onSleep?.(t.clock() / 1000 - 60, host);
    };
    const req = request({ main, sha: head(), env, ...t });
    const id = /** @type {string} */ (req?.id);
    const r = await wait({ main, id, env: { ...env, ...opts.env }, ...t, sleep, now: t.clock, host });
    const of = (/** @type {string} */ name) => t.r.notices.filter((n) => n.includes(name));
    return { r, host, web: of("web"), order: t.r.notices, waited: t.clock() / 1000 - 60 };
  }

  it("reports a service healthy only after 30 s as restarted, as soon as it is healthy", async () => {
    const ok = join(root, "healthy");
    const { web, waited } = await land(
      { health: `test -f "${ok}"` },
      { onSleep: (/** @type {number} */ s) => s >= 40 && writeFileSync(ok, "") },
    );
    expect(web).toEqual([lineWith("restarted web", head().slice(0, 7))]);
    expect(waited).toBe(40);
  });

  it("reports one never healthy once, at the bound, and restarts the next service meanwhile", async () => {
    const { r, host, web, order, waited } = await land(
      { health: "exit 1" },
      { env: { RISA_SERVICE_HEALTH_WAIT_S: "50" } },
    );
    expect(r).toEqual({ restarted: ["web", "worker"], stopped: false });
    expect(host.loads).toBe(2);
    expect(web).toEqual([lineWith("web", head().slice(0, 7), /\b(?:not|isn't)\b.*\bhealthy\b/)]);
    expect(order.at(-1)).toBe(web[0]);
    expect(waited).toBe(50);
  });

  it("stops waiting early for a service whose unit and process are gone", async () => {
    const { web, waited } = await land(
      { health: "exit 1" },
      {
        onSleep: (/** @type {number} */ s, /** @type {ReturnType<typeof fakeHost>} */ h) =>
          s >= 4 && h.unload(label),
      },
    );
    expect(web).toHaveLength(1);
    expect(waited).toBeLessThan(60);
  });

  it("posts nothing for a service still starting when a newer landing comes", async () => {
    const { r, web, waited } = await land(
      { health: "exit 1" },
      {
        onSleep: (/** @type {number} */ s) =>
          s >= 10 && writeFileSync(join(landedDir(main), "landed.json"), '{"id":"newer","sha":"x","at":1}'),
      },
    );
    expect(r.stopped).toBe(true);
    expect(web).toEqual([]);
    expect(waited).toBe(10);
  });
});

describe("wait, with the release its landing named (RISA-3551)", () => {
  for (const [where, folder] of /** @type {const} */ ([
    ["beside jobs' code", ["loops", "jobs"]],
    ["where older releases keep it", ["loops"]],
  ]))
    it(`writes a unit whose runner is that release's service-run.sh, ${where}`, async () => {
      const named = join(root, "releases", "v9.8.7");
      mkdirSync(join(named, ...folder), { recursive: true });
      writeFileSync(join(named, ...folder, "service-run.sh"), "");
      const t = recorder();
      const host = fakeHost();
      const req = request({ main, sha: head(), rootFrom: `echo "${named}"`, env, ...t });
      const r = await wait({ main, id: /** @type {string} */ (req?.id), env, ...t, host });
      expect(r.restarted).toEqual(["web"]);
      expect(readFileSync(host.fileOf(label), "utf8")).toContain(
        `<string>${join(named, ...folder, "service-run.sh")}</string>`,
      );
    });
});

describe("wait, on launchd refusing a bootstrap (RISA-3299)", () => {
  /**
   * Three loaded services under a stub launchctl whose bootstrap of worker-a fails with
   * error 5 FAILS times; the busy window is 0, so each load is one bootstrap.
   */
  async function landWith(/** @type {number} */ fails, /** @type {NodeJS.ProcessEnv} */ extra = {}) {
    const names = ["web", "worker-a", "worker-b"];
    config.services = Object.fromEntries(names.map((n) => [n, { command: "true" }]));
    writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
    optIn(Object.fromEntries(names.map((n, i) => [n, { port: 5175 + i, restartOnLand: true }])));
    const labels = names.map((n) => `com.${config.name}.service-${n}`);
    const state = join(root, "launchd");
    mkdirSync(state);
    for (const l of labels) writeFileSync(join(state, `${l}.loaded`), "");
    writeFileSync(join(state, `${labels[1]}.fail`), String(fails));
    const launchctl = join(root, "launchctl");
    writeFileSync(
      launchctl,
      `#!/bin/bash
s="${state}"
case $1 in
  bootstrap) l=$(basename "$3" .plist)
    if [ -f "$s/$l.fail" ] && [ "$(cat "$s/$l.fail")" -gt 0 ]; then
      echo $(($(cat "$s/$l.fail") - 1)) > "$s/$l.fail"
      echo "Bootstrap failed: 5: Input/output error" >&2; exit 5
    fi
    touch "$s/$l.loaded" ;;
  bootout) rm -f "$s/\${2##*/}.loaded" ;;
  print) [ -f "$s/\${2##*/}.loaded" ] ;;
esac
`,
    );
    chmodSync(launchctl, 0o755);
    const launchd = {
      ...env,
      ...extra,
      RISA_LAUNCHCTL: launchctl,
      RISA_LAUNCH_AGENTS_DIR: join(root, "agents"),
      RISA_LAUNCHD_SETTLE_MS: "0",
    };
    const t = recorder();
    const req = request({ main, sha: head(), env: launchd, ...t });
    const r = await wait({ main, id: /** @type {string} */ (req?.id), env: launchd, ...t });
    const loaded = labels.map((l) => existsSync(join(state, `${l}.loaded`)));
    return { r, loaded, down: t.r.notices.filter((n) => n.includes("not restarted")) };
  }

  it("tries a refused service again after the others, and posts nothing when it then loads", async () => {
    const { r, loaded, down } = await landWith(1);
    expect(r).toEqual({ restarted: ["web", "worker-b", "worker-a"], stopped: false });
    expect(loaded).toEqual([true, true, true]);
    expect(down).toEqual([]);
  });

  it("posts one notice naming a service refused both times, with launchctl's message", async () => {
    const { r, loaded, down } = await landWith(2);
    expect(r.restarted).toEqual(["web", "worker-b"]);
    expect(loaded).toEqual([true, false, true]);
    expect(down).toHaveLength(1);
    expect(down[0]).toEqual(lineWith("worker-a", "not restarted", "5: Input/output error"));
  });

  it("unloads nothing when a restart fails before its load, and posts each at once", async () => {
    // The services folder is a file: writing each unit fails before any bootout.
    const services = join(root, "services-file");
    writeFileSync(services, "");
    const { r, loaded, down } = await landWith(0, { RISA_SERVICES_DIR: services });
    expect(r.restarted).toEqual([]);
    expect(loaded).toEqual([true, true, true]);
    expect(down).toHaveLength(3);
  });
});

describe("the CLI", () => {
  it("request writes the request without a spawn, and --skip pipes its text to --notify's command", () => {
    const told = join(root, "told");
    const run = (/** @type {string[]} */ args) =>
      spawnSync(
        "node",
        [CLI, "request", "--main", main, "--sha", head(), "--notify", 'cat >> "$TOLD"', ...args],
        {
          encoding: "utf8",
          env: { ...env, RISA_SERVICE_LANDED_NO_SPAWN: "1", TOLD: told },
        },
      );
    const a = run([]);
    expect(a.status).toBe(0);
    expect(a.stdout).toContain("web");
    expect(readLanded(main)).toMatchObject({ sha: head(), notify: 'cat >> "$TOLD"' });
    expect(existsSync(told)).toBe(false);
    const b = run(["--skip", "off the trunk"]);
    expect(b.status).toBe(0);
    expect(readFileSync(told, "utf8")).toContain("off the trunk");
    // One it couldn't write is no request made: who asks again by it must hear so (RISA-6403).
    rmSync(landedDir(main), { recursive: true, force: true });
    writeFileSync(landedDir(main), "");
    expect(run([]).status).toBe(1);
  });
});
