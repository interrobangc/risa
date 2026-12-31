// A console's claim on a question before it pushes it (hub-asks.ts), on a test hub: who gets it, how long it
// holds, and why another is refused. Time is moved by changing the stored time. All projects, machines and asks
// are fictional.
// Tests ./hub-asks.ts
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { CLAIM_SECONDS } from "./hub-asks.ts";
import { shownNow } from "./ask-record.ts";
import { OPS } from "../store/hub-ops.ts";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { scaledWait } from "../test-support/test-limits.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-20T09:00:00.000Z";
/** @type {string} */ let folder;
/** Two consoles' own connections. @type {any} */ let db;
/** @type {any} */ let other;
/** @type {string} */ let url;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  folder = tempDir("hub-pushes-");
  const hub = await freshHub(join(folder, "hub"));
  ({ drop, url } = hub);
  db = await connect(url);
  // A PGlite folder opened twice is two databases: there both consoles are the one connection's.
  other = process.env.RISA_TEST_PG_URL ? await connect(url) : db;
});
afterAll(async () => {
  await Promise.all([...new Set([db, other])].map((each) => each?.end()));
  await drop?.();
  removeTemp(folder);
});

/** A question judged now, unless FIELDS says otherwise. */
const ask = async (/** @type {string} */ project, fields = {}) =>
  (
    await OPS["asks.create"](db, {
      project,
      machine: "galley",
      ask: {
        kind: "question",
        askedAt: T0,
        topic: "ovens",
        text: "t",
        options: [],
        verdict: "now",
        ...fields,
      },
    })
  ).id;
const claim = (/** @type {string} */ project, /** @type {string} */ id, machine = "galley", on = db) =>
  OPS["asks.claimPush"](on, { project, id, machine });
const sent = (/** @type {string} */ project, /** @type {string} */ id, machine = "galley") =>
  OPS["asks.pushSent"](db, { project, id, machine });
const back = (/** @type {string} */ project, /** @type {string} */ column, /** @type {number} */ seconds) =>
  db.query(
    `update ask_pushes set ${column} = ${column} - make_interval(secs => ${seconds}) where project = $1`,
    [project],
  );
const rows = async (/** @type {string} */ project) =>
  (await db.query("select id from ask_pushes where project = $1 order by id", [project])).map(
    (/** @type {any} */ r) => r.id,
  );
const GIVEN = { claimed: true, seconds: CLAIM_SECONDS };
const no = (/** @type {string} */ reason) => ({ claimed: false, reason });

it("gives one of two consoles claiming at once the question, and tells the other it is held", async () => {
  const id = await ask("bakery");
  const got = await Promise.all([claim("bakery", id, "galley"), claim("bakery", id, "pantry", other)]);
  expect(got).toHaveLength(2);
  expect(got).toEqual(expect.arrayContaining([GIVEN, no("held")]));
});

// On a real server alone: a PGlite folder has one connection, so nothing runs beside the open transaction.
it.skipIf(!process.env.RISA_TEST_PG_URL)(
  "gives no second claim to one waiting while a sent question is closed and its row dropped",
  async () => {
    const id = await ask("pantry");
    await claim("pantry", id);
    await sent("pantry", id);
    /** @type {any} */ let late;
    // Looks from outside the transaction, which would keep the first look's answer.
    const watch = await connect(url);
    onTestFinished(() => watch.end());
    await other.tx(async (/** @type {any} */ t) => {
      await t.query("update asks set done_at = now() where project = 'pantry' and id = $1", [id]);
      await t.query("delete from ask_pushes where project = 'pantry'");
      late = claim("pantry", id);
      const end = Date.now() + scaledWait(10_000);
      for (let waits = false; !waits;) {
        if (Date.now() > end) throw new Error("the claim never waited for the closing");
        [{ waits }] = await watch.query(
          `select exists (select 1 from pg_stat_activity where datname = current_database()
             and wait_event_type = 'Lock' and query like '%into ask_pushes%') as waits`,
        );
      }
    });
    expect(await late).toEqual(no("closed"));
    expect(await rows("pantry")).toEqual([]);
  },
);

it("lets the machine that has it claim again while unsent, and another only once two minutes are over", async () => {
  const id = await ask("cellar");
  expect(await claim("cellar", id)).toEqual(GIVEN);
  await back("cellar", "claimed_at", CLAIM_SECONDS - 20);
  expect(await claim("cellar", id, "pantry")).toEqual(no("held"));
  // Claimed again, its two minutes run anew.
  expect(await claim("cellar", id)).toEqual(GIVEN);
  await back("cellar", "claimed_at", CLAIM_SECONDS - 20);
  expect(await claim("cellar", id, "pantry")).toEqual(no("held"));
  await back("cellar", "claimed_at", 21);
  expect(await claim("cellar", id, "pantry")).toEqual(GIVEN);
  expect(await claim("cellar", id)).toEqual(no("held"));
});

it("gives a sent question to nobody again, a day later too", async () => {
  const id = await ask("attic");
  await claim("attic", id);
  expect(await sent("attic", id)).toEqual({ sent: true });
  for (const machine of ["galley", "pantry"]) expect(await claim("attic", id, machine)).toEqual(no("sent"));
  for (const column of ["claimed_at", "sent_at"]) await back("attic", column, 86_400);
  for (const machine of ["galley", "pantry"]) expect(await claim("attic", id, machine)).toEqual(no("sent"));
  expect(await sent("attic", id)).toEqual({ sent: true });
});

