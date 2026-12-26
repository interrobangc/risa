// May this start here (start-here.ts): the one answer a machine gives before it claims, with values.
// The machines (galley, pantry) are fictional.
import { describe, expect, it } from "vitest";
import { mayStartHere, needsOf } from "./start-here.ts";

describe("mayStartHere", () => {
  it("says yes with room, the tags and an account", () => {
    expect(
      mayStartHere({
        cap: 2,
        running: 1,
        needs: ["stack"],
        has: ["stack"],
        account: { ok: true, why: null },
      }),
    ).toEqual({ ok: true });
    expect(mayStartHere({})).toEqual({ ok: true });
  });

  it("refuses at the machine's lane cap, and never for a machine with none set", () => {
    expect(mayStartHere({ cap: 2, running: 2 })).toMatchObject({ ok: false });
    expect(mayStartHere({ cap: null, running: 9 })).toEqual({ ok: true });
  });

  it("refuses an unmet tag only while another working machine has it", () => {
    const needs = needsOf("### Slice 1\nStack: yes\n");
    expect(needs).toEqual(["stack"]);
    const elsewhere = mayStartHere({ needs, has: [], othersHave: () => "pantry" });
    expect(elsewhere.ok).toBe(false);
    expect(/** @type {{ why: string }} */ (elsewhere).why).toContain("pantry");
    // A project on one machine never waits for a machine that isn't there.
    expect(mayStartHere({ needs, has: [], othersHave: () => null })).toEqual({ ok: true });
    expect(needsOf("### Slice 1\nStack: no\n")).toEqual([]);
    // Nor starts where nobody can say who has it; a plan that can't be read may need any tag.
    expect(mayStartHere({ needs, has: [], othersHave: () => ({ unread: "the hub is out" }) })).toMatchObject({
      ok: false,
      why: expect.stringContaining("the hub is out"),
    });
    expect(needsOf(null)).toEqual(["stack"]);
  });

  it("refuses with no account that has room, naming why", () => {
    const r = mayStartHere({ account: { ok: false, why: "crew is at its weekly limit" } });
    expect(r.ok).toBe(false);
    expect(/** @type {{ why: string }} */ (r).why).toContain("crew is at its weekly limit");
  });

  it("refuses while the load gate is busy", () => {
    expect(mayStartHere({ busy: true }).ok).toBe(false);
  });
});
