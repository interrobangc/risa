// A PR's late Codex passes (codex-late.ts): from the third, a finding below P1 is filed, answered and
// resolved and no longer holds; P0, P1, one with no priority, and one that can't be filed or resolved do.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LATE_PASS, fileLate, hasLate, lateLines, lateOf } from "./codex-late.ts";
import { verdict } from "./codex-verdict.ts";

const finding = (priority, n) => ({
  where: `src/dose.ts:${n}`,
  what: `${priority ? `${priority} ` : ""}finding ${n}`,
  thread: `T_${n}`,
  priority,
});
const failed = (findings, codexPasses) => ({
  result: "failed",
  note: `${findings.length} finding(s)`,
  findings,
  others: [],
  codexPasses,
});
/** The facts, each command's calls kept: BACKLOG and REVIEW answer by call, an item a call by default. */
function facts({ backlog, review } = {}) {
  const calls = { backlog: [], review: [] };
  const run = (name, answer) => (args) => {
    calls[name].push(args);
    return Promise.resolve({ status: 0, stdout: "", stderr: "", ...answer?.(args, calls[name].length) });
  };
  return {
    calls,
    branch: "prd/doses",
    name: "doses",
    backlog: run("backlog", backlog ?? ((_, n) => ({ stdout: `added RISA-${900 + n}\n` }))),
    review: run("review", review),
  };
}

