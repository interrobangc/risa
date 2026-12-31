// The phone's part of the leader's tick (phone-watch.ts): what no console sent, the devices kept beside the sender, its
// daily check and the word on questions that can't be ranked. The two machines, their projects and devices are fictional.
// Tests ./phone-watch.ts
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAsk } from "../attention/door.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { UNRANKED_TICKS, phoneTick } from "./phone-watch.ts";
import { MIN, iso } from "./watchdog-fixture.ts";

/** @type {string} */ let folder;
/** @type {string} */ let url;
/** @type {any} */ let db;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  folder = tempDir("phone-watch-hub-");
  ({ url, drop } = await freshHub(join(folder, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop?.();
  removeTemp(folder);
});

const T = Date.now();
const DAY = 24 * 60 * MIN;
const NOTICE = { id: "n1", kind: "alarm", title: "The hub", text: "down", tag: "hub", project: "bakery" };

/** The machine NAME that leads and works on bakery. Its hub is a stand-in by W, or with REAL the test one. */
function machineOf(name = "galley", { real = false } = {}) {
  const home = testTempDir("phone-watch-");
  const main = join(home, "bakery");
  mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
  mkdirSync(join(home, ".risa"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "bakery" }),
  );
  const devices = join(home, "phone", "devices.json");
  const config = join(home, "machine.json");
  const phone = { sender: ["ring"], devices };
  writeFileSync(config, JSON.stringify({ repos: [{ path: main, work: true }], phone }));
  const env = childEnv({
    HOME: home,
    RISA_HUB_URL: url,
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: name,
  });
  const w = {
    down: false,
    claimed: true,
    takes: true,
    could: true,
    ranked: true,
    unsent: /** @type {any[]} */ ([]),
    devices: /** @type {any[]} */ ([{ endpoint: "https://push.example/1" }]),
    calls: /** @type {string[]} */ ([]),
    sent: /** @type {any[]} */ ([]),
    checks: 0,
    reports: /** @type {string[]} */ ([]),
    out: /** @type {string[]} */ ([]),
  };
  const standIn = (/** @type {string} */ op) => {
    if (w.down) throw new HubDown("no answer");
    w.calls.push(op);
    if (op === "phone.unsent") return w.unsent;
    if (op === "phone.claim") return { claimed: w.claimed };
    if (op === "phone.sent") return { sent: true };
    if (op === "records.list") return [{ key: "fleet", record: { devices: w.devices } }];
    if (op === "leads.list") return { ready: true, leads: [{ project: "bakery", machine: name }] };
    if (op === "facts.list")
      return { ready: true, rows: w.ranked ? [{ machine: name, fact: { project: "bakery" } }] : [] };
    throw new Error(`no ${op}`);
  };
  const go = (/** @type {number} */ now = T) => {
    const outage = { since: null, lastCheck: iso(now), raisedAt: null };
    writeFileSync(
      join(home, ".risa", "hub-outage.json"),
      JSON.stringify(w.down ? { ...outage, failures: 2, since: iso(now) } : { ...outage, failures: 0 }),
    );
    return phoneTick({
      main,
      env,
      now,
      out: (l) => void w.out.push(l),
      ...(real ? {} : { hub: standIn }),
      send: (n) => {
        w.sent.push(n);
        return w.takes ? { taken: true } : { taken: false, why: "no device" };
      },
      check: () => {
        w.checks++;
        return w.could ? { taken: true } : { taken: false, why: "no signing key" };
      },
      run: (_cmd, args) => {
        w.reports.push(args[args.indexOf("--report") + 1]);
        return { status: 0, out: "a7\n" };
      },
    });
  };
  const ask = () =>
    createAsk(join(main, ".loops", ".asks"), {
      kind: "question",
      topic: "tarts",
      text: "Sell the tarts?",
      options: ["yes", "no"],
    });
  return { w, go, ask, devices };
}

it("sends an alarm no console sent, once, by one of two machines", async () => {
  const [galley, pantry] = [machineOf("galley", { real: true }), machineOf("pantry", { real: true })];
  const alarm = { ...NOTICE, machine: "galley" };
  await OPS["phone.file"](db, alarm);
  await galley.go();
  // Its console still has the time to.
  expect(galley.w.sent).toEqual([]);
  await db.query("update phone_notices set created_at = created_at - interval '130 seconds'");
  await Promise.all([galley.go(), pantry.go()]);
  for (const m of [pantry, galley]) await m.go();
  expect([...galley.w.sent, ...pantry.w.sent].map((n) => [n.id, n.kind])).toEqual([["n1", "alarm"]]);
  const [row] = await db.query("select sent_at, claimed_by from phone_notices where id = 'n1'");
  expect(row.sent_at).toBeTruthy();
});

it("sends nothing without a claim, and marks nothing no phone took", async () => {
  const { w, go } = machineOf();
  w.unsent = [NOTICE];
  w.claimed = false;
  await go();
  expect(w.sent).toEqual([]);
  Object.assign(w, { claimed: true, takes: false });
  await go();
  expect(w.sent).toHaveLength(1);
  expect(w.calls).not.toContain("phone.sent");
  w.down = true;
  await go();
  expect(w.sent).toHaveLength(1);
});

it("keeps the hub's devices for the sender alone, written only when they change", async () => {
  const { w, go, devices } = machineOf();
  await go();
  expect(JSON.parse(readFileSync(devices, "utf8"))).toEqual({ devices: w.devices });
  expect(statSync(devices).mode & 0o777).toBe(0o600);
  const { ino } = statSync(devices);
  await go();
  expect(statSync(devices).ino).toBe(ino);
  w.devices = [...w.devices, { endpoint: "https://push.example/2" }];
  await go();
  expect(JSON.parse(readFileSync(devices, "utf8")).devices).toHaveLength(2);
  expect(statSync(devices).mode & 0o777).toBe(0o600);
});

it("checks the sender once a day, and reports a failure once until it passes", async () => {
  const { w, go } = machineOf();
  w.could = false;
  for (const at of [T, T + 5 * MIN, T + DAY, T + 2 * DAY]) await go(at);
  expect(w.checks).toBe(3);
  expect(w.reports).toEqual([expect.stringContaining("no signing key")]);
  w.could = true;
  await go(T + 3 * DAY);
  w.could = false;
  // With the hub down too.
  w.down = true;
  await go(T + 4 * DAY);
  expect(w.reports).toHaveLength(2);
});

it("reports a project whose open questions go unranked at the third tick, once until it is ranked", async () => {
  const { w, go, ask } = machineOf();
  w.ranked = false;
  const ticks = async (/** @type {number} */ n) => {
    for (let i = 0; i < n; i++) await go();
    return w.reports.length;
  };
  // Nothing is open, so nothing is silent.
  expect(await ticks(UNRANKED_TICKS + 1)).toBe(0);
  ask();
  expect(await ticks(UNRANKED_TICKS - 1)).toBe(0);
  expect(await ticks(1)).toBe(1);
  expect(w.reports[0]).toContain("bakery");
  expect(await ticks(3)).toBe(1);
  w.ranked = true;
  await ticks(1);
  w.ranked = false;
  expect(await ticks(UNRANKED_TICKS - 1)).toBe(1);
  expect(await ticks(1)).toBe(2);
  // With the hub down nothing can be told of it.
  Object.assign(w, { ranked: true });
  await ticks(1);
  Object.assign(w, { ranked: false, down: true });
  expect(await ticks(UNRANKED_TICKS + 1)).toBe(2);
});
