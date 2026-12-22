// Serve lines (service-serve.ts): serveReport against fixture `tailscale serve status
// --json`, readServe against a stub tailscale (RISA_TAILSCALE), and `risa service
// status` printing a funnel warning while still exiting 0. Every tailscale here is a
// stub in a temp dir; nothing reads the real tailscale, ~/.risa or ~/Library.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { FOUND_FIXTURE } from "../test-support/test-env.mjs";
import { SERVE_MISSING, SERVE_UNKNOWN, readServe, serveCheck, serveReport } from "./service-serve.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./service-cli.ts", import.meta.url).pathname;
const HOST = "sample.tail0000.ts.net";

/** A serve config: https on 443 to 5175, /api on 443 to 5176, and tcp 5432. */
const SERVED = {
  TCP: { 443: { HTTPS: true }, 5432: { TCPForward: "127.0.0.1:5432" } },
  Web: {
    [`${HOST}:443`]: {
      Handlers: { "/": { Proxy: "http://127.0.0.1:5175" }, "/api": { Proxy: "http://127.0.0.1:5176" } },
    },
  },
};
const web = {
  port: 5175,
  serve: [
    "https:443 -> http://127.0.0.1:5175",
    "https:443/api ->  http://127.0.0.1:5176",
    "tcp:5432 -> tcp://127.0.0.1:5432",
  ],
};

const stub = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ body) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
};
/** A stub tailscale printing JSON for `serve status --json`, and failing otherwise. */
const tailscale = (/** @type {string} */ dir, /** @type {any} */ json) => {
  writeFileSync(join(dir, "serve.json"), JSON.stringify(json));
  return stub(
    join(dir, "bin"),
    "tailscale",
    `[ "$*" = "serve status --json" ] || exit 9\ncat "${join(dir, "serve.json")}"`,
  );
};

describe("serveReport", () => {
  it("has no warnings with every line served", () => {
    expect(serveReport(web, SERVED)).toEqual([]);
  });

  it("warns on a missing line", () => {
    expect(serveReport({ port: 5177, serve: ["https:8443 -> http://127.0.0.1:5177"] }, SERVED)).toEqual([
      "missing serve line https:8443 -> http://127.0.0.1:5177",
    ]);
    expect(serveReport(web, {})).toEqual(
      web.serve.map((l) => `missing serve line ${l.replace(/\s+/g, " ")}`),
    );
  });

  it("warns on another target on the same port", () => {
    const moved = structuredClone(SERVED);
    moved.Web[`${HOST}:443`].Handlers["/"].Proxy = "http://127.0.0.1:3000";
    expect(serveReport({ port: 5175, serve: [web.serve[0]] }, moved)).toEqual([
      "serve on :443 differs: https:443 -> http://127.0.0.1:3000; https:443/api -> http://127.0.0.1:5176",
    ]);
  });

  it("warns on funnel enabled for a port the service serves, not another", () => {
    const funnel = { ...SERVED, AllowFunnel: { [`${HOST}:443`]: true, [`${HOST}:10000`]: true } };
    expect(serveReport(web, funnel)).toEqual([`funnel is on for ${HOST}:443`]);
  });

  it("warns a service with no serve lines only of funnel to its own port", () => {
    const own = { TCP: { 5175: { TCPForward: "127.0.0.1:5175" } } };
    expect(serveReport({ port: 5175, serve: [] }, own)).toEqual([]);
    expect(serveReport({ port: 5175 }, { ...own, AllowFunnel: { [`${HOST}:5175`]: true } })).toEqual([
      `funnel is on for ${HOST}:5175`,
    ]);
    expect(serveReport({ port: 5175 }, { ...SERVED, AllowFunnel: { [`${HOST}:443`]: true } })).toEqual([]);
  });
});

