// The coordinator's keep-alive (agent-roles): dispatch/keep-alive.ts keptKinds and the decision for
// the `coordinator` kind, and dispatch.mjs's tick on dispatch-fixture.mjs's throwaway repo:
// kept beside the tender only with a hub configured (a PGlite URL nothing connects to on a dry run; a migrated hub for a live tick), the
// open through the stub opener, the work switch, a live record, another machine's lead and the
// session cap.
import { cpSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { COORDINATOR_KIND, KEPT_KINDS, keptKinds } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/live-backend.ts";
import { keepAliveDecision } from "./keep-alive.ts";
import { createRequest } from "../sessions/request-store.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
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
  copyHub,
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
    keepAliveDecision({ kinds: keptKinds({}, { hub: true }), now: NOW, ...facts }).find(
      (d) => d.kind === "coordinator",
    );

  it("opens it with no live coordinator record", () => {
    expect(coordinator()).toEqual({
      stands: "free",
      kind: "coordinator",
      action: "open",
      why: "no live coordinator session",
      deaths: 0,
    });
  });

  it("waits with a reason in unready, and stays stopped once told", () => {
    expect(coordinator({ unready: { coordinator: "another machine leads" } })).toMatchObject({
      action: "none",
      why: "another machine leads",
    });
    expect(coordinator({ keep: { coordinator: { stopped: true } } })).toMatchObject({
      action: "none",
      why: expect.stringMatching(/\bstopped\b/),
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
    expect(out).toMatch(/keep-alive coordinator: .*switch is off/);
  });

  it("opens none with a live coordinator record", () => {
    mkdirSync(sessions, { recursive: true });
    // A live coordinator: this test's own process, started when it did (liveness.ts isLive).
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

  it("isn't counted against the session cap", () => {
    createRequest(join(loops, ".requests"), { name: "notes", now: T0 * 1000 });
    const out = ok(["--dry-run"], { ...hub(), RISA_MAX_BACKLOG_SESSIONS: "2" });
    expect(out).toContain(WOULD);
    expect(out).toEqual(lineWith(/session request \S+: .*\bbacklog-notes\b.*\b1 of 2\b/));
  });

  it("waits with the backlog session while another machine has their seats, and opens once those have lapsed", () => {
    const AWAY = "it sits on galileo";
    // Fleet's door as the lead step reads it: seats held by the fictional machine galileo.
    let lapsed = false;
    const home = {
      INBOX_LEAD: "inbox",
      targetOf: () => ({ store: {}, project: "fixture" }),
      inboxKeeper: () => null,
      // Both the dispatcher's seat and each standing session's are galileo's.
      seatsNow: () => ({
        seats: ["dispatcher", "coordinator", "tender", "backlog"].map((role) => ({
          ...{ project: "fixture", role, machine: "galileo", launch: "l1", number: 1 },
          ...{ lapsed, yielded: false, yieldWhy: null },
        })),
      }),
      leadsNow: () => ({ fixture: { project: "fixture", machine: "galileo", lapsed } }),
    };
    const { pathsOf, tick } = createRequire(import.meta.url)(scripts("dispatch.mjs"));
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
      // galileo's seats lapsed: this machine's next tick takes it, and the standing sessions open here.
      lapsed = true;
      const taken = tick(pathsOf(main, e), { dryRun: true, env: e, say: () => {}, home }).lines.join("\n");
      expect(taken).toContain(WOULD);
      expect(taken).not.toContain(AWAY);
    } finally {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  // Last: with the hub's modules copied in, each tick after it is a process of its own (the fixture's ok()).
  it("opens `open-session.sh coordinator` once, as a managed coordinator record", async () => {
    // A live tick reads the hub (the dispatch pause): the hub child in the fixture's copy, with its
    // migrations and packages.
    const { url, drop } = await freshHub(join(root, "live-hub"));
    onTestFinished(drop);
    copyHub();
    cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
    const live = { ...hub(), RISA_HUB_URL: url, RISA_MACHINE_NAME: "galley" };
    expect(ok(["--once"], live)).toContain("keep-alive coordinator: open");
    expect(coordinatorOpens()).toEqual([["coordinator"]]);
    expect(dstate().pauseFollower).toBe("galley"); // the hub did answer
    ok(["--once"], live);
    expect(coordinatorOpens()).toHaveLength(1);
  });
});
