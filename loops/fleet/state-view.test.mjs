// `risa db state` (loops/fleet/state-view.ts stateView, renderState, and loops/store/db-cli.ts state):
// made-up facts rows, and the command as a child process on a hub (freshHub: a test Postgres
// database, else a PGlite folder; another, with { migrate: false }, migrated short of the facts table).
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.mjs";
import { OPS } from "../store/hub-ops.mjs";
import { FACTS_SCHEMA } from "./state-facts.ts";
import { renderState, stateView } from "./state-view.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const at = (/** @type {number} */ sec) => new Date(Date.parse(T0) + sec * 1000).toISOString();
const NOW = at(30);

// Fictional machines, accounts and logins.
const tender = (machine, release, seenAt = at(10)) => ({
  machine,
  kind: "tender",
  key: "tender",
  fact: { release, pid: 4101, startedAt: T0, scanSec: 5 },
  seenAt,
});
const session = (machine, pid, account, over = {}) => ({
  machine,
  kind: "session",
  key: String(pid),
  fact: {
    pid,
    startedAt: T0,
    account,
    project: "bakery",
    name: "ovens",
    kind: "loop",
    topic: "sourdough",
    dir: "/home/baker/bakery",
    state: "busy",
    since: null,
    risa: true,
    ...over,
  },
  seenAt: at(10),
});
const account = (machine, name, fingerprint, over = {}) => ({
  machine,
  kind: "account",
  key: name,
  fact: {
    name,
    fingerprint,
    loggedIn: fingerprint !== null,
    plan: "max",
    fiveHour: null,
    sevenDay: null,
    stalledUntil: null,
    readAt: T0,
    headroom: null,
    sessions: 0,
    ...over,
  },
  seenAt: at(10),
});
const FP_A = "0123456789abcdef";
const FP_B = "fedcba9876543210";

describe("stateView", () => {
  it("gives a block per machine with its sessions, accounts and its tender's release and age", () => {
    const rows = [
      account("galley", "pastry", FP_A, { sessions: 1 }),
      session("galley", 4207, "pastry"),
      tender("galley", "0.9.0"),
      account("pantry", "dough", FP_B),
      session("pantry", 5100, "dough", { risa: false, project: null, name: null, kind: null, topic: null }),
      session("pantry", 5011, "dough", { state: "idle" }),
      tender("pantry", "0.8.2", at(25)),
    ];
    const view = stateView(rows, NOW);
    expect(view.machines.map((m) => m.name)).toEqual(["galley", "pantry"]);
    const [galley, pantry] = view.machines;
    expect(galley.tender).toMatchObject({ release: "0.9.0", ageSec: 20 });
    expect(pantry.tender).toMatchObject({ release: "0.8.2", ageSec: 5 });
    expect(galley.sessions.map((s) => s.pid)).toEqual([4207]);
    expect(pantry.sessions.map((s) => s.pid)).toEqual([5011, 5100]);
    expect(galley.accounts.map((a) => a.name)).toEqual(["pastry"]);
    expect(view.logins).toEqual([]);
    expect(view.problems).toEqual([]);
    const text = renderState(view);
    expect(text).toContain("galley: tender 0.9.0, facts 20 s old");
    expect(text).toContain("pantry: tender 0.8.2, facts 5 s old");
    expect(text).toContain("4207  busy  pastry  bakery ovens (loop sourdough)");
    expect(text).toContain("5100  busy  dough  not Risa's");
    expect(text.split("\n").at(-1)).toBe("no problems");
  });

  it("joins one fingerprint under one name on two machines into one login with the fuller reading, no problem", () => {
    const rows = [
      account("galley", "pastry", FP_A, {
        fiveHour: { percent: 80, resetsAt: at(3600) },
        sevenDay: { percent: 20, resetsAt: at(86400) },
      }),
      tender("galley", "0.9.0"),
      account("pantry", "pastry", FP_A, {
        fiveHour: { percent: 10, resetsAt: at(7200) },
        sevenDay: { percent: 25, resetsAt: at(86400) },
      }),
      tender("pantry", "0.9.0"),
    ];
    const view = stateView(rows, NOW);
    expect(view.logins).toEqual([
      {
        fingerprint: FP_A,
        holders: [
          { machine: "galley", name: "pastry" },
          { machine: "pantry", name: "pastry" },
        ],
        fiveHour: { percent: 10, resetsAt: at(7200) },
        sevenDay: { percent: 25, resetsAt: at(86400) },
      },
    ]);
    expect(view.problems).toEqual([]);
    expect(renderState(view)).toContain(`${FP_A}  pastry on galley, pastry on pantry  5h 10%`);
  });

  it("names two-logins, shared-login and logged-out problems", () => {
    const rows = [
      account("galley", "pastry", FP_A),
      account("galley", "crumb", FP_B),
      account("galley", "rye", null),
      tender("galley", "0.9.0"),
      account("pantry", "pastry", FP_B),
      tender("pantry", "0.9.0"),
    ];
    const { problems } = stateView(rows, NOW);
    expect(problems.map((p) => p.kind).sort()).toEqual(["logged-out", "shared-login", "two-logins"]);
    expect(problems.find((p) => p.kind === "two-logins")).toMatchObject({
      name: "pastry",
      fingerprints: [FP_A, FP_B],
      machines: ["galley", "pantry"],
    });
    expect(problems.find((p) => p.kind === "shared-login")).toMatchObject({
      fingerprint: FP_B,
      names: ["crumb", "pastry"],
      machines: ["galley", "pantry"],
    });
    expect(problems.find((p) => p.kind === "logged-out")).toMatchObject({ machine: "galley", name: "rye" });
    const text = renderState(stateView(rows, NOW));
    expect(text).toContain(`two-logins: account pastry holds 2 logins: ${FP_A} on galley; ${FP_B} on pantry`);
    expect(text).toContain(`shared-login: login ${FP_B} is under 2 names: crumb, pastry (on galley, pantry)`);
    expect(text).toContain("logged-out: account rye on galley is logged out");
    expect(text).not.toContain("no problems");
  });

  it("shows a machine with sessions and no tender row as its tender missing", () => {
    const view = stateView([session("galley", 4207, "pastry")], NOW);
    expect(view.machines[0].tender).toBeNull();
    expect(renderState(view)).toContain("galley: tender missing");
  });

  it("with no rows says no tender is publishing, and the view is empty", () => {
    const view = stateView([], NOW);
    expect(view).toEqual({ machines: [], logins: [], problems: [] });
    expect(renderState(view)).toMatch(/no tender is publishing/);
  });
});

