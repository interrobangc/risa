// The whole of a handover (lead-handover, RISA-6352), on one hub: three machines that can each do all of a project's
// roles. The one that did stops; each role goes to exactly one of the others; the first comes back to find every act
// of its sessions refused, and its dispatcher closes them; then one role moves alone, as its session can't work. Rows
// are aged by update, as no clock here counts. The machines and the project are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { fakeDoor } from "../dispatch/step-door-fixture.ts";
import { actOnSeats, cantWork } from "../dispatch/step-seats.ts";
import { check } from "../landing/land-fence.ts";
import { starterCheck } from "../landing/ship-check.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { hubCall, hubCallHere } from "../store/hub.ts";
import { SeatLost } from "../store/seat-fence.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import * as fleet from "./door.ts";

// Several of the calls below are processes of their own, as a dispatcher's and a landing's are.
vi.setConfig({ testTimeout: scaledWait(60_000) });

const root = tempDir("seats-story-");
const PROJECT = "bakery";
/** @type {any} */ let db = null;
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop();
  removeTemp(root);
});

const ops = /** @type {Record<string, (db: any, a?: any) => Promise<any>>} */ (OPS);
const launchOf = (/** @type {string} */ machine, /** @type {string} */ role) => `${machine}-${role}`;
const take = (/** @type {string} */ machine, /** @type {string} */ role) =>
  ops["seats.take"](db, { project: PROJECT, role, machine, launch: launchOf(machine, role) });
const beatAll = (/** @type {string} */ machine) =>
  ops["seats.beat"](db, {
    machine,
    seats: fleet.SEAT_ROLES.map((role) => ({ project: PROJECT, role, launch: launchOf(machine, role) })),
  });
const age = (/** @type {string} */ column, /** @type {number} */ minutes) =>
  db.query(`update seats set ${column} = ${column} - make_interval(mins => $1)`, [minutes]);
/** Who sits where: role to [machine, number]. */
const sitting = async () =>
  Object.fromEntries(
    (await ops["seats.list"](db, { project: PROJECT })).seats.map((/** @type {any} */ s) => [
      s.role,
      [s.machine, s.number],
    ]),
  );
/** The environment of MACHINE's session in ROLE. */
const envOf = (/** @type {string} */ machine, /** @type {string} */ role) =>
  /** @type {any} */ ({
    ...{ PATH: process.env.PATH, HOME: root, RISA_HUB_URL: url, RISA_MACHINE_CONFIG: "" },
    ...{ RISA_MACHINE_NAME: machine, RISA_SESSION_NAME: role, RISA_SESSION_ID: launchOf(machine, role) },
  });
const inbox = (/** @type {string} */ machine) =>
  ops["mailbox.list"](db, { project: PROJECT, machine, box: "" });

