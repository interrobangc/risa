// What a waiter waits behind and for how long, over plain records: who is ahead of it, what each
// holder has left, and which slot frees first.
import { describe, expect, it } from "vitest";
import { estimate, slowedBy } from "./estimate.ts";
import { loadRunsFull } from "./lease-queue.ts";

const NOW = 1_800_000_000; // epoch seconds
let pids = 100;
/** @returns {import("./leases.ts").Lease} */
const lease = (over = {}) => ({
  ...{ role: "holder", kind: "oven", slot: null, path: "", old: false, recorded: true, label: "bake" },
  ...{ pid: pids++, started: NOW, expect: null, group: null, from: null, order: null },
  ...{ priority: false, taking: false, loadRun: false, alive: true, worktree: "bakery", project: null },
  .../** @type {any} */ (over),
});
/** A holder of slot N that began RAN seconds ago. */
const holder = (n, expect, ran = 0, over = {}) =>
  lease({ slot: n, expect, started: NOW - ran, worktree: `h${n}`, ...over });
/** A waiter that queued AGO seconds ago. */
const waiter = (worktree, expect, ago, over = {}) =>
  lease({ role: "waiter", worktree, expect, order: [NOW - ago, 0], ...over });

/** The estimate for ME among OTHERS, with two shared slots. */
const told = (others, me, { standing = {}, slots = {}, usual = () => [] } = {}) => {
  const all = [...others, me];
  const counts = { shared: 2, extra: 0, short: 0, ...slots };
  const rule = {
    passSecs: 600,
    expectSecs: 600,
    now: NOW * 1000,
    loadFull: loadRunsFull(all, counts.shared),
  };
  return estimate(all, me, { slots: counts, standing, rule, usual });
};

describe("what each holder has left", () => {
  const alone = (expected, ran, standing = {}) =>
    told([holder(1, expected, ran)], waiter("me", 60, 1), { slots: { shared: 1 }, standing });

  it("is its usual time less what it has run, never none once past it (RISA-1824)", () => {
    expect(alone(600, 100).secs).toBe(500);
    expect(alone(100, 105).secs).toBe(60);
    const long = alone(100, 700);
    expect(long.secs).toBe(350);
    expect(long.line).toContain("lease 1, h1 (over its usual 1m40s, 5m50s left at this load)");
  });

  it("is slowed by what the load really costs, not by the load over the cores (RISA-3877)", () => {
    const at = (x100, cores) => alone(900, 0, { load: { x100, cores } });
    expect(at(15800, 16).secs).toBe(1692); // 1.88 times, where 9.87 times the cores would be 2h28m
    expect(at(15800, 16).line).toContain(
      "about 28m12s (usual times at 1.88x for the 1-minute load 158.00 on 16 cores).",
    );
    expect(at(1200, 16).secs).toBe(900);
    expect(at(1200, 16).line).not.toContain("usual times at");
    expect(slowedBy({ x100: 1_000_000, cores: 4 })).toBe(200);
  });
});

describe("the expected wait", () => {
  it("gives each waiter ahead the slot that frees first, and this one the next (RISA-1516)", () => {
    const ahead = [waiter("a", 50, 20), waiter("b", 60, 10)];
    const { secs, line } = told([holder(1, 100), holder(2, 300), ...ahead], waiter("me", 70, 30));
    // a takes lease 1 at 100, b takes it again at 150, so it frees at 210.
    expect(secs).toBe(210);
    expect(line).toBe(
      "Waiting behind lease 1, h1 (1m40s left of its usual 1m40s); lease 2, h2 (5m00s left of its usual 5m00s); then 2 waiter(s) ahead: a (usual 0m50s), b (usual 1m00s); place 3 of 3 in the queue. Expected wait: about 3m30s.",
    );
  });

  it("asks once for the usual times nobody recorded, and is unknown while one stays so (RISA-4218)", () => {
    const [h, w] = [holder(1, null), waiter("a", null, 700)];
    const asked = [];
    const usual = (answers) => (/** @type {any[]} */ leases) => (asked.push(leases), answers);
    const slots = { shared: 1 };
    const known = told([h, w], waiter("me", 60, 1), { slots, usual: usual([300, 40]) });
    expect(asked).toEqual([[h, w]]);
    expect(known.secs).toBe(340);
    expect(known.line).toContain("5m00s left of its usual 5m00s by recent ovens); then 1 waiter(s) ahead: a (usual 0m40s by recent ovens)"); // prettier-ignore
    const unknown = told([h, w], waiter("me", 60, 1), { slots, usual: usual([300, null]) });
    expect(unknown.secs).toBeNull();
    expect(unknown.line).toContain(
      "then 1 waiter(s) ahead: a; place 2 of 2 in the queue. Expected wait: unknown",
    );
  });

  it("counts a short taker's own slot, a stand-in's, and no other load-free one", () => {
    const held = [holder(1, 600), holder(2, 600)];
    const slots = { extra: 1, short: 1 };
    const me = waiter("me", 60, 1);
    expect(told(held, me, { slots }).secs).toBe(600);
    expect(told(held, me, { slots, standing: { short: true } }).secs).toBe(0);
    expect(told(held, me, { slots, standing: { open: 1 } }).secs).toBe(0);
  });

  it("waits for a load run's slot alone when load runs hold all they may (RISA-2611)", () => {
    const held = [holder(1, 100), holder(2, 600, 0, { loadRun: true })];
    const over = told(held, waiter("me", 900, 1, { loadRun: true }), { standing: { over: true } });
    expect(over.secs).toBe(600);
    expect(over.line).not.toContain("lease 1,");
  });
});

describe("who is ahead", () => {
  const ahead = (others, me, standing = {}) =>
    /ahead: (.*?); /.exec(told(others, me, { standing }).line)?.[1].replace(/ \([^)]*\)/g, "") ?? "";

  it("is a landing, then one past the age bound, then the shorter, then the earlier (RISA-4040)", () => {
    const [land, aged] = [waiter("land", 900, 1, { priority: true }), waiter("aged", 900, 601)];
    const [short, tied] = [waiter("short", 10, 1), waiter("tied", 60, 50)];
    const later = waiter("later", 60, 5);
    const me = waiter("me", 60, 20);
    expect(ahead([later, tied, short, aged, land], me)).toBe("land, aged, short, tied");
    // A landing yields to no ordinary waiter, nor does a quiet run; neither passes a landing queued first.
    const landing = waiter("me", 900, 0, { priority: true });
    expect(ahead([short, aged, land], landing)).toBe("land");
    expect(ahead([short, aged, land], waiter("me", 900, 0), { quiet: true })).toBe("land");
  });

  it("is never a dead waiter, one in its first try, nor a load run its limit holds back", () => {
    const others = [
      waiter("dead", 10, 5, { alive: false }),
      waiter("trying", 10, 5, { taking: true }),
      waiter("run", 10, 5, { loadRun: true }),
      holder(1, 100, 0, { loadRun: true }),
    ];
    expect(ahead(others, waiter("me", 60, 1))).toBe("");
    expect(ahead(others, waiter("me", 60, 1, { loadRun: true }))).toBe("run");
  });

  it("counts the older, longer waiters it passed, and its place among all", () => {
    const { line } = told([waiter("long", 600, 60), waiter("late", 600, 1)], waiter("me", 60, 30));
    expect(line).toContain("; ahead of 1 longer waiter(s) queued before it (shortest expected first); place 1 of 3 in the queue"); // prettier-ignore
  });
});
