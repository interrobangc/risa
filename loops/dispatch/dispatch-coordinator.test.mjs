// The coordinator's keep-alive (agent-roles): dispatch/keep-alive.mjs keptKinds and the decision for
// the `coordinator` kind, and dispatch.mjs's tick on dispatch-fixture.mjs's throwaway repo:
// kept beside the tender only with a hub configured (a PGlite URL nothing connects to on a dry run; a migrated hub for a live tick), the
// open through the stub opener, the work switch, a live record, a blocked home and the
// session cap.
import { cpSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  COORDINATOR_KIND,
  KEPT_KINDS,
  hasRemoteControl,
  hubConfigured,
  keepAliveDecision,
  keptKinds,
} from "./keep-alive.mjs";
import { createRequest } from "../sessions/session-requests.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import {
  dstate,
  env,
  loops,
  main,
  ok,
  openCalls,
  root,
  scripts,
  sessions,
  T0,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

const NOW = Date.parse("2026-12-01T12:00:00Z");

describe("keptKinds", () => {
  it("lists the coordinator with a hub and not without", () => {
    expect(COORDINATOR_KIND).toBe("coordinator");
    expect(keptKinds({}, { hub: true })).toEqual([...KEPT_KINDS, "tender", "coordinator"]);
    expect(keptKinds({ RISA_TENDER: "off" }, { hub: true })).toEqual([...KEPT_KINDS, "coordinator"]);
    expect(keptKinds({})).not.toContain("coordinator");
    expect(keptKinds({}, { hub: false })).not.toContain("coordinator");
    // The drain ends it at a usage limit like the tender: it isn't among the kinds it spares.
    expect(KEPT_KINDS).not.toContain("coordinator");
  });
});

describe("hubConfigured", () => {
  it("reads RISA_HUB_URL first (empty: none), else the machine config's hub.url", () => {
    expect(hubConfigured({ RISA_HUB_URL: "pglite:/tmp/x", RISA_MACHINE_CONFIG: "" })).toBe(true);
    expect(hubConfigured({ RISA_HUB_URL: "", RISA_MACHINE_CONFIG: "" })).toBe(false);
    expect(hubConfigured({ RISA_MACHINE_CONFIG: "" })).toBe(false);
    const withHub = join(root, "machine-hub.json");
    writeFileSync(withHub, JSON.stringify({ repos: [{ path: main }], hub: { url: "pglite:/tmp/x" } }));
    expect(hubConfigured({ RISA_MACHINE_CONFIG: withHub })).toBe(true);
    expect(hubConfigured({ RISA_MACHINE_CONFIG: withHub, RISA_HUB_URL: "" })).toBe(false);
    const bad = join(root, "machine-bad.json");
    writeFileSync(bad, "not json");
    expect(hubConfigured({ RISA_MACHINE_CONFIG: bad })).toBe(false);
  });
});

describe("keepAliveDecision for the coordinator", () => {
  const coordinator = (/** @type {Record<string, any>} */ facts = {}) =>
    keepAliveDecision({ kinds: keptKinds({}, { hub: true }), processes: [], now: NOW, ...facts }).find(
      (d) => d.kind === "coordinator",
    );

  it("opens it with no live coordinator record", () => {
    expect(coordinator()).toEqual({
      kind: "coordinator",
      action: "open",
      why: "no live coordinator session",
      deaths: 0,
    });
  });

  it("finds one opened by hand under its project's Remote Control name, and not another project's", () => {
    const args = "claude --model opus --remote-control coordinator (bakery) You are";
    expect(hasRemoteControl(args, "coordinator", "claude", "bakery")).toBe(true);
    expect(hasRemoteControl(args, "coordinator", "claude", "dairy")).toBe(false);
    expect(coordinator({ processes: [args], project: "bakery" })).toMatchObject({
      action: "none",
      why: "live, opened by hand",
    });
    expect(coordinator({ processes: [args], project: "dairy" })).toMatchObject({ action: "open" });
  });

  it("waits with a reason in unready, and stays stopped once told", () => {
    expect(coordinator({ unready: { coordinator: "the home is elsewhere" } })).toMatchObject({
      action: "none",
      why: "the home is elsewhere",
    });
    expect(coordinator({ keep: { coordinator: { stopped: true } } })).toMatchObject({
      action: "none",
      why: "stopped until the dispatcher next starts",
    });
  });
});