describe("readServe", () => {
  it("returns the JSON from a stub tailscale", () => {
    const dir = realpathSync(testTempDir("serve-read-"));
    expect(readServe({ ...process.env, RISA_TAILSCALE: tailscale(dir, SERVED) })).toEqual(SERVED);
  });

  it("returns SERVE_MISSING with no binary, and null on a failure and past its bound", () => {
    const dir = realpathSync(testTempDir("serve-read-"));
    expect(readServe({ ...process.env, RISA_TAILSCALE: join(dir, "missing") })).toBe(SERVE_MISSING);
    expect(readServe({ ...process.env, RISA_TAILSCALE: stub(dir, "fails", "exit 1") })).toBeNull();
    // Past its bound it reads null: unbounded, the slow stub would print its JSON.
    writeFileSync(join(dir, "slow.json"), JSON.stringify(SERVED));
    const late = "setTimeout(() => process.stdout.write(require('fs').readFileSync(process.argv[1])), 5000)";
    const slow = stub(dir, "slow", `exec node -e "${late}" "${join(dir, "slow.json")}"`);
    expect(readServe({ ...process.env, RISA_TAILSCALE: slow }, { boundMs: 300 })).toBeNull();
  });

  it("is not read for an empty service list, and unknown when it can't be", () => {
    let reads = 0;
    const read = () => (reads++, null);
    expect(serveCheck([], { read })).toEqual({ warnings: new Map(), unknown: false });
    expect(reads).toBe(0);
    expect(serveCheck([{ name: "a", ...web }], { read }).unknown).toBe(true);
    expect(serveCheck([{ name: "a", port: 5175, serve: [] }], { read }).unknown).toBe(true);
  });

  it("is read for a service with no serve lines: funnel to its port warns, a plain serve doesn't", () => {
    const plain = { TCP: { 5175: { TCPForward: "127.0.0.1:5175" } } };
    const funnel = { ...plain, AllowFunnel: { [`${HOST}:5175`]: true } };
    const a = { name: "a", port: 5175, serve: [] };
    expect(serveCheck([a], { read: () => funnel })).toEqual({
      warnings: new Map([["a", [`funnel is on for ${HOST}:5175`]]]),
      unknown: false,
    });
    expect(serveCheck([a], { read: () => plain })).toEqual({
      warnings: new Map([["a", []]]),
      unknown: false,
    });
  });

  it("is quiet with no tailscale binary and no serve lines, unknown with serve lines", () => {
    const dir = realpathSync(testTempDir("serve-check-"));
    const env = { ...process.env, RISA_TAILSCALE: join(dir, "missing") };
    expect(
      serveCheck(
        [
          { name: "a", port: 5175, serve: [] },
          { name: "b", port: 5176 },
        ],
        { env },
      ),
    ).toEqual({
      warnings: new Map(),
      unknown: false,
    });
    expect(
      serveCheck(
        [
          { name: "a", port: 5175 },
          { name: "b", ...web },
        ],
        { env },
      ),
    ).toEqual({
      warnings: new Map(),
      unknown: true,
    });
  });
});

describe("risa service status with serve lines", () => {
  /** A main checkout declaring web (healthy), opted in with WEB's serve lines, up on a stub launchctl. */
  const setup = (/** @type {any} */ served) => {
    const root = realpathSync(testTempDir("serve-cli-"));
    const main = join(root, "main");
    mkdirSync(main);
    const git = (/** @type {string[]} */ a) =>
      spawnSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
        encoding: "utf8",
      });
    git(["init", "-q"]);
    git(["commit", "-q", "--allow-empty", "-m", "first"]);
    const sha = git(["rev-parse", "HEAD"]).stdout.trim();
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.services = { web: { command: "node web.mjs", health: "true" } };
    writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
    writeFileSync(
      join(root, "services.json"),
      JSON.stringify({ repos: [{ path: main, services: { web } }] }),
    );
    mkdirSync(join(main, ".loops", ".services"), { recursive: true });
    writeFileSync(
      join(main, ".loops", ".services", "web.json"),
      JSON.stringify({ startedAt: new Date().toISOString(), sha }),
    );
    const launchctl = stub(
      join(root, "sbin"),
      "launchctl",
      `case $1 in print) printf '%s\\n' "$2 = {" "	pid = 4242" "}" ;; *) exit 0 ;; esac`,
    );
    const env = {
      ...process.env,
      HOME: join(root, "home"),
      ...FOUND_FIXTURE,
      RISA_SERVICES_CONFIG: join(root, "services.json"),
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
      RISA_LAUNCHCTL: launchctl,
      RISA_TAILSCALE: served === undefined ? join(root, "no-tailscale") : tailscale(root, served),
    };
    delete env.CLAUDECODE;
    return (/** @type {string[]} */ args) =>
      spawnSync("node", [CLI, ...args], { cwd: main, encoding: "utf8", env });
  };

  it("prints the funnel warning under the service's line and still exits 0", () => {
    const r = setup({ ...SERVED, AllowFunnel: { [`${HOST}:443`]: true } })(["status"]);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^web {2}:5175 {2}up \d+s {2}healthy {2}current$/);
    expect(lines[1]).toBe(`  funnel is on for ${HOST}:443`);
  });

  it("prints serve unknown once with no tailscale, still exiting 0", () => {
    const r = setup(undefined)(["status"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trimEnd().split("\n").slice(1)).toEqual([SERVE_UNKNOWN]);
  });
});
