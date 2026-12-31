// A landing's pull request on values (pr-ready.ts): no GitHub, no checkout, no records. The same
// inside a landing is land.test.mjs's and land-code-gate.test.mjs's.
import { describe, expect, it } from "vitest";

import { mergePr, openPr, prReady } from "./pr-ready.ts";

const TIP = "a".repeat(40);
const OLD = "b".repeat(40);
const LANDING = { branch: "prd/x", what: "x", trunk: "dev", risa: "risa", say() {} };
const GO = { outcome: "go" };
const NO = { outcome: "refuse", cause: "code-review", why: "no go", exit: 1 };
const refused = (cause) => ({ outcome: "refuse", cause, exit: 1 });

describe("openPr", () => {
  /** @param {(string | null)[]} found @param {boolean} [opens] */
  const open = (found, opens = true) => {
    const calls = [];
    const r = openPr(LANDING, {
      find: () => (calls.push("find"), found.shift() ?? null),
      open: () => (calls.push("open"), opens),
      warn() {},
    });
    return { r, calls };
  };

  it("takes the open PR, and opens one when there is none", () => {
    expect(open(["7"])).toEqual({ r: { outcome: "go", values: { number: "7" } }, calls: ["find"] });
    expect(open(["", "8"])).toEqual({
      r: { outcome: "go", values: { number: "8" } },
      calls: ["find", "open", "find"],
    });
  });

  it("refuses, cause gh, when gh can't list them, pr.sh fails or there is still none", () => {
    expect(open([null]).r).toMatchObject(refused("gh"));
    expect(open(["", null]).r).toMatchObject(refused("gh"));
    expect(open([""], false)).toMatchObject({ r: refused("gh"), calls: ["find", "open"] });
    expect(open(["", ""]).r).toMatchObject(refused("gh"));
  });
});

/**
 * prReady on READS (each a state, a [state, head], null or "no verdict"; the last repeats), its calls
 * in order.
 */
function ready(reads, pr = {}, facts = {}) {
  const calls = [];
  const left = [...reads];
  const seen = () => {
    const now = left.length > 1 ? left.shift() : left[0];
    if (now === null || now === "no verdict") return now;
    const [state, head = TIP] = [now].flat();
    return { state, head, url: "https://example.test/7", line: `codex: ${state}` };
  };
  const call = (name, answer) => (word) => {
    calls.push(word === undefined || typeof word === "object" ? name : `${name} ${word}`);
    return answer;
  };
  const r = prReady(
    {
      ...LANDING,
      ...{ number: "7", base: "dev", prd: true, row: "standing", codexOff: "" },
      ...{ noReview: false, byUser: false, order: "", synced: false, before: "", wait: "20" },
      ...pr,
    },
    {
      tip: () => TIP,
      need: () => ({ none: false, off: "" }),
      read: seen,
      pause: call("pause"),
      push: call("push", true),
      review: call("review", 0),
      fileLate: call("file"),
      codeGate: call("code", GO),
      creditsGate: call("credits", { ...GO, values: { reviewed: "1" } }),
      authorize: call("authorize", GO),
      ...facts,
    },
  );
  return { r, calls };
}

