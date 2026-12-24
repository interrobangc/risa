// Whether a topic's hand-over goes on, closes or closes for a replan (commands/close-verdict.ts), decided
// from the registry's rows and the dispatcher's facts; a whole rotation's outcomes are sessions/rotate's and
// rotate-standing's.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pick } from "../scheduling/pick.ts";
import { readGoes, spendGo, writeGo } from "../scheduling/door.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { belowWave, clearsHot, handOverGo, replanClose, standingClose } from "../scheduling/close-rules.ts";

describe("a hand-over's verdict", () => {
  it("clears hot files only for a standing row that has some", () => {
    const rows = [
      { topic: "f", flags: ["standing"], hot: ["loops/"] },
      { topic: "g", flags: ["standing"], hot: [] },
      { topic: "p", flags: [], hot: ["web/"] },
    ];
    expect(clearsHot(rows, "f")).toBe(true);
    expect(clearsHot(rows, "g")).toBe(false);
    expect(clearsHot(rows, "p")).toBe(false);
    expect(clearsHot(rows, "missing")).toBe(false);
  });

  it("closes for a replan a flagged row that isn't done or held (RISA-998)", () => {
    const rows = [
      { topic: "a", flags: ["replan"] },
      { topic: "b", flags: [] },
      { topic: "c", flags: ["replan", "done"] },
      { topic: "d", flags: ["hold", "replan"] },
      { topic: "e", flags: ["standing", "replan"] },
    ];
    expect(replanClose(rows, "a")).toBe(true);
    expect(replanClose(rows, "b")).toBe(false);
    expect(replanClose(rows, "c")).toBe(false);
    expect(replanClose(rows, "d")).toBe(false);
    expect(replanClose(rows, "e")).toBe(true);
    expect(replanClose(rows, "missing")).toBe(false);
  });

  it("gives replan-close's verdict its own codes: 0 close, 3 not, so a crash (1) reads as neither (RISA-3565)", () => {
    const cli = (topic, input) =>
      runGroup(
        process.execPath,
        [new URL("./close-verdict.ts", import.meta.url).pathname, "replan-close", topic],
        {
          input,
          encoding: "utf8",
        },
      ).status;
    const rows = JSON.stringify([
      { topic: "a", flags: ["replan"] },
      { topic: "b", flags: [] },
    ]);
    expect(cli("a", rows)).toBe(0);
    expect(cli("b", rows)).toBe(3);
    expect(cli("missing", rows)).toBe(3);
    expect(cli("a", "not json")).toBe(3);
  });

  describe("a standing topic's hand-over closes it when nothing runnable waits (RISA-952)", () => {
    const row = (topic, extra = {}) => ({ topic, flags: [], after: [], hot: [], state: "planned", ...extra });
    const fx = (extra = {}) => row("fx", { flags: ["standing"], state: "running", ...extra });
    const wts = [{ name: "fx", branch: "prd/fx" }];
    const caps = { prds: 1, planners: 1, fixesMin: 3 };
    const close = (rows, more = {}) => standingClose({ rows, worktrees: wts, caps, ...more }, "fx");

    it("closes one whose waiting items are all blocked", () => {
      expect(close([fx({ waiting: 0 })])).toBe("no waiting items");
      // Its items wait on another topic: an After not done, or a hot file a running topic shares.
      expect(close([fx({ waiting: 4, after: ["big"] }), row("big", { state: "to-write" })])).toBe(
        "nothing it could start: waits for big",
      );
      expect(
        close([fx({ waiting: 4, hot: ["loops/x"] }), row("big", { state: "running", hot: ["loops/"] })], {
          worktrees: [...wts, { name: "big", branch: "prd/big" }],
        }),
      ).toBe("nothing it could start: shares loops/x with big");
      // Held: the dispatcher never starts it.
      expect(close([fx({ waiting: 4, flags: ["standing", "hold"] })])).toMatch(
        /^nothing it could start: on hold/,
      );
      // Short of the wave minimum (RISA-1658): it closes and frees its lane, whatever else waits.
      expect(close([fx({ waiting: 1 }), row("fixes-bug", { flags: ["standing"], waiting: 4 })])).toBe(
        "1 waiting, under the wave minimum of 3",
      );
      expect(close([fx({ waiting: 2 })])).toBe("2 waiting, under the wave minimum of 3");
    });

    it("rotates one below the wave minimum on its go, and fixes-urgent under it (RISA-1658)", () => {
      const go = { by: "user", why: "ship it", at: "2027-01-15T08:00:00Z" };
      expect(close([fx({ waiting: 1 })], { waveGo: { fx: go } })).toBeNull();
      expect(close([fx({ waiting: 1 })], { waveGo: { other: go } })).toBe(
        "1 waiting, under the wave minimum of 3",
      );
      expect(belowWave({ rows: [fx({ waiting: 1 })], caps }, "fx")).toBe(true);
      expect(belowWave({ rows: [fx({ waiting: 3 })], caps }, "fx")).toBe(false);
      const urgent = row("fixes-urgent", { flags: ["standing"], state: "running", waiting: 2 });
      const facts = {
        rows: [urgent],
        worktrees: [{ name: "fixes-urgent", branch: "prd/fixes-urgent" }],
        caps,
      };
      expect(belowWave(facts, "fixes-urgent")).toBe(false);
      expect(standingClose(facts, "fixes-urgent")).toBeNull();
    });

    it("closes fixes-urgent with one item left; two, or one on a go, cut a wave, the go spent (RISA-1659)", () => {
      const go = { by: "user", why: "a big one", at: "2027-01-15T08:00:00Z" };
      const urgent = (/** @type {string[]} */ ids, more = {}) => ({
        rows: [
          row("fixes-urgent", {
            flags: ["standing"],
            state: "running",
            waiting: ids.length,
            waitingIds: ids,
          }),
        ],
        worktrees: [{ name: "fixes-urgent", branch: "prd/fixes-urgent" }],
        caps,
        ...more,
      });
      const LONE = "one urgent item left: it goes to a hotfix";
      expect(standingClose(urgent(["RISA-5"]), "fixes-urgent")).toBe(LONE);
      // The item test is scheduling/urgent-hotfix.ts's: the items given, a triaged one waits.
      expect(
        standingClose(
          urgent(["RISA-5"], { urgentItems: [{ id: "RISA-5", status: "triaged" }] }),
          "fixes-urgent",
        ),
      ).toBe(LONE);
      expect(standingClose(urgent(["RISA-5", "RISA-6"]), "fixes-urgent")).toBeNull();
      expect(handOverGo(urgent(["RISA-5", "RISA-6"]), "fixes-urgent", null)).toBeNull();
      // One on a go: a wave, and the hand-over spends the go; the next hand-over with one closes.
      const dir = join(testTempDir("wave-go-"), "goes");
      writeGo(dir, "fixes-urgent", go);
      const withGo = urgent(["RISA-5"], { waveGo: readGoes(dir) });
      const why = standingClose(withGo, "fixes-urgent");
      expect(why).toBeNull();
      expect(handOverGo(withGo, "fixes-urgent", why)).toEqual({
        go,
        what: "one urgent item, a wave and not a hotfix",
      });
      expect(spendGo(dir, "fixes-urgent")).toBeTruthy();
      const next = urgent(["RISA-7"], { waveGo: readGoes(dir) });
      expect(standingClose(next, "fixes-urgent")).toBe(LONE);
      expect(handOverGo(next, "fixes-urgent", LONE)).toBeNull();
    });

    it("closes a standing one under a dispatcher pause, unless its items are claimed (RISA-2859)", () => {
      const paused = { at: "2027-01-15T08:00:00Z", why: "usage limit" };
      const rows = [fx({ waiting: 4 }), row("other")];
      const facts = { rows, worktrees: wts, caps };
      // Runnable with a free lane: rotates unpaused, closes paused, the reason carrying the pause's why.
      expect(standingClose(facts, "fx")).toBeNull();
      const why = standingClose(facts, "fx", { paused });
      expect(why).toEqual(expect.any(String));
      expect(why).toContain(paused.why);
      expect(standingClose(facts, "fx", { paused: null })).toBeNull();
      // Its claimed items are a wave in flight: no close.
      expect(standingClose(facts, "fx", { paused, claimed: ["RISA-9"] })).toBeNull();
      // A non-standing topic: never.
      expect(standingClose(facts, "other", { paused })).toBeNull();
    });

    it("rotates one with a runnable item, as now", () => {
      expect(close([fx({ waiting: 3 }), row("other")])).toBeNull();
      expect(close([fx({ waiting: 3 }), row("other", { state: "hold" })])).toBeNull();
      // Its own open question isn't a block: a fresh session carries it.
      expect(
        close([fx({ waiting: 3 })], {
          asks: [{ id: "a1", kind: "question", topic: "fx", session: "prd-fx" }],
        }),
      ).toBeNull();
    });

    it("decides on a landed-but-planned row as the dispatcher's pick would (RISA-1003)", () => {
      const landed = { old: { sha: "abc1234def" } };
      // A landed-but-planned row starts in neither pick: fx, at the wave minimum, rotates.
      expect(close([fx({ waiting: 3 }), row("old", { waiting: 1 })], { landed })).toBeNull();
      // Below it, fx closes whether or not old could start (RISA-1658), and the pick on the facts
      // with fx closed starts neither old nor fx.
      expect(close([fx({ waiting: 1 }), row("old", { waiting: 1 })], { landed })).toBe(
        "1 waiting, under the wave minimum of 3",
      );
      const closed = pick({
        rows: [fx({ waiting: 1, state: "planned" }), row("old", { waiting: 1 })],
        worktrees: [],
        landed,
        caps,
      });
      expect(closed.action).toBe("none");
      expect(closed.reasons.find((r) => r.topic === "fx")?.why).toBe(
        "1 waiting, under the wave minimum of 3 (a go: pnpm prd dispatch --wave-go fx)",
      );
    });

    it("closes one past the fixes share, or whose lane fixes-urgent waits for (the user, 2026-12-01)", () => {
      const run = (t, extra = {}) => row(t, { flags: ["standing"], state: "running", waiting: 2, ...extra });
      const three = { prds: 3, planners: 1, fixesMin: 1 };
      const facts = (rows, names) => ({
        rows,
        worktrees: names.map((t) => ({ name: t, branch: `prd/${t}` })),
        caps: three,
      });
      const all = ["fixes-a", "fixes-b", "fixes-c"];
      const rows = all.map((t) => run(t));
      expect(standingClose(facts(rows, all), "fixes-c")).toBe(
        "fixes topics hold 2 of the 2 lanes they may (lane cap 3 - 1)",
      );
      // Under the share, it rotates as before.
      expect(standingClose(facts(rows.slice(1), all.slice(1)), "fixes-c")).toBeNull();
      // fixes-urgent waiting with no lane free: the next fixes hand-over gives it its lane.
      const urgent = row("fixes-urgent", { flags: ["standing"], waiting: 1 });
      const two = ["fixes-c", "big"];
      const withBig = [run("fixes-c"), row("big", { state: "running" }), urgent];
      expect(standingClose({ ...facts(withBig, two), caps: { ...three, prds: 2 } }, "fixes-c")).toBe(
        "fixes-urgent waits for a lane: it takes this one",
      );
      // A lone urgent item's hotfix takes the lane as its start would (RISA-1740).
      const lone = [run("fixes-c"), row("big", { state: "running" }), { ...urgent, waitingIds: ["RISA-5"] }];
      expect(standingClose({ ...facts(lone, two), caps: { ...three, prds: 2 } }, "fixes-c")).toBe(
        "fixes-urgent's RISA-5 waits for a lane: its hotfix takes this one",
      );
      // fixes-urgent itself rotates past the share.
      const u = ["fixes-a", "fixes-b", "fixes-urgent"];
      expect(
        standingClose(
          facts(
            u.map((t) => run(t)),
            u,
          ),
          "fixes-urgent",
        ),
      ).toBeNull();
    });

    it("sees another topic's replan row as a to-write one: no start in its place", () => {
      // A replan row is to be planned again, not started: alone, fx is the one the pick starts.
      expect(close([fx({ waiting: 3 }), row("rp", { flags: ["replan"], state: "replan" })])).toBeNull();
    });
  });
});
