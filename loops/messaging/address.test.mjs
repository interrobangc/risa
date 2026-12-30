// The session an address names (address.ts), over made-up facts: every kind of address, and every way
// one is refused.
import { describe, expect, it } from "vitest";
import {
  EndedSliceError,
  checkTo,
  consoleTarget,
  notLiveWarning,
  orchestratorIn,
  resolveTo,
} from "./address.ts";
import { MessageError } from "./messages.ts";
import { NOBODY, naming, never } from "./send-fixture.ts";

/** @param {string} to @param {Partial<import("./address.ts").AddressFacts>} [facts] */
const resolved = (to, facts = {}) => resolveTo(to, { ...NOBODY, ...facts }, naming);
const unread = (/** @type {string} */ what) => () => {
  throw new Error(`${what} unreadable`);
};
/** Facts none of which may be asked for but the live names. */
const UNASKED = { topics: never("topics"), elsewhere: never("claims"), ended: never("an ended slice") };

describe("checkTo", () => {
  it.each(["console", "risa", "planner:rye", "", "-rye", "two words", "orchestrator:rye"])(
    "refuses %j",
    (to) => {
      expect(() => checkTo(to)).toThrow(MessageError);
    },
  );

  it("lets a session's name through, and backlog and coordinator", () => {
    for (const to of ["backlog", "coordinator", "prd-rye", "slice-rye-2", "hotfix-crumbs"])
      expect(() => checkTo(to)).not.toThrow();
  });
});

describe("orchestratorIn", () => {
  it("refuses an orchestrator of no topic, naming the forms an address takes", () => {
    const unnamed = { orchestratorOf: never("a name") };
    expect(() => orchestratorIn("orchestrator:", unnamed)).toThrow(/names no topic; --to takes backlog,/);
  });

  it("names a topic's orchestrator, and leaves any other name", () => {
    expect(orchestratorIn("orchestrator:rye", naming)).toBe("prd-rye");
    expect(orchestratorIn("rye", naming)).toBe("rye");
  });
});