it("lets a sent mark stand from a machine whose claim was taken over", async () => {
  const id = await ask("larder");
  await claim("larder", id);
  await back("larder", "claimed_at", CLAIM_SECONDS + 1);
  expect(await claim("larder", id, "pantry")).toEqual(GIVEN);
  expect(await sent("larder", id)).toEqual({ sent: true });
  expect(await claim("larder", id, "pantry")).toEqual(no("sent"));
});

it("calls a question no longer open, a report and an unknown id closed, and keeps no row of them", async () => {
  const project = "scullery";
  const closed = [
    await ask(project, { answer: "yes", answeredAt: T0 }),
    await ask(project, { doneAt: T0 }),
    await ask(project),
    await ask(project, { kind: "report" }),
    "a99",
  ];
  await OPS["asks.archive"](db, { project, ids: [closed[2]] });
  for (const id of closed) expect(await claim(project, id)).toEqual(no("closed"));
  expect(await rows(project)).toEqual([]);
  expect(await sent(project, "a99")).toEqual({ sent: false });
});

it("is unsettled while the digest and the lead's lease name two machines, and given once they agree", async () => {
  const project = "brewhouse";
  const id = await ask(project);
  await OPS["records.put"](db, { kind: "digest", key: project, record: { machine: "galley" } });
  await db.query("insert into leads (project, machine) values ($1, 'pantry')", [project]);
  expect(await claim(project, id)).toEqual(no("unsettled"));
  await OPS["records.put"](db, { kind: "digest", key: project, record: { machine: "pantry" } });
  // By either machine: home or not, a console may push it.
  expect(await claim(project, id)).toEqual(GIVEN);
});

it("drops the claims of a project's closed questions at its next sent mark, no other project's", async () => {
  const [one, two] = [await ask("dairy"), await ask("dairy")];
  const elsewhere = await ask("smokehouse");
  expect(elsewhere).toBe(one);
  for (const id of [one, two]) await claim("dairy", id);
  // One id in two projects is two claims.
  expect(await claim("smokehouse", elsewhere, "pantry")).toEqual(GIVEN);
  for (const project of ["dairy", "smokehouse"]) {
    const { rev, ask: doc } = await OPS["asks.get"](db, { project, id: one });
    await OPS["asks.update"](db, { project, id: one, rev, ask: { ...doc, answer: "yes", answeredAt: T0 } });
  }
  expect(await rows("dairy")).toEqual([one, two]);
  expect(await sent("dairy", two)).toEqual({ sent: true });
  expect([await rows("dairy"), await rows("smokehouse")]).toEqual([[two], [elsewhere]]);
});

it("refuses a claim that names no machine, and a hub below its migration", async () => {
  await expect(OPS["asks.claimPush"](db, { project: "bakery", id: "a1" })).rejects.toThrow("no machine");
  const dir = testTempDir("hub-pushes-old-");
  const own = migrationFiles().find((f) => f.name === "console-push");
  for (const f of migrationFiles())
    if (f.n < Number(own?.n)) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
  const hub = await freshHub(testTempDir("hub-pushes-pg-"), undefined, { migrate: false });
  const old = await connect(hub.url);
  try {
    await migrate(old, { dir });
    for (const op of ["asks.claimPush", "asks.pushSent"])
      await expect(OPS[op](old, { project: "bakery", id: "a1", machine: "galley" })).rejects.toMatchObject({
        name: "HubOld",
      });
  } finally {
    await old.end();
    await hub.drop();
  }
});

it("gives no claim on a question judged able to wait, nor on an unjudged one, past its time too (RISA-6249, RISA-6310)", async () => {
  const soon = new Date(Date.now() + 600_000).toISOString();
  const [later, unjudged, past, now] = [
    await ask("deli", { verdict: "later", showAt: T0 }),
    await ask("deli", { verdict: undefined, showAt: soon }),
    await ask("deli", { verdict: undefined, showAt: T0, blocks: "now" }),
    await ask("deli", { showAt: soon }),
  ];
  for (const id of [later, unjudged, past]) expect(await claim("deli", id)).toEqual(no("waits"));
  expect(await claim("deli", now)).toEqual(GIVEN);
});

it("the hub shows the same questions now as this machine does, by each rule's own words (RISA-6249)", async () => {
  const [past, soon] = [T0, new Date(Date.now() + 600_000).toISOString()];
  const cases = [
    {},
    { showAt: past },
    { showAt: soon },
    { showAt: "soon" },
    { verdict: "now", showAt: soon },
    { verdict: "later", showAt: past },
    { verdict: "maybe", showAt: past },
    { verdict: "maybe", showAt: soon },
  ];
  for (const fields of cases) await ask("rules", { verdict: undefined, ...fields });
  const rows = await db.query(
    "select a.ask, public.ask_shows(a) as shows from asks a where a.project = 'rules' order by a.id",
  );
  const here = rows.map((/** @type {any} */ r) => shownNow(r.ask, Date.now()));
  expect(rows.map((/** @type {any} */ r) => r.shows)).toEqual(here);
  expect(here).toEqual([true, true, false, true, true, false, true, false]);
});
