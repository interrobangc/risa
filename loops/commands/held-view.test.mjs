// The tender's hold on a report, which lives twice (hub-ask-views, RISA-5393): in the command's rule
// (attention's leftToTender, as heldHere applies it to the sessions' records) and in the hub's view
// fleet_read.reports_held. One table of cases goes through both, over one mailbox. Each test runs in one transaction, whose now() stands still, so a
// case can sit a second either side of the window's end.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReader } from "../../types/hub-read.mjs";
import { heldRows, isReport, leftToTender } from "../attention/report-hold.ts";
import { REPORT_MIN } from "../attention/ask-record.ts";
import { reportMessage } from "../attention/report.ts";
import { publishFacts } from "../fleet/state-facts.ts";
import { recordFacts } from "../fleet/tender-facts.ts";
import { presenceFacts } from "../sessions/presence-facts.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { heldHere } from "./pickup-facts.ts";

const REPORT = reportMessage({
  kind: "fault",
  what: "the lighthouse lamp flickers",
  evidence: "three logs",
  workaround: "reset it",
  session: "slice-lamp-2",
  project: "harbor",
});
const FROM = { project: "harbor", machine: "pier", session: "slice-lamp-2" };
const WINDOW = REPORT_MIN * 60_000;
const BOTH = ["coordinator", "tender"];

/** The facts a machine's state tender publishes for the live SESSIONS ({ name, kind }) of the project whose store name is STORE. */
const factsOf = (machine, store, sessions) => {
  const project = `${store}-repo`; // the config's name, not the store's
  return [
    ...presenceFacts(
      sessions.map(({ name }) => ({ name, state: "idle" })),
      project,
      { machine, store, sessions: [] },
    ),
    ...recordFacts(
      { project, path: "/fictional", log: () => {} },
      () => sessions.map(({ name, kind = name }) => ({ name, record: { kind }, pending: null })),
      () => [],
    ),
  ];
};

/** A sessions folder with a record of this process, live, for each of NAMES. */
const recordsOf = (dir, names) => {
  mkdirSync(dir, { recursive: true });
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  for (const name of names)
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ pid: process.pid, kind: name, started }));
  return dir;
};