describe("a PR's late Codex passes", () => {
  it("counts a PR's passes by Codex's receipts, a clean pass's comment and a review with findings", () => {
    const passes = (name) =>
      verdict(
        JSON.parse(readFileSync(new URL(`../codex-review.fixtures/${name}.json`, import.meta.url), "utf8")),
      ).passes;
    expect([passes("waiting"), passes("findings"), passes("clean")]).toEqual([0, 1, 2]);
  });

  it("leaves the first two passes' findings to be fixed, whatever their priority", async () => {
    const f = facts();
    const answer = failed([finding("P2", 1), finding("P3", 2)], LATE_PASS - 1);
    expect(await fileLate(answer, f)).toBe(answer);
    expect((await fileLate(failed([finding("P1", 1)], LATE_PASS), f)).findings).toEqual([finding("P1", 1)]);
    expect((await fileLate({ ...answer, codexPasses: undefined }, f)).result).toBe("failed");
    expect(f.calls).toEqual({ backlog: [], review: [] });
  });

  it("files the third pass's findings below P1, answers and resolves their threads, and passes", async () => {
    const f = facts();
    const got = await fileLate(failed([finding("P2", 1), finding("P3", 2)], LATE_PASS), f);
    expect(got).toMatchObject({ result: "passed", findings: [] });
    expect(got.others.map((o) => o.item)).toEqual(["RISA-901", "RISA-902"]);
    expect(f.calls.backlog[0].slice(0, 3)).toEqual(["add", "bug", "src/dose.ts:1: finding 1"]);
    expect(f.calls.backlog[0].at(-1)).toContain("pass 3 of prd/doses's PR");
    const [name, reply, thread, text, resolve, resolved] = f.calls.review[0];
    expect([name, reply, thread, resolve, resolved]).toEqual(["doses", "--reply", "T_1", "--resolve", "T_1"]);
    expect(text).toContain("RISA-901");
    const lines = lateLines(lateOf([got]));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("RISA-901: src/dose.ts:1: P2 finding 1");
  });

  it("still holds on a P0, a P1 and a finding with no priority, filing the rest", async () => {
    const f = facts();
    const all = [finding("P1", 1), finding("P2", 2), finding(null, 3), finding("P0", 4)];
    const got = await fileLate(failed(all, 5), f);
    expect(got.result).toBe("failed");
    expect(got.findings.map((x) => x.thread)).toEqual(["T_1", "T_3", "T_4"]);
    expect(got.others.map((x) => x.thread)).toEqual(["T_2"]);
    expect(f.calls.review).toHaveLength(1);
    const none = await fileLate(failed([finding("P1", 1)], 5), f);
    expect([none.result, lateLines(lateOf([none]))]).toEqual(["failed", []]);
  });

  it("holds on a finding it can't file or resolve, and on one that only looks like an existing item", async () => {
    const refused = facts({ backlog: () => ({ status: 1, stderr: "backlog: the hub said no\n" }) });
    const unfiled = await fileLate(failed([finding("P2", 1)], 3), refused);
    expect(unfiled.result).toBe("failed");
    expect(unfiled.findings[0].what).toContain("NOT FILED: backlog: the hub said no");
    expect(refused.calls.review).toEqual([]);

    const open = facts({ review: () => ({ status: 3, stderr: "couldn't resolve thread T_1\n" }) });
    const unresolved = await fileLate(failed([finding("P2", 1)], 3), open);
    expect(unresolved.result).toBe("failed");
    expect(unresolved.findings[0].what).toContain("filed as RISA-901, but its thread isn't resolved");

    // `backlog add` stops on shared words, over landed items too: another fault's item is no filing of this one.
    const stderr = [
      "backlog: this looks like what's already filed or in the inbox; nothing was added:",
      "  RISA-640 (landed) src/dose.ts:381: Handle awake directions in scheduleFrom",
      "Note the existing item (risa backlog note RISA-<n> …), or rerun with --anyway.",
    ].join("\n");
    const alike = facts({ backlog: () => ({ status: 3, stderr }) });
    const held = await fileLate(failed([finding("P2", 1)], 4), alike);
    expect(held.result).toBe("failed");
    expect(held.findings[0].what).toContain("NOT FILED: it looks like RISA-640");
    expect(alike.calls.review).toEqual([]);
  });

  it("files nothing while another check of the call hasn't passed, and says which (RISA-5167)", async () => {
    const f = { ...facts(), notNow: "GitHub tests didn't pass" };
    const answer = failed([finding("P2", 1), finding("P1", 2)], LATE_PASS);
    expect(hasLate(answer)).toBe(true);
    expect(hasLate(failed([finding("P1", 2)], LATE_PASS))).toBe(false);
    expect(hasLate(failed([finding("P2", 1)], LATE_PASS - 1))).toBe(false);
    const got = await fileLate(answer, f);
    expect(got.result).toBe("failed");
    expect(got.findings.map((x) => x.thread)).toEqual(["T_1", "T_2"]);
    expect(got.findings[0].what).toContain("NOT FILED: GitHub tests didn't pass");
    expect(f.calls).toEqual({ backlog: [], review: [] });
  });

  it("starts no command once the time limit has fired (RISA-5170)", async () => {
    // The limit ends the first finding's hung add: the second's never starts.
    let over = false;
    const hung = facts({
      backlog: () => {
        over = true;
        return { status: null, stderr: "" };
      },
    });
    const got = await fileLate(failed([finding("P2", 1), finding("P3", 2)], 3), {
      ...hung,
      stopped: () => (over ? "the time limit" : null),
    });
    expect(got.result).toBe("failed");
    expect(hung.calls.backlog).toHaveLength(1);
    expect(got.findings[0].what).toContain("NOT FILED: the time limit came during its filing");
    expect(got.findings[1].what).toContain("NOT FILED: the time limit came first");

    // The limit fires as an add ends: the item is named, and no reply starts.
    let late = false;
    const added = facts({
      backlog: () => {
        late = true;
        return { stdout: "added RISA-901\n" };
      },
    });
    const open = await fileLate(failed([finding("P2", 1)], 3), {
      ...added,
      stopped: () => (late ? "the time limit" : null),
    });
    expect(open.findings[0].what).toContain(
      "filed as RISA-901, but its thread isn't resolved: the time limit",
    );
    expect(added.calls.review).toEqual([]);
  });
});