it("each role goes to one able machine, and the one that slept can do nothing more in it", async () => {
  // Galley does all of it, and its coordinator has read one of its two messages.
  for (const role of fleet.SEAT_ROLES) expect((await take("galley", role)).refused).toBeNull();
  const mail = ["read", "open"].map((id) => ({
    ...{ id, from: { project: "mill", machine: "pantry" }, to: PROJECT, session: "coordinator", text: id },
    sentAt: "2027-01-05T09:00:00.000Z",
  }));
  await ops["messages.sync"](db, { entries: mail });
  const filed = mail.map(({ id }) => ({ id, box: "", verified: true, role: "coordinator" }));
  await ops["mailbox.file"](db, { project: PROJECT, machine: "galley", entries: filed });
  await ops["mailbox.done"](db, { project: PROJECT, machine: "galley", box: "", num: 1 });

  // It goes quiet. The two others ask for all of it, over and over, as their ticks do.
  await age("beat_at", 9);
  const others = ["pantry", "larder"];
  for (const role of fleet.SEAT_ROLES)
    for (const machine of others) expect((await take(machine, role)).refused.why).toBe("doubted");
  await age("doubted_at", 3);
  for (const [i, role] of fleet.SEAT_ROLES.entries()) {
    const asked = [...(i % 2 ? others : [...others].reverse())];
    const got = [];
    for (const machine of asked) got.push((await take(machine, role)).refused === null);
    expect(got, role).toEqual([true, false]);
  }
  const now = await sitting();
  expect(Object.keys(now).sort()).toEqual([...fleet.SEAT_ROLES].sort());
  for (const [machine, number] of Object.values(now)) {
    expect(others).toContain(machine);
    expect(number).toBe(2);
  }
  // The roles sit apart, and the chores' machine is the one the older releases' row names.
  expect(new Set(Object.values(now).map(([m]) => m)).size).toBe(2);
  const { leads } = await ops["leads.list"](db, { project: PROJECT });
  expect(leads[0].machine).toBe(now.dispatcher[0]);

  // Galley wakes, and its coordinator goes on with what it was at.
  const env = envOf("galley", "coordinator");
  const acts = /** @type {[string, any][]} */ ([
    ["answers.add", { project: PROJECT, id: "a1", answer: "yes" }],
    ["mailbox.done", { project: PROJECT, machine: "galley", box: "", num: 2 }],
    ["backlog.write", { project: PROJECT, rev: 0, put: [{ id: "B-1", title: "An oven" }] }],
    ["requests.create", { project: PROJECT, machine: "galley", record: { kind: "hotfix" } }],
  ]);
  for (const [op, args] of acts)
    expect(await hubCallHere(op, args, { env }).catch((e) => e), op).toBeInstanceOf(SeatLost);
  const from = { project: PROJECT, machine: "galley", session: "coordinator" };
  const late = { id: "late", from, to: "mill", text: "go on", sentAt: "2027-01-05T10:00:00.000Z" };
  const sent = { ...late, launch: env.RISA_SESSION_ID };
  await hubCallHere("messages.sync", { entries: [sent] }, { env }).catch(() => null);
  expect((await ops["messages.untaken"](db, { project: "mill" })).records).toEqual([]);

  const hub = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env });
  expect(check({ branch: "hotfix/oven", env, hub })).toMatchObject({ ok: false, replaced: true });
  const ship = { by: "coordinator", config: {}, dir: root, asker: "dispatch", urgentTopic: "fixes" };
  const lost = () => fleet.seatLost({ env, hub });
  expect(await starterCheck("1.2.3", { ...ship, lost })).toMatch(/taken over/);

  // Its dispatcher closes what was replaced.
  const sessions = fleet.SESSION_SEATS.map((name) => ({ name, live: true }));
  const records = fleet.SESSION_SEATS.map((name) => ({
    ...{ name, record: { kind: name, pid: 41, headless: true, launchId: launchOf("galley", name) } },
  }));
  const { seats } = await ops["seats.list"](db, { project: PROJECT });
  const fake = fakeDoor({}, {});
  actOnSeats(
    /** @type {any} */ ({
      env: envOf("galley", "dispatch"),
      g: { records, facts: { sessions, work: { on: true, why: "" } } },
    }),
    /** @type {any} */ ({
      ...{ home: fleet, hub, lead: { target: { project: PROJECT }, me: "galley" } },
      seats: { rows: Object.fromEntries(seats.map((/** @type {any} */ s) => [s.role, s])) },
      ...{ drain: { state: "normal", why: "" }, logins: null, spent: () => false },
    }),
    {},
    fake.door,
    () => {},
  );
  const ended = fake.calls.filter((/** @type {any[]} */ c) => c[0] === "end").map((c) => c[1].name);
  expect(ended.sort()).toEqual([...fleet.SESSION_SEATS].sort());

  // What its coordinator left unread is the new one's, and what it had done isn't.
  const [home] = now.coordinator;
  const { records: waiting } = await ops["messages.untaken"](db, { project: PROJECT });
  expect(waiting.map((/** @type {any} */ r) => r.id)).toEqual(["open"]);
  await ops["mailbox.file"](db, { project: PROJECT, machine: home, entries: [filed[1]] });
  expect(JSON.stringify(await inbox(home))).toContain('"open"');
  expect(JSON.stringify(await inbox("galley"))).not.toContain('"open"');

  // That machine's account meets its limit: the coordinator alone moves, to one that can run it.
  const limited = { drain: { state: "limited", why: "" }, logins: null, spent: () => false };
  const why = cantWork(
    "coordinator",
    /** @type {any} */ ({ on: true, why: "" }),
    /** @type {any} */ (limited),
  );
  expect(why).not.toBeNull();
  const launch = launchOf(home, "coordinator");
  await ops["seats.yield"](db, { project: PROJECT, role: "coordinator", launch, why });
  for (const m of others) await beatAll(m);
  const next = /** @type {string} */ (others.find((m) => m !== home));
  expect((await take(next, "coordinator")).refused.why).toBe("held");
  await age("yield_since", 6);
  expect((await take(next, "coordinator")).refused).toBeNull();
  expect(await sitting()).toEqual({ ...now, coordinator: [next, 3] });
});