describe("the reports the tender holds, by the command's rule and by the hub's view", () => {
  /** @type {string} */
  let folder;
  /** @type {any} */
  let db;
  /** @type {() => Promise<void>} */
  let drop;
  beforeAll(async () => {
    folder = tempDir("held-view-");
    const hub = await freshHub(join(folder, "hub"));
    drop = hub.drop;
    db = await connect(hub.url);
  });
  afterAll(async () => {
    await db?.end();
    await drop?.();
    removeTemp(folder);
  });

  /** RUN in one transaction: its hub (for the operations), the reader over it, and its now() in ms. */
  const frozen = (run) =>
    db.tx(async (t) => {
      const hub = { query: t.query, exec: t.exec, tx: (fn) => fn(t) };
      const [{ now }] = await t.query("select now() as now");
      await run({ hub, reader: createReader((text) => t.query(text)), now: new Date(now).getTime() });
    });
  /** File one message in STORE's mailbox on MACHINE. */
  const file = async (hub, store, { id = store, machine = "pier", box = "", text = REPORT, sentAt }) => {
    await OPS["messages.sync"](hub, { entries: [{ id, from: FROM, to: store, text, sentAt }] });
    await OPS["mailbox.file"](hub, { project: store, machine, entries: [{ id, box, verified: true }] });
  };
  const publish = (hub, machine, facts, now) =>
    publishFacts(hub, { machine, facts, ttlSec: 60, now: new Date(now).toISOString() });

  const CASES = [
    { name: "a fresh report", age: 0, held: true },
    { name: "a report a second inside the window", age: WINDOW - 1000, held: true },
    { name: "a report a second past the window", age: WINDOW + 1000, held: false },
    { name: "a done report", age: 0, done: true, held: false },
    { name: "a plain message", age: 0, text: "the tide is in", held: false },
    { name: "a message quoting a report's opening", age: 0, text: `They wrote:\n${REPORT}`, held: false },
    {
      name: "a report's opening broken over a line",
      age: 0,
      text: "Report (fa\nult) from pier",
      held: false,
    },
    { name: "a report's opening with an empty kind", age: 0, text: "Report () from pier", held: false },
    { name: "no tender", age: 0, live: ["coordinator"], held: false },
    { name: "no coordinator", age: 0, live: ["tender"], held: false },
  ];

  it("both give one verdict for each case, and the same row for each held report", () =>
    frozen(async ({ hub, reader, now }) => {
      const cases = CASES.map((c, i) => ({ live: BOTH, ...c, store: `case-${i}` }));
      for (const { store, text, age, done } of cases) {
        await file(hub, store, { text, sentAt: new Date(now - age).toISOString() });
        if (done) await OPS["mailbox.done"](hub, { project: store, machine: "pier", box: "", num: 1 });
      }
      await publish(
        hub,
        "pier",
        cases.flatMap(({ store, live }) =>
          factsOf(
            "pier",
            store,
            live.map((name) => ({ name })),
          ),
        ),
        now,
      );
      for (const { name, store, live, held } of cases) {
        const [message] = await OPS["mailbox.list"](hub, {
          project: store,
          machine: "pier",
          box: "",
          done: true,
        });
        const holders = { tender: live.includes("tender"), coordinator: live.includes("coordinator") };
        expect(leftToTender(message, holders, now), `${name}, by the rule`).toBe(held);
        const env = { RISA_SESSIONS_DIR: recordsOf(join(folder, "sessions", store), live) };
        expect(heldHere([message], folder, env, now).held, `${name}, by the command`).toEqual(
          held ? [message] : [],
        );
        const rows = await reader.reports_held({ project: store });
        expect(rows.length, `${name}, by the view`).toBe(held ? 1 : 0);
        if (!held) continue;
        const [row] = heldRows([message], REPORT_MIN, now);
        const { sender, sent_at, hand_over_at, ...rest } = rows[0];
        expect({
          ...rest,
          from: sender,
          sentAt: new Date(sent_at).toISOString(),
          handOverAt: new Date(hand_over_at).toISOString(),
        }).toEqual({
          project: store,
          machine: "pier",
          id: row.id,
          from: row.from,
          sentAt: row.sentAt,
          holder: row.holder,
          handOverAt: row.handOverAt,
        });
      }
    }));

  it("the view counts a session live only by its own unexpired presence, on that machine, for that store, of its kind", () =>
    frozen(async ({ hub, reader, now }) => {
      const sentAt = new Date(now).toISOString();
      const stores = ["held", "elsewhere", "other-store", "other-kind-c", "other-kind-t", "expired"];
      for (const store of stores) await file(hub, store, { sentAt });
      const tender = { name: "tender" };
      const coordinator = { name: "coordinator" };
      await publish(
        hub,
        "pier",
        [
          ...factsOf("pier", "held", [tender, coordinator]),
          ...factsOf("pier", "elsewhere", [tender]),
          ...factsOf("pier", "other-store", [tender]),
          ...factsOf("pier", "third-store", [coordinator]),
          ...factsOf("pier", "other-kind-c", [tender, { ...coordinator, kind: "prd" }]),
          ...factsOf("pier", "other-kind-t", [{ ...tender, kind: "prd" }, coordinator]),
          ...factsOf("pier", "expired", [tender, coordinator]),
        ],
        now,
      );
      await publish(hub, "buoy", factsOf("buoy", "elsewhere", [coordinator]), now);
      await hub.query(
        "update machine_facts set expires_at = now() where kind = 'presence' and key = 'expired-repo/coordinator'",
      );
      const rows = await reader.reports_held();
      expect(rows.map((r) => r.project).filter((p) => stores.includes(p))).toEqual(["held"]);
    }));

  it("the view leaves out a dropped report and one in a session's own box", () =>
    frozen(async ({ hub, reader, now }) => {
      const sentAt = new Date(now).toISOString();
      await file(hub, "boxes", { id: "boxes-kept", sentAt });
      await file(hub, "boxes", { id: "boxes-dropped", sentAt });
      await file(hub, "boxes", { id: "boxes-own", box: "slice-lamp-2", sentAt });
      await OPS["messages.drop"](hub, { id: "boxes-dropped", reason: "a test" });
      await publish(
        hub,
        "pier",
        factsOf(
          "pier",
          "boxes",
          BOTH.map((name) => ({ name })),
        ),
        now,
      );
      expect((await reader.reports_held({ project: "boxes" })).map((r) => r.id)).toEqual(["m1"]);
    }));

  it("two machines' mailboxes each give their row, one number told apart by the machine", () =>
    frozen(async ({ hub, reader, now }) => {
      for (const machine of ["pier", "buoy"]) {
        await file(hub, "twin", { id: `twin-${machine}`, machine, sentAt: new Date(now).toISOString() });
        await publish(
          hub,
          machine,
          factsOf(
            machine,
            "twin",
            BOTH.map((name) => ({ name })),
          ),
          now,
        );
      }
      const rows = await reader.reports_held({ project: "twin" });
      expect(rows.map((r) => [r.machine, r.id])).toEqual([
        ["buoy", "m1"],
        ["pier", "m1"],
      ]);
    }));

  it("the cases' report is one", () => expect(isReport(REPORT)).toBe(true));
});