describe("prReady", () => {
  it("lands a standing row's branch on Codex's clean verdict, asking no code review", () => {
    const { r, calls } = ready(["clean"]);
    expect(r).toMatchObject({
      outcome: "go",
      values: { tip: TIP, head: TIP, state: "clean", codex_off: "" },
    });
    expect(calls).toEqual([]);
  });

  it("refuses findings, a stale and a failed verdict, cause codex, and an unread PR, cause gh", () => {
    for (const state of ["findings", "stale", "too-long", "out-of-credits"])
      expect(ready([state]).r, state).toMatchObject(refused("codex"));
    expect(ready(["no verdict"]).r).toMatchObject(refused("codex"));
    expect(ready([null]).r).toMatchObject(refused("gh"));
  });

  it("needs no review of a change owed none, a hotfix's too (RISA-5778)", () => {
    const docs = { need: () => ({ none: true, off: "" }) };
    const { r, calls } = ready(["waiting"], { row: "topic" }, docs);
    expect(r.outcome).toBe("go");
    expect(calls).toEqual([]);
    const hotfix = ready(["waiting"], { prd: false, row: "" }, docs);
    expect([hotfix.r.outcome, hotfix.calls]).toEqual(["go", []]);
  });

  describe("a topic wave", () => {
    const wave = { row: "topic" };

    it("passes its code review as well as Codex", () => {
      expect(ready(["clean"], wave).calls).toEqual(["code"]);
      expect(ready(["clean"], wave, { codeGate: () => NO }).r).toEqual(NO);
      expect(ready(["findings"], wave).r).toMatchObject(refused("codex"));
      expect(ready(["findings"], { row: "builder" }).r).toMatchObject(refused("codex"));
    });

    it("refuses with no go before it waits for Codex", () => {
      const { r, calls } = ready(["waiting"], wave, { codeGate: () => NO });
      expect(r).toEqual(NO);
      expect(calls).toEqual([]);
    });

    it("lands on its code review alone with Codex off, out of credits or with no environment", () => {
      const off = ready(["waiting"], { ...wave, codexOff: "codexReview.topic" });
      expect(off.r.values?.codex_off).toContain("codexReview.topic");
      expect(off.calls).toEqual(["code", "code"]);
      for (const state of ["out-of-credits", "no-environment"])
        expect(ready([state], wave), state).toMatchObject({ r: { outcome: "go" }, calls: ["code", "code"] });
    });

    it("whose row is unread leaves it to the code gate, which hears what Codex said of which head", () => {
      const heard = [];
      const codeGate = (seen) => (heard.push([seen.state, seen.head]), GO);
      expect(ready(["findings"], { row: "unread" }, { codeGate }).r.outcome).toBe("go");
      expect(heard).toEqual([["findings", TIP]]);
    });
  });

  describe("a standing row's branch or a hotfix with no review of Codex's coming", () => {
    it("takes the code review in its place when the type is off", () => {
      const off = { codexOff: "codexReview.fixTopic" };
      expect(ready(["waiting"], off).calls).toEqual([
        expect.stringContaining("credits Codex's review is turned off"),
      ]);
      expect(ready(["waiting"], off, { creditsGate: () => NO }).r).toEqual(NO);
      const clean = ready(["clean"], off);
      expect(clean.calls).toEqual([]);
      expect(clean.r.values?.codex_off).toBe("");
    });

    it("takes the code review whatever Codex said, when what the change is turned Codex off", () => {
      const skill = { need: () => ({ none: false, off: "what the change is" }) };
      const said = [expect.stringContaining("credits Codex's review is turned off by what the change is")];
      expect(ready(["clean"], {}, skill).calls).toEqual(said);
      expect(ready(["clean"], {}, { ...skill, creditsGate: () => NO }).r).toEqual(NO);
      const heard = [];
      const codeGate = (seen) => (heard.push(seen.state), GO);
      ready(["clean"], { row: "unread" }, { ...skill, codeGate });
      expect(heard).toEqual(["not-asked"]);
      expect(ready(["clean"], {}, { need: () => ({ none: true, off: "" }) }).calls).toEqual([]);
    });

    it("never lands on an order of the user's in place of a review Codex can give (RISA-5767)", () => {
      const ordered = { noReview: true, byUser: true, order: "p9" };
      for (const more of [{}, { synced: true, before: "out-of-credits" }]) {
        const { r, calls } = ready(["findings"], { ...ordered, ...more });
        expect(r).toMatchObject(refused("codex"));
        expect(calls).toEqual([]);
      }
      expect(ready(["out-of-credits"], ordered).calls).toEqual([expect.stringMatching(/^credits /)]);
    });

    it("out of credits, takes it only under --no-review; another state takes a word", () => {
      expect(ready(["out-of-credits"]).r).toMatchObject(refused("codex"));
      const no = { noReview: true };
      expect(ready(["out-of-credits"], no).calls).toEqual(["credits Codex is out of credits"]);
      expect(ready(["findings"], no).calls).toEqual([expect.stringMatching(/^authorize /)]);
      expect(ready(["findings"], no, { authorize: () => NO }).r).toEqual(NO);
    });

    it("judges the word and the review in Codex's place on the tip it pins the merge to", () => {
      const tips = [OLD, TIP];
      const judged = [];
      const on = (_because, tip) => (judged.push(tip), GO);
      const facts = { tip: () => tips.shift(), creditsGate: on, authorize: on };
      const no = { noReview: true };
      expect(ready([["out-of-credits", OLD]], no, facts).r.values?.tip).toBe(OLD);
      tips.unshift(OLD);
      ready([["findings", OLD]], no, facts);
      expect(judged).toEqual([OLD, OLD]);
    });

    it("names why the review stood in for Codex, for the last look, and nothing where Codex or a word let it through (RISA-6011)", () => {
      const standIn = (...args) => ready(...args).r.values?.stand_in;
      expect(standIn(["waiting"], { codexOff: "the config" })).toContain("turned off by the config");
      expect(standIn(["out-of-credits"], { noReview: true })).toBe("Codex is out of credits");
      expect(standIn(["clean"], { codexOff: "the config" })).toBe("");
      expect(standIn(["waiting"], { codexOff: "the config" }, { creditsGate: () => GO })).toBe("");
      expect(standIn(["findings"], { noReview: true })).toBe("");
      expect(standIn(["out-of-credits"], { row: "topic" })).toBe("");
    });

    it("judges what the change is once, on the tip it pins the merge to (RISA-6012)", () => {
      const judged = [];
      // The branch is ordinary docs by the time it is asked again: the pinned tip was owed a review.
      const need = (tip) => (judged.push(tip), { none: judged.length > 1, off: "" });
      expect(ready(["waiting", "findings"], { row: "topic" }, { need }).r).toMatchObject(refused("codex"));
      expect(judged).toEqual([TIP]);
    });

    it("reads a topic wave's code review on that tip too, whatever the branch is by then (RISA-6012)", () => {
      const read = [];
      const codeGate = (_seen, tip) => (read.push(tip), GO);
      const tips = [TIP, OLD, OLD];
      const facts = { tip: () => tips.shift(), codeGate };
      expect(ready(["out-of-credits"], { row: "topic" }, facts).r.values?.tip).toBe(TIP);
      expect(read).toEqual([TIP, TIP]);
    });

    it("asks the word again after a sync, but the user's", () => {
      const again = { noReview: true, before: "findings", synced: true };
      expect(ready(["findings"], again).calls).toHaveLength(1);
      expect(ready(["findings"], { ...again, byUser: true }).calls).toEqual([]);
      expect(ready(["findings"], { ...again, byUser: true, before: "" }).calls).toHaveLength(1);
    });
  });

  describe("a head that isn't the local tip", () => {
    it("is pushed over and reviewed again, and lands clean", () => {
      const { r, calls } = ready([["clean", OLD], "stale", "clean"]);
      expect(calls).toEqual(["push", "review true"]);
      expect(r).toMatchObject({ outcome: "go", values: { head: TIP, head_pushed: "" } });
    });

    it("is pushed with no review asked where none is needed, and the report says so", () => {
      for (const pr of [{ noReview: true }, { row: "unread" }, { row: "topic", codexOff: "the config" }]) {
        const { r, calls } = ready([["clean", OLD], "stale"], pr);
        expect(calls[0]).toBe("push");
        expect(calls).not.toContain("review true");
        expect(r.values?.head_pushed).toContain("bbbbbbb");
      }
    });

    it("refuses, cause stale-head, when the push fails or GitHub never shows it", () => {
      expect(ready([["clean", OLD]], {}, { push: () => false }).r).toMatchObject(refused("stale-head"));
      const { r, calls } = ready([["clean", OLD]]);
      expect(r).toMatchObject(refused("stale-head"));
      expect(calls.filter((c) => c === "pause")).toHaveLength(5);
    });

    it("is given time to show land's own sync before it is pushed", () => {
      const { calls } = ready([["clean", OLD], ["clean", OLD], "clean"], { synced: true, before: "clean" });
      expect(calls).toEqual(["pause", "pause"]);
    });
  });

  describe("a review waited for", () => {
    it("runs already: waited for, never asked for again", () => {
      expect(ready(["waiting", "clean"]).calls).toEqual(["review false"]);
      expect(ready(["waiting"], { noReview: true }).calls).not.toContain("review false");
    });

    it("is asked for where land's sync staled a clean verdict, and only there", () => {
      const synced = { synced: true, before: "clean" };
      expect(ready(["stale", "clean"], synced).calls).toEqual(["review true"]);
      expect(ready(["stale"], { ...synced, before: "stale" }).calls).toEqual([]);
    });

    it("refuses, cause codex, with what came of it; a head that moved is stale-head", () => {
      for (const [code, says] of [
        [1, "findings"],
        [4, "credits"],
        [75, "within 20 min"],
        [3, "exited 3"],
      ]) {
        const { r } = ready(["waiting", "findings"], {}, { review: () => code });
        expect(r).toMatchObject(refused("codex"));
        expect(r.outcome === "refuse" && r.why).toContain(says);
      }
      expect(ready(["waiting", ["clean", OLD]]).r).toMatchObject(refused("stale-head"));
    });

    it("with findings has the small ones filed, and lands where that leaves a clean verdict (RISA-6054)", () => {
      const synced = { synced: true, before: "clean" };
      const found = { review: () => 1 };
      const filed = ready(["stale", "findings", "clean"], synced, found);
      expect([filed.r.outcome, filed.calls.filter((c) => c === "file")]).toEqual(["go", ["file"]]);
      expect(ready(["stale", "findings"], synced, found).r).toMatchObject(refused("codex"));
      expect(ready(["stale", "findings", ["clean", OLD]], synced, found).r).toMatchObject(
        refused("stale-head"),
      );
      expect(ready(["stale", "stale"], synced, { review: () => 75 }).calls).not.toContain("file");
    });

    it("that turns out not to come leaves a topic wave its code review", () => {
      const facts = { review: () => 4 };
      for (const row of ["topic", "builder"])
        expect(ready(["waiting", "out-of-credits"], { row }, facts).r.outcome, row).toBe("go");
      expect(ready(["waiting", "out-of-credits"], {}, facts).r).toMatchObject(refused("codex"));
    });
  });
});

describe("mergePr", () => {
  /** @param {string[]} errs each try's error, "" a merge @param {boolean} [merged] */
  const merge = (errs, merged = false) => {
    let tries = 0;
    const r = mergePr(
      { number: "7", url: "u", resume: "risa land --resume prd/x" },
      {
        merge: () => ({ ok: errs[tries] === "", err: errs[tries++] }),
        transient: (err) => err === "502",
        merged: () => merged,
        pause() {},
        say() {},
        warn() {},
      },
    );
    return { outcome: r.outcome, tries };
  };

  it("tries a transient error again, three times at most, and any other once", () => {
    expect(merge([""])).toEqual({ outcome: "go", tries: 1 });
    expect(merge(["502", "502", ""])).toEqual({ outcome: "go", tries: 3 });
    expect(merge(["502", "502", "502"])).toEqual({ outcome: "refuse", tries: 3 });
    expect(merge(["not mergeable"])).toEqual({ outcome: "refuse", tries: 1 });
  });

  it("never merges again what GitHub merged despite its error", () => {
    expect(merge(["502"], true)).toEqual({ outcome: "go", tries: 1 });
    expect(merge(["not mergeable"], true)).toEqual({ outcome: "refuse", tries: 1 });
  });
});
