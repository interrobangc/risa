// A report's filing (report-filing.ts): which item a report surely is, and, on the hub, that a filing
// made while the hub was down is found by its marker once it is filed, never made twice. Where each
// report ends on files is loops/commands/report-file.test.mjs's.
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { fileReport, sureMatch } from "./report-filing.ts";
import {
  T0,
  backlog,
  down,
  entryFiles,
  envOf,
  hubItems,
  notesOf,
  setClock,
  side,
  useQueueFixture,
} from "./test-backlog-queue-fixture.mjs";

useQueueFixture("report-filing-");

/** REPORT filed on the side, OVER its environment. */
const file = (
  /** @type {any} */ report,
  /** @type {Record<string, string>} */ over = {},
  orderItems = () => ({ items: new Map(), unread: [] }),
) => {
  const env = envOf(over);
  return fileReport(loadConfig({ path: side.config, env }), side.dir, report, { env, orderItems });
};
const REPORT = {
  title: "The well pump rattles",
  note: "Report m4 (fault) from prd-x in pond: it rattles.",
  marker: "Report m4 (fault) from prd-x in pond",
  topic: "garden",
};

describe("sureMatch", () => {
  const m = (
    /** @type {string} */ id,
    /** @type {string} */ status,
    exact = /** @type {any} */ ("title"),
  ) => ({
    id,
    status,
    exact,
    title: "",
    commit: "",
  });

  it("takes an open one over a finished, and never a score alone", () => {
    expect(sureMatch([m("a", "landed"), m("b", "ready")])?.id).toBe("b");
    expect(sureMatch([m("a", "landed"), m("b", "triaged", null)])?.id).toBe("a");
    expect(sureMatch([m("a", "triaged", null)])).toBeNull();
  });
});

describe("a report on the hub", () => {
  it("that would reopen an order's item in a held topic sends it to the inbox", async () => {
    expect((await backlog(["done", "B-2", "--no-commit", "dug"])).status).toBe(0);
    expect((await backlog(["prd", "set", "garden", "flags+=hold"])).status).toBe(0);
    const carried = () => ({
      items: new Map([["B-2", [{ project: "pond", lead: "One pass" }]]]),
      unread: [],
    });
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const { filed } = file({ title: "Beds rot", note: "Report m5: they rot.", item: "B-2" }, {}, carried);
    // Why it isn't in its topic is said (RISA-5892).
    expect(said.mock.calls.flat().join("\n")).toContain("B-2 goes to the inbox: ");
    said.mockRestore();
    expect(filed.end).toBe("reopened");
    const now = hubItems().find((/** @type {any} */ i) => i.id === "B-2");
    expect([now.status, now.prd]).toEqual(["inbox", ""]);
  });

  it("is filed once, and a rerun finds it and tells the project the first run left out", () => {
    expect(file(REPORT).filed).toEqual({ end: "added", lines: ["added B-4"] });
    expect(entryFiles()).toEqual([]);
    expect(file({ ...REPORT, notify: "pond" }).filed).toEqual({ end: "had", item: "B-4" });
    const made = hubItems().filter((/** @type {any} */ i) => i.title === REPORT.title);
    expect(made).toHaveLength(1);
    expect(made[0].notes.match(/Report m4/g)).toHaveLength(1);
    expect(made[0].notify).toBe("pond");
  });

  it("with the hub down is refused with the command's line, nothing queued", () => {
    for (const report of [REPORT, { ...REPORT, marker: undefined }])
      expect(() => file(report, down)).toThrow(/^backlog: the hub is down .*nothing was read or written$/);
    expect(entryFiles()).toEqual([]);
  });

  it("said to be new, with nothing to look for, queues while the hub is down and is filed after", () => {
    const fault = { ...REPORT, marker: undefined, item: "new" };
    const { filed } = file(fault, down);
    expect(filed).toMatchObject({ end: "added", lines: [expect.stringMatching(/^queued f1: /)] });
    expect(entryFiles()).toHaveLength(1);
    setClock(T0 + 120);
    // The next filing files what waits first.
    file({ ...REPORT, marker: undefined, item: "B-1" });
    expect(entryFiles()).toEqual([]);
    expect(hubItems().filter((/** @type {any} */ i) => i.title === REPORT.title)).toHaveLength(1);
  });

  it("notes the open item it is, by its title or by name", () => {
    const gate = { ...REPORT, title: "Gate creaks in the wind", marker: undefined };
    expect(file(gate).filed).toMatchObject({ end: "noted", item: { id: "B-1" } });
    expect(notesOf("B-1")).toContain(REPORT.note);
    expect(file({ ...REPORT, marker: undefined, item: "2" }).filed).toMatchObject({
      end: "noted",
      item: { id: "B-2" },
    });
    expect(file({ ...REPORT, marker: undefined, item: "B-99" }).filed).toEqual({
      end: "no-item",
      item: "B-99",
    });
  });
});
