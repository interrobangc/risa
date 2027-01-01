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

  describe("the row's own needs (RISA-6299)", () => {
    const must = ["ios-build"];
    const offers = (/** @type {string[]} */ machines, /** @type {string | null} */ unread = null) => ({
      whoOffers: () => ({ machines, unread }),
    });
    const why = (/** @type {any} */ r) => {
      expect(r).toEqual({ ok: false, why: expect.any(String) });
      return r.why;
    };

    it("starts where each is met, and is refused anywhere else, naming who offers it", () => {
      expect(mayStartHere({ must, has: ["ios-build"], ...offers([]) })).toEqual({ ok: true });
      const named = why(mayStartHere({ must, has: ["stack"], ...offers(["pantry", "galley"]) }));
      expect(named).toContain("pantry");
      expect(named).toContain("galley");
      expect(why(mayStartHere({ must, ...offers([]) }))).toContain("ios-build");
      expect(why(mayStartHere({ must, ...offers([], "the hub is out") }))).toContain("the hub is out");
      const two = why(mayStartHere({ must: ["iphone", "safari"], has: ["safari"], ...offers([]) }));
      expect(two).toContain("iphone");
      expect(two).not.toContain("safari");
    });

    it("is refused when it is kept for another machine, with the command that lets it go", () => {
      for (const works of [true, false, { unread: "the hub is out" }]) {
        const only = { machine: "pantry", works: () => works };
        expect(why(mayStartHere({ topic: "oven-timer", only }))).toContain("oven-timer flags-=on-pantry");
      }
    });

    it("says the cap first, and the account only once the needs are met", () => {
      const full = { cap: 1, running: 1, must, ...offers([]) };
      expect(mayStartHere(full)).toMatchObject({ ok: false, whole: true });
      const account = { ok: false, why: "crew is at its weekly limit" };
      expect(why(mayStartHere({ must, account, ...offers([]) }))).not.toContain("crew");
    });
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
    expect(mayStartHere({ account: { ok: false, why: "full" }, needs: never }).ok).toBe(false);
  });

  it("refuses with no account that has room, naming why", () => {
    const r = mayStartHere({ account: { ok: false, why: "crew is at its weekly limit" } });
    expect(r.ok).toBe(false);
    expect(/** @type {{ why: string }} */ (r).why).toContain("crew is at its weekly limit");
    // Another topic may open on another account.
    expect(r).not.toHaveProperty("whole");
  });
});