const DB_CLI = fileURLToPath(new URL("../store/db-cli.ts", import.meta.url));

/** `db-cli.ts ARGS` in a child with HUB as its hub URL (none when undefined). */
function db(/** @type {string[]} */ args, /** @type {string | undefined} */ hub) {
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: "galley",
    RISA_INBOX_STORE: testTempDir("state-view-store-"),
    HOME: testTempDir("state-view-home-"),
  };
  delete env.RISA_HUB_URL;
  if (hub !== undefined) env.RISA_HUB_URL = hub;
  const r = runGroup(process.execPath, [DB_CLI, ...args], { encoding: "utf8", env, limit: 60 });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

describe("risa db state", () => {
  let dropHub = async () => {};
  afterAll(() => dropHub());

  it("prints a hub's published facts as the view with --json", async () => {
    const fresh = await freshHub(join(testTempDir("state-view-hub-"), "hub"));
    dropHub = fresh.drop;
    const { url } = fresh;
    const hub = await connect(url);
    try {
      for (const [machine, facts] of [
        [
          "galley",
          [tender("galley", "0.9.0"), session("galley", 4207, "pastry"), account("galley", "pastry", FP_A)],
        ],
        ["pantry", [tender("pantry", "0.9.0"), account("pantry", "pastry", FP_A)]],
      ])
        await OPS["facts.publish"](hub, {
          machine,
          facts: facts.map(({ kind, key, fact }) => ({ kind, key, fact })),
          ttlSec: 3600,
        });
    } finally {
      await hub.end();
    }
    const r = db(["state", "--json"], url);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    const view = JSON.parse(r.out);
    expect(
      view.machines.map((m) => [m.name, m.tender.release, m.sessions.length, m.accounts.length]),
    ).toEqual([
      ["galley", "0.9.0", 1, 1],
      ["pantry", "0.9.0", 0, 1],
    ]);
    expect(view.logins.map((l) => l.fingerprint)).toEqual([FP_A]);
    expect(view.problems).toEqual([]);
    const text = db(["state"], url);
    expect(text.status).toBe(0);
    expect(text.out).toContain("galley: tender 0.9.0");
  });

  it("exits 1 with no hub URL, and 2 on --dry-run or --back", () => {
    const none = db(["state"], "");
    expect(none.status).toBe(1);
    expect(none.err).toMatch(/no hub configured/);
    expect(db(["state", "--dry-run"], "").status).toBe(2);
    expect(db(["state", "--back"], "").status).toBe(2);
  });

  it("on a hub migrated short of the facts table names risa db migrate and exits 1", async () => {
    const dir = testTempDir("state-view-migrations-");
    mkdirSync(dir, { recursive: true });
    for (const f of migrationFiles().filter((f) => f.n < FACTS_SCHEMA))
      copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const old = await freshHub(join(testTempDir("state-view-old-"), "hub"), undefined, { migrate: false });
    onTestFinished(() => old.drop());
    const { url } = old;
    const hub = await connect(url);
    try {
      await migrate(hub, { dir });
    } finally {
      await hub.end();
    }
    const r = db(["state", "--json"], url);
    expect(r.status).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("risa db migrate");
  });
});