describe("the coordinator's keep-alive tick", () => {
  const hub = () => ({ RISA_KEEP_SESSIONS: "on", RISA_HUB_URL: `pglite:${join(root, "hub")}` });
  const coordinatorOpens = () => openCalls().filter((c) => c[0] === "coordinator");
  const WOULD = "keep-alive coordinator: would open (no live coordinator session)";

  it("a dry run with a hub and the work switch on says it would open one, and opens nothing", () => {
    expect(ok(["--dry-run"], hub())).toContain(WOULD);
    expect(coordinatorOpens()).toEqual([]);
    expect(existsSync(join(sessions, "coordinator.json"))).toBe(false);
  });

  it("logs no coordinator with RISA_HUB_URL empty", () => {
    const out = ok(["--dry-run"], { ...hub(), RISA_HUB_URL: "" });
    expect(out).not.toContain("keep-alive coordinator");
    expect(out).toContain("keep-alive tender: would open");
  });

  it("opens none with the work switch off", () => {
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
    const out = ok(["--dry-run"], { ...hub(), RISA_MACHINE_CONFIG: machine });
    expect(out).not.toContain(WOULD);
    expect(out).toMatch(/keep-alive coordinator: the work switch is off/);
  });

  it("opens none with a live coordinator record", () => {
    mkdirSync(sessions, { recursive: true });
    // A live coordinator: this test's own process, started when it did (sessions.mjs isLive).
    writeFileSync(
      join(sessions, "coordinator.json"),
      JSON.stringify({
        kind: "coordinator",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
    const out = ok(["--dry-run"], hub());
    expect(out).toContain("keep-alive coordinator: live");
    expect(out).not.toContain(WOULD);
  });

  it("opens `open-session.sh coordinator` once, as a managed coordinator record", async () => {
    // A live tick reads the hub (the dispatch pause): the hub child in the fixture's copy, with its
    // migrations and packages.
    const { url, drop } = await freshHub(join(root, "live-hub"));
    onTestFinished(drop);
    copyLoops(main, { roots: ["loops/store/hub-ops.mjs"] });
    cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
    const live = { ...hub(), RISA_HUB_URL: url, RISA_MACHINE_NAME: "galley" };
    expect(ok(["--once"], live)).toContain("keep-alive coordinator: open (no live coordinator session)");
    expect(coordinatorOpens()).toEqual([["coordinator", "--background"]]);
    expect(dstate().pauseFollower).toBe("galley"); // the hub did answer
    ok(["--once"], live);
    expect(coordinatorOpens()).toHaveLength(1);
  });

  it("isn't counted against the session cap", () => {
    createRequest(join(loops, ".requests"), { name: "notes", now: T0 * 1000 });
    const out = ok(["--dry-run"], { ...hub(), RISA_MAX_BACKLOG_SESSIONS: "2" });
    expect(out).toContain(WOULD);
    expect(out).toMatch(/session request \S+: would open backlog-notes \(1 of 2 backlog sessions live\)/);
  });

  it("waits with the backlog session while the home is blocked", async () => {
    const AWAY = "the home is the fictional machine Galileo";
    const home = { homeTick: () => ({ lines: [], blocked: AWAY, inboxWhy: null, state: {} }) };
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, ...hub() };
    const saved = { ...process.env };
    const cwd = process.cwd();
    Object.assign(process.env, e);
    try {
      process.chdir(main);
      const out = tick(pathsOf(main, e), { dryRun: true, env: e, say: () => {}, home }).lines.join("\n");
      expect(out).toContain(`keep-alive backlog: ${AWAY}`);
      expect(out).toContain(`keep-alive coordinator: ${AWAY}`);
      expect(out).not.toContain(WOULD);
    } finally {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});
