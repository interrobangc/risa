// The session requests' step (step-requests.ts) through a fake door: what it does with one request, and in
// what order. The whole step on real files is dispatch-requests.test.mjs's.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnRequest, requestsStep } from "./step-requests.ts";
import { takeStep } from "./step.ts";

const NOW = 1767261600000;
const request = { id: "r1", kind: "backlog", name: "loaf", session: "backlog-loaf", from: "backlog" };

/**
 * @param {{ action?: string, asker?: string, askedAt?: string, answers?: Parameters<typeof fakeDoor>[0],
 *   fault?: { act: string, error: Error }, own?: object }} given
 */
const act = ({ action = "open", asker = "backlog", askedAt = "", answers = {}, fault, own = {} }) => {
  const { door, calls } = fakeDoor(answers);
  /** @type {string[]} */
  const said = [];
  const failing = fault && {
    [fault.act]: () => {
      throw fault.error;
    },
  };
  const d = /** @type {any} */ ({
    action,
    request: { ...request, ...own, from: asker, ...(askedAt ? { askedAt } : {}) },
    why: "the limit is reached",
  });
  const acted = actOnRequest(d, NOW, { ...door, ...failing }, (l) => void said.push(l));
  return { acted, said, calls, names: calls.map((c) => c[0]) };
};

describe("a session request", () => {
  it("is stamped before its session opens, then settled and told", () => {
    const { acted, said, calls, names } = act({});
    expect(acted).toBe(true);
    expect(names).toEqual(["stampRequest", "open", "settleRequest", "notice"]);
    expect(calls[2]).toEqual(["settleRequest", "r1", { state: "opened", confirmed: false, now: NOW }]);
    expect(said).toEqual(["session request r1: opened backlog-loaf"]);
  });

  it("is refused with the opener's words, and the coordinator's own told to its mailbox too", () => {
    const answers = { unopened: "the name is taken" };
    const { calls, names, said } = act({ answers });
    expect(names).not.toContain("tell");
    expect(calls[2]?.[2]).toMatchObject({ state: "refused", why: "the name is taken", confirmed: false });
    expect(said).toEqual(["session request r1: refused (the name is taken)"]);
    expect(act({ answers, asker: "coordinator" }).names).toContain("tell");
  });

  it("asked of the coordinator, tells its asker once: refused or served now, opened once the start watch confirms (RISA-5728)", () => {
    const askedAt = "2026-11-22T11:00:00Z";
    const told = (/** @type {Parameters<typeof act>[0]} */ given) =>
      act({ ...given, askedAt }).calls.filter(([name]) => name === "tell");
    const refused = told({ answers: { unopened: "the name is taken" } });
    expect(refused).toHaveLength(1);
    expect(refused[0]?.[2]).toEqual({ outcome: "refused", why: "the name is taken" });
    expect(told({ action: "serve" })).toHaveLength(1);
    expect(told({})).toEqual([]);
  });

  it("is served, with nothing opened, by a session that is up", () => {
    const { calls, names } = act({ action: "serve" });
    expect(names).toEqual(["settleRequest", "notice"]);
    expect(calls[0]?.[2]).toMatchObject({ state: "opened", confirmed: true });
  });

  describe("for a lead (RISA-1427)", () => {
    const own = { role: "lead", name: "tides", session: "lead-tides", remote: "lead - tides" };

    it("has its row put before its session opens, and taken back when it doesn't", () => {
      const { names, calls } = act({ own });
      expect(names).toEqual(["stampRequest", "putLead", "writeRecord", "open", "settleRequest", "notice"]);
      expect(calls[2]).toMatchObject(["writeRecord", "lead-tides", { leadRequest: "r1" }]);
      const failed = act({ own, answers: { unopened: "no wrapper" } });
      expect(failed.names).toEqual([
        "stampRequest",
        "putLead",
        "writeRecord",
        "open",
        "dropLead",
        "settleRequest",
        "notice",
      ]);
    });

    it("isn't opened when its row can't be put, and says when the row may be left", () => {
      const { calls, names } = act({ own, answers: { unput: "the hub is down", undropped: "no answer" } });
      expect(names).not.toContain("open");
      const settled = /** @type {any} */ (calls.find(([name]) => name === "settleRequest")?.[2]);
      expect(settled).toMatchObject({ state: "refused" });
      expect(settled.why).toMatch(/the hub is down.*no answer.*session close lead-tides/);
    });

    it("is served only by the session of its own open lead", () => {
      const served = (/** @type {string} */ leadRequest, othersLead = false) => {
        const records = { "lead-tides": /** @type {any} */ ({ leadRequest }) };
        const { calls } = act({ own, action: "serve", answers: { othersLead, records } });
        return /** @type {any} */ (calls.find(([name]) => name === "settleRequest"))[2].state;
      };
      expect([served("r1"), served("r1", true), served("r0")]).toEqual(["opened", "refused", "refused"]);
      // Up though its lead was closed: no late start of a refused one, which the watch would put its row for again.
      const { calls } = act({ own, action: "serve", answers: { othersLead: true } });
      expect(calls.find(([name]) => name === "settleRequest")?.[2]).toMatchObject({ closed: true });
    });
  });

  it("whose opener's line can't be built, is neither stamped nor settled", () => {
    const { door, calls } = fakeDoor({});
    const openerOf = () => {
      throw new Error("no wrapper");
    };
    const d = /** @type {any} */ ({ action: "open", request, why: "" });
    expect(() => actOnRequest(d, NOW, { ...door, openerOf }, () => {})).toThrow("no wrapper");
    expect(calls).toEqual([]);
  });

  it("cancelled since the tick read it, is passed over", () => {
    const error = Object.assign(new Error("r1 was cancelled"), { requestRefused: true });
    const { acted, names } = act({ fault: { act: "stampRequest", error } });
    expect([acted, names]).toEqual([false, []]);
  });

  it("keeps the note of a notice that failed", () => {
    const { calls, said } = act({ fault: { act: "notice", error: new Error("the board is full") } });
    expect(calls.at(-1)?.[2]).toMatchObject({ state: "opened", noticeFailed: "the board is full" });
    expect(said.at(-1)).toBe("  its notice failed: the board is full");
  });

  it("opens nothing where another machine leads, saying so in a dry run alone", () => {
    const notLead = "galileo leads bakery";
    const dir = testTempDir("requests-away-");
    const p = { requests: dir, state: join(dir, "state.json") };
    const g = { records: [], processes: () => new Map(), facts: { now: NOW } };
    writeFileSync(
      join(dir, "r1.json"),
      JSON.stringify({ ...request, state: "pending", requestedAt: "2026-01-01" }),
    );
    const taken = (/** @type {boolean} */ dryRun) =>
      takeStep(
        requestsStep,
        /** @type {any} */ ({ p, g, env: {}, mode: { dryRun, notLead, limited: false, hubDown: false } }),
        { opening: [] },
      );
    expect(taken(true)).toEqual({ lines: [`session request: waits (${notLead})`], result: false });
    expect(taken(false)).toEqual({ lines: [], result: false });
  });

  it("isn't taken while limited or with the hub down", () => {
    const mode = /** @type {any} */ ({ limited: false, hubDown: false });
    expect(requestsStep.runs(mode)).toBe(true);
    expect(
      requestsStep.runs({ ...mode, limited: true }) || requestsStep.runs({ ...mode, hubDown: true }),
    ).toBe(false);
  });
});
