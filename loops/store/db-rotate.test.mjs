// `risa db rotate` (loops/store/db-rotate.ts, fleet-state-3-3 slice 3) on a fictional hub's
// machine. One migrated in-memory PGlite stands in for the hub: the command's connect is
// hub-db's own, its opener mapping fictional `postgres://` URLs onto the PGlite, accepting
// those the hub's role currently takes and refusing the rest for their password. RUN stands
// in for psql: an `alter role … password` on its standard input changes which URL the hub
// takes. The machines' tenders are simulated between polls (the injected sleep). Homes,
// machines and passwords are fictional; no real hub, psql or tender is reached.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POLL_MS, rotate } from "./db-rotate.ts";
import { URL_FILE } from "./db-setup.ts";
import { connect, migrate } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import {
  NEXT_KEY,
  NEXT_KIND,
  NEXT_URL_FILE,
  TENDER_KIND,
  fingerprintOf,
  stage,
  stagedUrl,
  withPassword,
} from "./hub-rotate.ts";
import { markerText } from "./live-backend.ts";
import { hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { urlParts } from "./pg-tools.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { LOCK_DIR, takeRotateLock } from "./rotate-lock.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const OLD_PASS = "old-pass-3R";
const STAGED_PASS = "staged-pass-8L";
const URL1 = `postgres://fleet:${OLD_PASS}@100.64.9.9:5432/fleet`;
const URL2 = withPassword(URL1, STAGED_PASS);
const RELEASE = "0.9.0";
const TOOLS = "/opt/fictional/pg/bin";
const STORES = [{ store: { read: () => markerText(["claims", "machines"]) } }];

/** @type {any} */
let db;
beforeAll(async () => {
  db = await connect("pglite:");
  await migrate(db);
});
afterAll(async () => {
  await db?.end();
});
beforeEach(async () => {
  await db.query("delete from records where kind = any($1)", [[NEXT_KIND, TENDER_KIND, "machine"]]);
  await db.query("delete from machine_facts");
});

/** A fictional hub machine's home, machine.json's hub.url URL. */
function hubHome(url = URL1) {
  const home = testTempDir("db-rotate-");
  mkdirSync(join(home, ".risa"));
  const path = join(home, ".risa", "machine.json");
  writeFileSync(path, JSON.stringify({ repos: [], tags: ["harbor"], hub: { url } }));
  return { home, path, env: { HOME: home, RISA_MACHINE_NAME: "harbor" } };
}

/** This process's environment for a child, its hub and machine config ENV's alone. */
function childEnv(env) {
  const e = { ...process.env, ...env };
  delete e.RISA_HUB_URL;
  delete e.RISA_MACHINE_CONFIG;
  return e;
}

const hubUrlIn = (env) => hubUrlOf(loadMachineConfig({ env: { HOME: env.HOME } }), {});

/** The hub-next row, or null. */
const nextRow = async () =>
  (await OPS["records.list"](db, { kind: NEXT_KIND })).find((r) => r.key === NEXT_KEY)?.record ?? null;

/** A machine record, as a cutover writes one. */
const machineRecord = (m) => OPS["records.put"](db, { kind: "machine", key: m, record: { machine: m } });
const tenderRecord = (m, record = { release: RELEASE }) =>
  OPS["records.put"](db, { kind: TENDER_KIND, key: m, record });

/**
 * The hub, its role taking ACCEPT, and the machines' tenders (MACHINES: name → { release,
 * stages, switches }; a stager publishes the row's fingerprint as hubNext, a switcher its
 * rotated one as hubNow). EVENTS: each put of the hub-next row ({ put, hubUrl: machine.json's
 * at the time }) and each runner call ({ run }), in order. DOWN: every open fails as a hub
 * that doesn't answer. FAIL_CLEARS: that many of the first {} puts of the row fail.
 */
function world(
  env,
  { accept = [hubUrlIn(env)], machines = {}, down = false, runFails = false, failClears = 0 } = {},
) {
  let clearsLeft = failClears;
  const events = [];
  const runs = [];
  /** @type {Record<string, { next?: string, now?: string }>} */
  const held = {};
  const w = {
    accept,
    events,
    runs,
    out: /** @type {string[]} */ ([]),
    err: /** @type {string[]} */ ([]),
    clock: T0,
    open: async (url) => {
      if (down)
        throw Object.assign(new Error(`connect ECONNREFUSED 100.64.9.9:5432 (${url})`), {
          code: "ECONNREFUSED",
        });
      if (!w.accept.includes(url))
        throw Object.assign(new Error('password authentication failed for user "fleet"'), { code: "28P01" });
      return {
        query: async (text, params) => {
          if (params?.[0] === NEXT_KIND && params.length > 1) {
            const record = JSON.parse(params[2]);
            if (clearsLeft > 0 && Object.keys(record).length === 0) {
              clearsLeft -= 1;
              throw Object.assign(new Error("connection reset by the hub"), { code: "ECONNRESET" });
            }
            events.push({ put: record, hubUrl: hubUrlIn(env) });
          }
          return db.query(text, params);
        },
        exec: (s) => db.exec(s),
        tx: (fn) => db.tx(fn),
        end: async () => {},
      };
    },
    run: (cmd, args, opts) => {
      runs.push({ cmd, args, input: opts?.input });
      events.push({ run: true });
      if (runFails) return { status: 1, out: "", err: 'psql: error: role "fleet" is locked' };
      const pw = opts?.input?.match(/password '(.*)';/)?.[1];
      if (pw) w.accept = [withPassword(URL1, pw)];
      return { status: 0, out: "", err: "" };
    },
    /** The tenders scan: each publishes its tender fact. */
    tick: async () => {
      const row = await nextRow();
      for (const [m, spec] of Object.entries(machines)) {
        const h = (held[m] ??= {});
        if (spec.stages && typeof row?.password === "string") h.next = row.fingerprint;
        if (spec.switches && row?.rotated && row.rotated === h.next) h.now = h.next;
        await publishFacts(db, {
          machine: m,
          ttlSec: 60,
          facts: [
            {
              kind: "tender",
              key: "tender",
              fact: {
                release: spec.release ?? RELEASE,
                ...(h.next ? { hubNext: h.next } : {}),
                ...(h.now ? { hubNow: h.now } : {}),
              },
            },
          ],
        });
      }
    },
  };
  return w;
}

/** Run the command in W; returns its exit code, every line checked to hold no password. */
async function go(env, w, opts = {}) {
  const code = await rotate({
    env,
    out: (l) => w.out.push(l),
    err: (l) => w.err.push(l),
    run: w.run,
    connect: (url, o) => connect(url, { open: w.open, env: o?.env }),
    hubHost: async () => true,
    now: () => w.clock,
    sleep: async (ms) => {
      w.clock += ms;
      await w.tick();
    },
    wait: 30,
    tools: TOOLS,
    checkouts: STORES,
    release: RELEASE,
    ...opts,
  });
  const text = [...w.out, ...w.err].join("\n");
  const passwords = [OLD_PASS, STAGED_PASS, ...w.runs.map((r) => r.input?.match(/password '(.*)';/)?.[1])];
  const staged = stagedUrl({ env });
  if (staged) passwords.push(urlParts(staged).password);
  for (const p of passwords.filter(Boolean)) {
    expect(text).not.toContain(p);
    expect(text).not.toContain(encodeURIComponent(p));
  }
  return code;
}

const puts = (w) => w.events.filter((e) => e.put).map((e) => e.put);

describe("risa db rotate", () => {
  it("changes the role once every machine has staged, the row emptied first and rotated before the local promote", async () => {
    const m = hubHome();
    await machineRecord("galley");
    await machineRecord("pantry");
    const w = world(m.env, {
      machines: { galley: { stages: true, switches: true }, pantry: { stages: true, switches: true } },
    });
    await w.tick();
    expect(await go(m.env, w)).toBe(0);
    expect(w.runs).toHaveLength(1);
    const [{ cmd, args, input }] = w.runs;
    expect(cmd).toBe(join(TOOLS, "psql"));
    expect(input).toMatch(/^alter role "fleet" password '[^']+';\n$/);
    const password = input.match(/password '(.*)';/)[1];
    for (const a of args) expect(a).not.toContain(password);
    const fp = fingerprintOf(password);
    expect(hubUrlIn(m.env)).toBe(withPassword(URL1, password));
    const runAt = w.events.findIndex((e) => e.run);
    const before = w.events.slice(0, runAt).filter((e) => e.put);
    expect(before[0].put).toEqual({ password, fingerprint: fp });
    expect(before.at(-1).put).toEqual({});
    const after = w.events.slice(runAt + 1).filter((e) => e.put);
    expect(after).toEqual([{ put: { rotated: fp }, hubUrl: URL1 }]);
    expect(await nextRow()).toEqual({ rotated: fp });
    expect(w.out).toEqual(
      expect.arrayContaining(["staged: galley", "staged: pantry", "rotated: fleet on 2 machines"]),
    );
    expect(w.out).toEqual(expect.arrayContaining(["switched: galley", "switched: pantry"]));
    expect(w.out.join("\n")).not.toMatch(/not switched yet|hub-url holds/);
  });

  it("names a machine not switched within the wait, and still exits 0", async () => {
    const m = hubHome();
    await machineRecord("galley");
    await machineRecord("pantry");
    const w = world(m.env, {
      machines: { galley: { stages: true, switches: true }, pantry: { stages: true } },
    });
    expect(await go(m.env, w)).toBe(0);
    expect(w.out).toContain("switched: galley");
    expect(w.out).not.toContain("switched: pantry");
    expect(w.out).toContain("not switched yet: pantry (each switches on its tender's next scan)");
  });

  it("a machine that never stages leaves the password unchanged, and a rerun carries on with the same one", async () => {
    const m = hubHome();
    for (const x of ["galley", "larder", "pantry"]) await machineRecord(x);
    const machines = {
      galley: { stages: true, switches: true },
      larder: { release: RELEASE },
      pantry: { release: "0.8.2" },
    };
    const w = world(m.env, { machines });
    expect(await go(m.env, w)).toBe(1);
    expect(w.out).toContain("waiting: larder (tender on 0.9.0)");
    expect(w.out).toContain(
      "waiting: pantry (tender on 0.8.2: run risa autostart install from this release there)",
    );
    expect(w.err).toContain(
      "not rotated: waiting on larder, pantry (rerun risa db rotate; --without <machine> leaves one out)",
    );
    expect(w.runs).toEqual([]);
    expect(hubUrlIn(m.env)).toBe(URL1);
    expect(await nextRow()).toEqual({});
    const first = puts(w)[0];
    expect(first.fingerprint).toBe(fingerprintOf(first.password));
    // The clock ran out after the wait.
    expect(w.clock - T0).toBeGreaterThanOrEqual(30_000);

    machines.larder.stages = true;
    machines.pantry.stages = true;
    const again = world(m.env, { machines });
    expect(await go(m.env, again)).toBe(0);
    expect(puts(again)[0]).toEqual(first);
    expect(again.runs[0].input).toContain(first.password);
    expect(hubUrlIn(m.env)).toBe(withPassword(URL1, first.password));
  });

  it("--without leaves a missing machine out, names it, marks its tender row retired; a later run waits on it once it is back", async () => {
    const m = hubHome();
    await machineRecord("galley");
    await tenderRecord("galley");
    await tenderRecord("wreck", { release: "0.8.0" });
    const machines = { galley: { stages: true, switches: true } };
    const w = world(m.env, { machines });
    expect(await go(m.env, w, { without: ["wreck"] })).toBe(0);
    expect(w.out).toContain("rotated: fleet on 1 machines");
    expect(w.out.find((l) => l.startsWith("left out: wreck:"))).toMatch(
      /set by hand from this machine's ~\/\.risa\/hub-url-next; --without is for a retired machine/,
    );
    const tenders = await OPS["records.list"](db, { kind: TENDER_KIND });
    expect(tenders.find((r) => r.key === "wreck")?.record).toEqual({ retired: true });

    const second = world(m.env, { machines });
    expect(await go(m.env, second)).toBe(0);
    expect([...second.out, ...second.err].join("\n")).not.toContain("wreck");

    await tenderRecord("wreck", { release: RELEASE });
    const third = world(m.env, { machines });
    expect(await go(m.env, third, { wait: 0 })).toBe(1);
    expect(third.err.at(-1)).toMatch(/^not rotated: waiting on (.*, )?wreck \(rerun risa db rotate/);
    expect(third.out).toContain("waiting: wreck (no tender)");
  });

  it("waits on a machine known only by a live tender fact, and on one known only by its tender row", async () => {
    const m = hubHome();
    await tenderRecord("cellar");
    const w = world(m.env, { machines: { attic: {} } });
    await w.tick();
    expect(await go(m.env, w, { wait: 10 })).toBe(1);
    expect(w.err).toContain(
      "not rotated: waiting on attic, cellar (rerun risa db rotate; --without <machine> leaves one out)",
    );
    expect(w.out).toEqual(["waiting: attic (tender on 0.9.0)", "waiting: cellar (no tender)"]);
  });

  it("waits on a machine seen once by a live tender fact that then expires, and changes nothing", async () => {
    const m = hubHome();
    await machineRecord("galley");
    const w = world(m.env, { machines: { galley: { stages: true, switches: true } } });
    await w.tick();
    await publishFacts(db, {
      machine: "attic",
      ttlSec: 60,
      facts: [{ kind: "tender", key: "tender", fact: { release: RELEASE } }],
    });
    const sleep = async (ms) => {
      w.clock += ms;
      // The attic's fact expires after the first poll; it never staged.
      await db.query("delete from machine_facts where machine = $1", ["attic"]);
      await w.tick();
    };
    expect(await go(m.env, w, { sleep })).toBe(1);
    expect(w.out).toContain("staged: galley");
    expect(w.out).toContain("waiting: attic (tender on 0.9.0)");
    expect(w.err).toContain(
      "not rotated: waiting on attic (rerun risa db rotate; --without <machine> leaves one out)",
    );
    expect(w.runs).toEqual([]);
    expect(hubUrlIn(m.env)).toBe(URL1);
    expect(await nextRow()).toEqual({});
  });

  it("a failed put emptying the row is retried on the way out: the row ends {}, exit 1", async () => {
    const m = hubHome();
    await machineRecord("larder");
    const w = world(m.env, { machines: { larder: {} }, failClears: 1 });
    expect(await go(m.env, w, { wait: 10 })).toBe(1);
    expect(w.err.join("\n")).toMatch(/connection reset by the hub/);
    expect(w.runs).toEqual([]);
    expect(await nextRow()).toEqual({});
    expect(puts(w).at(-1)).toEqual({});
  });

  it("a staged file the hub accepts while hub.url holds the old one: promotes, makes no new password, runs nothing", async () => {
    const m = hubHome();
    stage({ password: STAGED_PASS, env: m.env });
    await machineRecord("galley");
    const w = world(m.env, { accept: [URL2], machines: { galley: { switches: true } } });
    // The galley's tender staged in the earlier run.
    await publishFacts(db, {
      machine: "galley",
      ttlSec: 60,
      facts: [
        { kind: "tender", key: "tender", fact: { release: RELEASE, hubNext: fingerprintOf(STAGED_PASS) } },
      ],
    });
    await OPS["records.put"](db, { kind: NEXT_KIND, key: NEXT_KEY, record: {} });
    expect(await go(m.env, w)).toBe(0);
    expect(w.runs).toEqual([]);
    expect(hubUrlIn(m.env)).toBe(URL2);
    expect(stagedUrl({ env: m.env })).toBe(URL2);
    expect(puts(w)).toEqual([{ rotated: fingerprintOf(STAGED_PASS) }]);
    expect(await nextRow()).toEqual({ rotated: fingerprintOf(STAGED_PASS) });
    expect(w.out).toContain("rotated: fleet on 1 machines");
  });

  it("a staged file equal to hub.url (a finished rotation): a new password, staged, and the role changed", async () => {
    const m = hubHome(URL2);
    writeFileSync(join(m.home, NEXT_URL_FILE), `${JSON.stringify({ url: URL2, base: URL1 })}\n`, {
      mode: 0o600,
    });
    await machineRecord("galley");
    const w = world(m.env, { accept: [URL2], machines: { galley: { stages: true, switches: true } } });
    expect(await go(m.env, w)).toBe(0);
    const row = puts(w)[0];
    expect(row.fingerprint).not.toBe(fingerprintOf(STAGED_PASS));
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0].input).toMatch(/^alter role "fleet" password/);
    expect(hubUrlIn(m.env)).toBe(withPassword(URL1, row.password));
  });

  it("a staged file for another host (the hub moved) counts as none", async () => {
    const m = hubHome();
    const moved = `postgres://fleet:${STAGED_PASS}@100.64.8.8:5432/fleet`;
    writeFileSync(join(m.home, NEXT_URL_FILE), `${JSON.stringify({ url: moved, base: moved })}\n`, {
      mode: 0o600,
    });
    await machineRecord("galley");
    const w = world(m.env, { machines: { galley: { stages: true, switches: true } } });
    expect(await go(m.env, w)).toBe(0);
    const row = puts(w)[0];
    expect(row.fingerprint).not.toBe(fingerprintOf(STAGED_PASS));
    expect(stagedUrl({ env: m.env })).toBe(withPassword(URL1, row.password));
    expect(w.runs).toHaveLength(1);
  });

  it("a staged file and a hub that doesn't answer: exit 1, the file unchanged, nothing put", async () => {
    const m = hubHome();
    stage({ password: STAGED_PASS, env: m.env });
    const file = join(m.home, NEXT_URL_FILE);
    const before = readFileSync(file, "utf8");
    const w = world(m.env, { down: true });
    expect(await go(m.env, w)).toBe(1);
    expect(w.err.join("\n")).toMatch(/doesn't answer/);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(w.events).toEqual([]);
  });

  it("names ~/.risa/hub-url while it is there, and leaves it as it is", async () => {
    for (const there of [true, false]) {
      const m = hubHome();
      const file = join(m.home, URL_FILE);
      if (there) writeFileSync(file, `${URL1}\n`, { mode: 0o600 });
      const w = world(m.env);
      expect(await go(m.env, w)).toBe(0);
      const line = w.out.find((l) => l.includes("hub-url holds the old password"));
      if (there) {
        expect(line).toBe(
          "~/.risa/hub-url holds the old password: delete it; a new machine's URL is this machine's hub.url",
        );
        expect(readFileSync(file, "utf8")).toBe(`${URL1}\n`);
      } else expect(line).toBeUndefined();
    }
  });

  it("the runner failing on alter role: exit 1, hub.url unchanged, the row emptied", async () => {
    const m = hubHome();
    await machineRecord("galley");
    const w = world(m.env, { runFails: true, machines: { galley: { stages: true } } });
    expect(await go(m.env, w)).toBe(1);
    expect(w.err.join("\n")).toMatch(/psql refused the change: psql: error: role "fleet" is locked/);
    expect(hubUrlIn(m.env)).toBe(URL1);
    expect(await nextRow()).toEqual({});
  });

  it("a store whose marker doesn't list machines refuses: nothing put, nothing staged, nothing run", async () => {
    const m = hubHome();
    const w = world(m.env);
    const checkouts = [...STORES, { store: { read: () => markerText(["claims", "digests"]) } }];
    expect(await go(m.env, w, { checkouts })).toBe(1);
    expect(w.err).toEqual(["not rotated: machine records aren't on the hub yet (risa db cutover machines)"]);
    expect(w.events).toEqual([]);
    expect(stagedUrl({ env: m.env })).toBeNull();
  });

  it("off the hub's machine: exit 1, nothing put, nothing staged", async () => {
    const m = hubHome();
    const w = world(m.env);
    expect(await go(m.env, w, { hubHost: async () => false })).toBe(1);
    expect(w.err[0]).toMatch(/the hub isn't this machine/);
    expect(w.events).toEqual([]);
    expect(stagedUrl({ env: m.env })).toBeNull();
  });

  it("a rotation already running on this machine refuses: exit 1, nothing run, put or staged", async () => {
    const m = hubHome();
    stage({ password: STAGED_PASS, env: m.env });
    const file = join(m.home, NEXT_URL_FILE);
    const before = readFileSync(file, "utf8");
    await machineRecord("galley");
    const other = takeRotateLock({ env: m.env });
    const w = world(m.env, { machines: { galley: { stages: true, switches: true } } });
    expect(await go(m.env, w)).toBe(1);
    expect(w.err).toEqual(["db rotate: another rotation is running on this machine; nothing changed"]);
    expect(w.runs).toEqual([]);
    expect(w.events).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(join(m.home, LOCK_DIR))).toBe(true);
    other.release();
  });

  it("leaves no lock after a rotation, a failed one and a refusal past the lock; the next run isn't refused", async () => {
    const m = hubHome();
    await machineRecord("galley");
    const lockGone = () => expect(existsSync(join(m.home, LOCK_DIR))).toBe(false);
    const machines = { galley: { stages: true, switches: true } };
    expect(await go(m.env, world(m.env, { machines }))).toBe(0);
    lockGone();
    const failed = world(m.env, { runFails: true, machines });
    expect(await go(m.env, failed)).toBe(1);
    expect(failed.err.join("\n")).toMatch(/psql refused the change/);
    lockGone();
    const down = world(m.env, { down: true });
    expect(await go(m.env, down)).toBe(1);
    expect(down.err.join("\n")).toMatch(/doesn't answer/);
    lockGone();
    const again = world(m.env, { accept: [hubUrlIn(m.env)], machines });
    expect(await go(m.env, again)).toBe(0);
    expect(again.err.join("\n")).not.toContain("another rotation");
    lockGone();
  });

  it("polls every five seconds", () => {
    expect(POLL_MS).toBe(5000);
  });
});

describe("risa db rotate as a child", () => {
  /** A child script running the command on a hub (freshHub; its role taking one URL), saying `waiting` at its first poll. */
  function childScript(dir) {
    const file = join(dir, "rotate-child.mjs");
    const mod = (f) => pathToFileURL(join(HERE, f)).href;
    writeFileSync(
      file,
      `import { rotate } from ${JSON.stringify(mod("db-rotate.ts"))};
import { connect } from ${JSON.stringify(mod("./hub-db.ts"))};
import { scaledWait } from "../test-support/test-limits.mjs";
const pg = await connect(process.argv[2]);
const conn = { ...pg, end: async () => {} };
let said = false;
const code = await rotate({
  // The role takes only the first URL: a staged one from an earlier child is refused.
  connect: async (url) => {
    if (url !== process.argv[3])
      throw Object.assign(new Error("password authentication failed"), { code: "28P01" });
    return conn;
  },
  err: (l) => console.error(l),
  hubHost: async () => true,
  tools: "/opt/fictional/pg/bin",
  checkouts: [],
  run: () => ({ status: 1, out: "", err: "not run" }),
  wait: 600,
  sleep: async () => {
    if (!said) process.stdout.write("waiting\\n");
    said = true;
    await new Promise((r) => setTimeout(r, 50));
  },
});
await pg.end();
process.exit(code);
`,
    );
    return file;
  }

  it(
    "SIGINT, SIGHUP and SIGTERM while it waits each leave the row {}, no lock and a non-zero exit",
    async () => {
      const m = hubHome();
      const { url: hub, drop } = await freshHub(join(m.home, "hub"));
      const seed = await connect(hub);
      await OPS["records.put"](seed, { kind: TENDER_KIND, key: "ghost", record: { release: RELEASE } });
      await seed.end();
      const script = childScript(m.home);
      for (const sig of /** @type {const} */ (["SIGINT", "SIGHUP", "SIGTERM"])) {
        const child = spawnGroup(process.execPath, [script, hub, URL1], {
          env: childEnv(m.env),
          limit: 60,
        });
        let text = "";
        let errText = "";
        child.stderr?.on("data", (d) => (errText += d));
        const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
        await new Promise((resolve, reject) => {
          child.stdout?.on("data", (d) => {
            text += d;
            if (text.includes("waiting")) resolve(undefined);
          });
          child.on("exit", () => reject(new Error(`exited before waiting: ${text} ${errText}`)));
        });
        child.kill(sig);
        const { code } = /** @type {any} */ (await exited);
        expect(code, errText).not.toBe(0);
        expect(code).not.toBeNull();
        expect(errText).toContain(`not rotated: stopped (${sig})`);
        const after = await connect(hub);
        const row = (await OPS["records.list"](after, { kind: NEXT_KIND })).find((r) => r.key === NEXT_KEY);
        await after.end();
        expect(row?.record).toEqual({});
        expect(existsSync(join(m.home, LOCK_DIR)), sig).toBe(false);
      }
      await drop();
    },
    scaledWait(60_000),
  );
});

describe("risa db rotate's arguments", () => {
  const CLI = join(HERE, "db-cli.ts");

  it("refuses an unknown argument with the usage, exit 2", () => {
    const m = hubHome();
    const r = runGroup(process.execPath, [CLI, "rotate", "--bogus"], {
      env: childEnv(m.env),
      encoding: "utf8",
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("db rotate: unknown argument --bogus");
    expect(r.stderr).toContain("risa db rotate [--wait <seconds>] [--without <machine>]");
  });

  it("takes --main, --wait and --without as prd.sh passes them", () => {
    const m = hubHome();
    const r = runGroup(
      process.execPath,
      [CLI, "rotate", "--main", m.home, "--wait", "0", "--without", "m1"],
      {
        env: childEnv(m.env),
        encoding: "utf8",
      },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain("usage:");
    expect(r.stderr).toMatch(/the hub isn't this machine|risa db cutover machines/);
  });
});