describe("resolveTo", () => {
  it("takes backlog, coordinator and a live session's name, asking for nothing else", () => {
    for (const to of ["backlog", "coordinator", "tender"])
      expect(resolved(to, { ...UNASKED, live: new Set(["tender"]) })).toBe(to);
    expect(resolved("orchestrator:rye", { ...UNASKED, live: new Set(["prd-rye"]) })).toBe("prd-rye");
  });

  it("takes a topic as its orchestrator, and an orchestrator's or a planner's name of one before it runs", () => {
    const topics = () => new Set(["rye"]);
    for (const [to, name] of [
      ["rye", "prd-rye"],
      ["orchestrator:rye", "prd-rye"],
      ["prd-rye", "prd-rye"],
      ["plan-rye", "plan-rye"],
    ])
      expect(resolved(to, { topics, elsewhere: never("claims") })).toBe(name);
  });

  it("refuses a slice's name of a registered topic that nothing runs", () => {
    expect(() => resolved("slice-rye-2", { topics: () => new Set(["rye"]) })).toThrow(/no live session/);
  });

  it("takes a name another machine runs, though the topics can't be read", () => {
    const elsewhere = (/** @type {string} */ name) => name === "slice-rye-2";
    expect(resolved("slice-rye-2", { elsewhere })).toBe("slice-rye-2");
    expect(resolved("slice-rye-2", { elsewhere, topics: unread("topics") })).toBe("slice-rye-2");
  });

  it("refuses an ended slice with its restart, even when topics or claims can't be read", () => {
    const ended = () => "risa slice rye 2 --restart";
    for (const facts of [{}, { topics: unread("topics") }, { elsewhere: unread("claims") }])
      expect(() => resolved("slice-rye-2", { ended, ...facts })).toThrow(
        expect.objectContaining({ session: "slice-rye-2", restart: ended() }),
      );
    expect(() => resolved("slice-rye-2", { ended })).toThrow(EndedSliceError);
    expect(resolved("slice-rye-2", { ended, elsewhere: () => true })).toBe("slice-rye-2");
  });

  it("refuses a name nothing answers to, naming the forms an address takes", () => {
    for (const to of ["nobody", "hotfix-crumbs", "orchestrator:rye"])
      expect(() => resolved(to)).toThrow(/named .*orchestrator:<topic>/);
  });

  it("takes an open lead that is down, refuses a closed one, and names the hub when that can't be read (RISA-1427)", () => {
    const openLead = (/** @type {string} */ name) => name === "lead-tides";
    const topics = never("topics");
    expect(resolved("lead-tides", { openLead, topics })).toBe("lead-tides");
    expect(() => resolved("lead-piers", { openLead })).toThrow(/no live session/);
    expect(() => resolved("lead-tides", { openLead: unread("the leads"), topics })).toThrow(
      /open lead can't be read from the hub.*the leads unreadable/,
    );
    const facts = { ...NOBODY, openLead };
    expect(notLiveWarning("lead-tides", facts, naming)).toContain("once it is back");
    expect(notLiveWarning("lead-tides", { ...facts, live: new Set(["lead-tides"]) }, naming)).toBeNull();
  });

  it("names what it couldn't read, the claims first, never that no session is there", () => {
    const topics = unread("topics");
    expect(() => resolved("nobody", { topics })).toThrow(/registry can't be read.*topics unreadable/);
    expect(() => resolved("nobody", { topics, elsewhere: unread("claims") })).toThrow(
      /hub can't be read.*claims unreadable.*topics unreadable.*--to takes/,
    );
  });
});

describe("consoleTarget", () => {
  const records = new Map([
    ["prd-alpha", { topic: "alpha", live: true }],
    ["plan-beta", { topic: null, live: false }],
  ]);
  const none = () => false;

  it("files backlog and coordinator by role, a live record in its mailbox, and queues an unknown name", () => {
    expect(consoleTarget("backlog", { records: new Map(), claimed: none }, naming)).toEqual({
      kind: "backlog",
    });
    expect(consoleTarget("coordinator", { records: new Map(), claimed: none }, naming)).toEqual({
      kind: "coordinator",
    });
    expect(consoleTarget("prd-alpha", { records, claimed: none }, naming)).toEqual({ kind: "session" });
    expect(consoleTarget("hotfix-gamma", { records, claimed: none }, naming)).toEqual({ kind: "queue" });
  });

  it("refuses a recordless name whose topic no machine runs, and queues it once one does (RISA-2389)", () => {
    const r = consoleTarget("slice-gamma-1", { records, claimed: none }, naming);
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("gamma");
    expect(consoleTarget("slice-gamma-1", { records, claimed: (t) => t === "gamma" }, naming)).toEqual({
      kind: "queue",
    });
  });

  it("refuses an ended record unless another machine claims its topic (from its name)", () => {
    expect(consoleTarget("plan-beta", { records, claimed: none }, naming)).toMatchObject({ kind: "refused" });
    expect(consoleTarget("plan-beta", { records, claimed: (t) => t === "beta" }, naming)).toEqual({
      kind: "queue",
    });
  });

  it("files one ended idle here in its mailbox, which brings its topic back, unless another machine runs it (RISA-5336)", () => {
    const idle = new Map([["prd-alpha", { topic: "alpha", live: false, idle: true }]]);
    expect(consoleTarget("prd-alpha", { records: idle, claimed: none }, naming)).toEqual({ kind: "session" });
    expect(consoleTarget("prd-alpha", { records: idle, claimed: () => true }, naming)).toEqual({
      kind: "queue",
    });
  });

  it("asks for an ended record's topic by the record, not its name", () => {
    const moved = new Map([["prd-old", { topic: "gamma", live: false }]]);
    expect(consoleTarget("prd-old", { records: moved, claimed: (t) => t === "gamma" }, naming)).toEqual({
      kind: "queue",
    });
  });

  it("refuses a slice with no record while its prd runs here", () => {
    const r = consoleTarget("slice-alpha-2", { records, claimed: none }, naming);
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("prd-alpha");
  });
});
