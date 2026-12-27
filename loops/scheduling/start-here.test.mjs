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
        needs: () => ["stack"],
        has: ["stack"],
        account: { ok: true, why: null },
      }),
    ).toEqual({ ok: true });
    expect(mayStartHere({})).toEqual({ ok: true });
  });

  it("refuses at the machine's lane cap, and never for a machine with none set", () => {
    expect(mayStartHere({ cap: 2, running: 2 })).toMatchObject({ ok: false, whole: true });
    expect(mayStartHere({ cap: null, running: 9 })).toEqual({ ok: true });
  });

  it("refuses an unmet tag only while another working machine has it", () => {
    const needs = needsOf("### Slice 1\nStack: yes\n");
    expect(needs).toEqual(["stack"]);
    const elsewhere = mayStartHere({ needs: () => needs, has: [], othersHave: () => "pantry" });
    expect(elsewhere.ok).toBe(false);
    expect(/** @type {{ why: string }} */ (elsewhere).why).toContain("pantry");
    // A project on one machine never waits for a machine that isn't there.
    expect(mayStartHere({ needs: () => needs, has: [], othersHave: () => null })).toEqual({ ok: true });
    expect(needsOf("### Slice 1\nStack: no\n")).toEqual([]);
  });

  it("refuses while who has the tag, or what the topic needs, can't be told (RISA-5484)", () => {
    const needs = () => ["stack"];
    const othersHave = () => ({ unread: "pantry.machine.json: not JSON" });
    const r = mayStartHere({ needs, has: [], othersHave });
    expect(r).toMatchObject({ ok: false, why: expect.stringContaining("pantry.machine.json: not JSON") });
    expect(r).not.toHaveProperty("whole");
    expect(mayStartHere({ needs, has: ["stack"], othersHave })).toEqual({ ok: true });
    // Its plan unread: held whatever this machine has, and with no other machine known.
    const unread = { needs: () => ({ unread: "git can't show it" }), has: ["stack"] };
    expect(mayStartHere(unread)).toMatchObject({
      ok: false,
      why: expect.stringContaining("git can't show it"),
    });
    const all = mayStartHere({ needs: () => ({ unread: "no store", whole: true }) });
    expect(all).toMatchObject({ ok: false, whole: true });
    // Never asked of a start refused before it.
    const never = () => {
      throw new Error("read");
    };
    expect(mayStartHere({ busy: true, needs: never }).ok).toBe(false);
    expect(mayStartHere({ account: { ok: false, why: "full" }, needs: never }).ok).toBe(false);
  });

  it("refuses with no account that has room, naming why", () => {
    const r = mayStartHere({ account: { ok: false, why: "crew is at its weekly limit" } });
    expect(r.ok).toBe(false);
    expect(/** @type {{ why: string }} */ (r).why).toContain("crew is at its weekly limit");
    // Another topic may open on another account.
    expect(r).not.toHaveProperty("whole");
  });

  it("refuses while the load gate is busy", () => {
    expect(mayStartHere({ busy: true })).toMatchObject({ ok: false, whole: true });
  });
});
