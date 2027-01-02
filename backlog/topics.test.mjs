import { describe, expect, it } from "vitest";
import { BacklogError } from "./items.ts";
import * as reg from "./topics.ts";
import * as checks from "./topic-checks.ts";
import { hotPaths, unknownAreas } from "./topic-rows.ts";
import { checkpointWhy } from "./questions.ts";
import { dueCheckpoints } from "../loops/scheduling/checkpoint-due.ts";
import { hotCollision } from "../loops/scheduling/pick-holds.ts";
import { MAP_PATH as mapPath } from "../loops/context-map.ts";
import { MAP_PATH, NEVER_HOT } from "../loops/config/config.ts";
import { FORM } from "./test-form.mjs";
import { lineWith } from "../loops/test-support/line-with.ts";

// The table before the registry (fictional rows), which the tooling refuses.
const OLD = [
  "# Backlog tracker",
  "",
  "Intro.",
  "",
  "## PRDs",
  "",
  "Which PRDs exist, what each depends on.",
  "",
  "| PRD | Doc | Depends on | Hot files |",
  "| --- | --- | ---------- | --------- |",
  "| `alpha` | [PRD](alpha-prd.md), [plan](alpha-plan.md): **done** (`1234abcd`, PR #3) | — | none now |",
  "| `beta` | [PRD](beta-prd.md): **done** except going live: slice 7 is the user's | (none) | none now |",
  "| `gamma` | to write (B-9) | `alpha` in `dev` (last item B-2) | `loops/`, the a\\|b form |",
  "| `delta` | [plan](delta-plan.md): **done**; B-40 waits on the user | — | varies by slice; none now |",
  "",
  "After the table.",
].join("\n");

// The registry's shape, with one row to be replaced.
const NEW = [
  "# Backlog tracker",
  "",
  "## PRDs",
  "",
  "| PRD | Flags | After | Hot files | Doc and notes |",
  "| --- | ----- | ----- | --------- | ------------- |",
  "| `x` | — | — | — | — |",
  "",
  "After the table.",
].join("\n");

const row = (topic, o = {}) => ({ topic, flags: [], after: [], hot: [], notes: "", ...o });
const topics = (rows) => rows.map((r) => r.topic);

describe("parseRegistry", () => {
  it("reads the old prose table as old (and refuses its rows), and no table as none", () => {
    const r = reg.parseRegistry(FORM, OLD);
    expect(r.format).toBe("old");
    expect(r.format === "old" && r.rows.map((o) => o.topic)).toEqual(["alpha", "beta", "gamma", "delta"]);
    expect(r.format === "old" && r.rows[2].hot).toBe("`loops/`, the a|b form");
    expect(reg.parseRegistry(FORM, "# Backlog\n\nNo table.").format).toBe("none");
    expect(() => reg.rowsOf(FORM, OLD)).toThrow(
      lineWith(/\bold\b/, "PRD | Flags | After | Hot files | Doc and notes"),
    );
  });

  it("refuses a header it doesn't know", () => {
    expect(() => reg.parseRegistry(FORM, "## PRDs\n\n| Name | What |\n| - | - |\n| a | b |")).toThrow(
      BacklogError,
    );
  });
});

describe("the table round trip", () => {
  const rows = [
    row("one", { flags: ["standing", "hold"], hot: ["loops/", "a.ts"], notes: "fixes | pipes" }),
    row("two", { after: ["one"], notes: "[plan](two-plan.md)" }),
    row("three"),
  ];
  const preamble = reg.withRows(FORM, NEW, rows);

  it("writes and reads back the same rows in the same order", () => {
    expect(reg.rowsOf(FORM, preamble)).toEqual(rows);
    expect(reg.withRows(FORM, preamble, reg.rowsOf(FORM, preamble))).toBe(preamble);
  });

  it("writes — for empty cells and code spans for topics and paths", () => {
    expect(preamble).toContain("| `one` | standing, hold | — | `loops/`, `a.ts` | fixes \\| pipes |");
    expect(preamble).toContain("| `three` | — | — | — | — |");
  });
});

describe("edits", () => {
  const rows = [row("a"), row("b"), row("c")];

  it("adds at the end, or where it's told", () => {
    expect(topics(reg.addRow(FORM, rows, "d", []))).toEqual(["a", "b", "c", "d"]);
    expect(topics(reg.addRow(FORM, rows, "d", [], { first: true }))).toEqual(["d", "a", "b", "c"]);
    expect(topics(reg.addRow(FORM, rows, "d", [], { before: "b" }))).toEqual(["a", "d", "b", "c"]);
    expect(topics(reg.addRow(FORM, rows, "d", [], { after: "b" }))).toEqual(["a", "b", "d", "c"]);
    expect(reg.addRow(FORM, rows, "d", ["flags=standing,hold", "notes=waits"])[3]).toEqual(
      row("d", { flags: ["standing", "hold"], notes: "waits" }),
    );
    expect(() => reg.addRow(FORM, rows, "a", [])).toThrow(/\balready\b/);
    expect(() => reg.addRow(FORM, rows, "Bad topic", [])).toThrow(/isn't a topic/);
    expect(() => reg.addRow(FORM, rows, "d", [], { after: "zz" })).toThrow(/no PRD row "zz"/);
  });

  it("sets flags, after, hot and notes, and — clears", () => {
    const [, b] = reg.updateRow(FORM, rows, "b", [
      "flags=hold",
      "after=a, c",
      "hot=`x/`,y.ts",
      "notes=hi there",
    ]);
    expect(b).toEqual(
      row("b", { flags: ["hold"], after: ["a", "c"], hot: ["x/", "y.ts"], notes: "hi there" }),
    );
    const cleared = reg.setRow(FORM, b, ["flags=—", "after=", "hot=—", "notes=—"]);
    expect(cleared).toEqual(row("b"));
    expect(() => reg.updateRow(FORM, rows, "b", ["flags=paused"])).toThrow(/unknown flag paused/);
    expect(() => reg.updateRow(FORM, rows, "b", ["after=b"])).toThrow(/after itself/);
    expect(() => reg.updateRow(FORM, rows, "b", ["owner=me"])).toThrow(/can't set "owner"/);
    expect(() => reg.updateRow(FORM, rows, "b", ["oops"])).toThrow(/isn't key=value/);
    expect(() => reg.updateRow(FORM, rows, "zz", ["flags=hold"])).toThrow(/no PRD row/);
    expect(() => reg.updateRow(FORM, rows, "b", [])).toThrow(/usage/);
  });

  it("never holds docs/context-map.json: dropped on write, no overlap on an old row (RISA-2806)", () => {
    expect(mapPath).toBe(MAP_PATH); // one spelling (RISA-2827): context-map.ts re-exports config.ts's
    expect(NEVER_HOT).toContain(MAP_PATH);
    const set = reg.setRow(FORM, row("b"), ["hot=loops/,docs/context-map.json"]);
    expect(set.hot).toEqual(["loops/"]);
    const old = row("a", { hot: ["docs/context-map.json", "web/"] });
    expect(hotCollision(old.hot, ["docs/"])).toBeNull();
    expect(hotCollision(old.hot, ["docs/context-map.json"])).toBeNull();
    expect(hotCollision(old.hot, ["web/app.ts"])).toBe("web/app.ts");
  });

  it("flags+= and flags-= add and remove flags, keeping the others", () => {
    const standing = row("s", { flags: ["standing"], notes: "kept" });
    const held = reg.setRow(FORM, standing, ["flags+=hold"]);
    expect(held).toEqual(row("s", { flags: ["standing", "hold"], notes: "kept" }));
    expect(reg.setRow(FORM, held, ["flags-=hold"])).toEqual(standing);
    // A present flag added, or an absent one removed, changes nothing.
    expect(reg.setRow(FORM, held, ["flags+=hold"])).toEqual(held);
    expect(reg.setRow(FORM, standing, ["flags-=hold"])).toEqual(standing);
    expect(reg.setRow(FORM, row("s"), ["flags+=alone,skeptic-fable"]).flags).toEqual([
      "alone",
      "skeptic-fable",
    ]);
    // Plain flags= still replaces.
    expect(reg.setRow(FORM, held, ["flags=hold"]).flags).toEqual(["hold"]);
    expect(() => reg.setRow(FORM, standing, ["flags+=paused"])).toThrow(/unknown flag paused/);
    expect(() => reg.setRow(FORM, standing, ["hot+=x/"])).toThrow(lineWith("flags", "+=", "-="));
  });

  it("sets, adds and removes what a topic needs of a machine, and the one machine it is kept for (RISA-6299)", () => {
    const marked = reg.setRow(FORM, row("s"), [
      "flags=needs-ios-build",
      "flags+=needs-iphone,on-mac-a.local",
    ]);
    expect(marked.flags).toEqual(["needs-ios-build", "needs-iphone", "on-mac-a.local"]);
    expect(reg.rowsOf(FORM, reg.withRows(FORM, NEW, [marked]))).toEqual([marked]);
    expect(checks.findings(FORM, [marked], [])).toEqual([]);
    expect(reg.setRow(FORM, marked, ["flags-=needs-iphone,on-mac-a.local"]).flags).toEqual([
      "needs-ios-build",
    ]);
    expect(() => reg.setRow(FORM, marked, ["flags+=needs-gpu"])).toThrow(/unknown flag needs-gpu/);
    expect(() => reg.setRow(FORM, marked, ["flags+=on-mac-b"])).toThrow(/one machine only/);
    const moved = reg.setRow(FORM, marked, ["flags-=on-mac-a.local", "flags+=on-mac-b"]);
    expect(moved.flags).toContain("on-mac-b");
  });

  it("moves in all four forms", () => {
    expect(topics(reg.moveRow(FORM, rows, "c", { first: true }))).toEqual(["c", "a", "b"]);
    expect(topics(reg.moveRow(FORM, rows, "a", { last: true }))).toEqual(["b", "c", "a"]);
    expect(topics(reg.moveRow(FORM, rows, "c", { before: "b" }))).toEqual(["a", "c", "b"]);
    expect(topics(reg.moveRow(FORM, rows, "a", { after: "b" }))).toEqual(["b", "a", "c"]);
    expect(() => reg.moveRow(FORM, rows, "a", { after: "a" })).toThrow(/next to itself/);
    expect(() => reg.moveRow(FORM, rows, "a", { before: "zz" })).toThrow(/no PRD row "zz"/);
    expect(() => reg.moveRow(FORM, rows, "zz", { first: true })).toThrow(/no PRD row "zz"/);
  });
});

describe("a hold's reason", () => {
  const today = "2026-11-21";

  it("is set with the hold and the date, written in the Flags cell, and read back", () => {
    const held = reg.setRow(
      FORM,
      row("s", { flags: ["standing"] }),
      ["flags+=hold", "why=waits on (the user), for now"],
      {
        today,
      },
    );
    expect(held).toEqual(
      row("s", { flags: ["standing", "hold"], held: { date: today, why: "waits on (the user), for now" } }),
    );
    expect(reg.heldText(held)).toBe("2026-11-21: waits on (the user), for now");
    const preamble = reg.withRows(FORM, NEW, [
      held,
      row("t", { flags: ["hold", "design"], held: { date: today, why: "a|b" } }),
    ]);
    expect(preamble).toContain(
      "| `s` | standing, hold (2026-11-21: waits on (the user), for now) | — | — | — |",
    );
    expect(preamble).toContain("| `t` | hold (2026-11-21: a\\|b), design | — | — | — |");
    const back = reg.rowsOf(FORM, preamble);
    expect(back[0]).toEqual(held);
    expect(back[1].flags).toEqual(["hold", "design"]);
    expect(back[1].held).toEqual({ date: today, why: "a|b" });
    expect(reg.withRows(FORM, preamble, back)).toBe(preamble);
  });

  it("stays while the hold does, and goes when it's cleared", () => {
    const held = reg.setRow(FORM, row("s"), ["flags=hold", "why=later"], { today });
    expect(reg.setRow(FORM, held, ["flags+=standing", "notes=x"]).held).toEqual({
      date: today,
      why: "later",
    });
    expect(reg.setRow(FORM, held, ["flags-=hold"])).toEqual(row("s"));
    expect(reg.setRow(FORM, held, ["flags=—"])).toEqual(row("s"));
    expect(reg.setRow(FORM, held, ["why=—"])).toEqual(row("s", { flags: ["hold"] }));
    expect(reg.setRow(FORM, held, ["why=sooner"], { today: "2026-11-22" }).held).toEqual({
      date: "2026-11-22",
      why: "sooner",
    });
    expect(() => reg.setRow(FORM, row("s"), ["why=no hold"])).toThrow(/isn't held/);
  });

  it("takes why= on a lift as the lift's word, kept off the row (RISA-1876)", () => {
    const held = reg.setRow(FORM, row("s"), ["flags=hold", "why=later"], { today });
    expect(reg.setRow(FORM, held, ["flags-=hold", "why=user: go"])).toEqual(row("s"));
    expect(checks.liftWord(held, row("s"), ["flags-=hold", "why=user: go"])).toBe("user: go");
    expect(checks.liftWord(held, row("s"), ["flags-=hold"])).toBe("");
    expect(() => reg.setRow(FORM, row("s"), ["flags-=hold", "why=user: go"])).toThrow(/isn't held/);
  });

  it("is absent from an old row's bare hold, which still parses", () => {
    const [r] = reg.rowsOf(FORM, NEW.replace("| `x` | — |", "| `x` | standing, hold |"));
    expect(r).toEqual(row("x", { flags: ["standing", "hold"] }));
    expect("held" in r).toBe(false);
    expect(reg.heldText(r)).toBe("");
    expect(reg.parseFlags("hold (2026-01-02)")).toEqual({
      flags: ["hold"],
      held: { date: "2026-01-02", why: "" },
    });
  });
});

describe("a design review's go (RISA-1412)", () => {
  const PLAN = "# Plan\n\n## Slice 1\n";
  const go = { verdict: "go", id: "s12" };
  const today = "2026-12-01";
  const record = (r, rec, text = PLAN) =>
    reg.updateRow(FORM, [r], r.topic, [reg.reviewPair(rec, text, today)])[0];

  it("a go sets the review with the plan's hash, kept on the row's notes cell and read back", () => {
    const set = record(row("d", { flags: ["design"], notes: "the notes" }), go);
    expect(set.review).toEqual({ hash: reg.planHash(PLAN), id: "s12", date: today });
    expect(reg.planHash(PLAN)).toMatch(/^[0-9a-f]{12}$/);
    const preamble = reg.withRows(FORM, NEW, [set, record(row("e"), go)]);
    expect(preamble).toContain(
      `| \`d\` | design | — | — | the notes [review ${reg.planHash(PLAN)} s12 ${today}] |`,
    );
    expect(preamble).toContain(`| \`e\` | — | — | — | [review ${reg.planHash(PLAN)} s12 ${today}] |`);
    const back = reg.rowsOf(FORM, preamble);
    expect(back[0]).toEqual(set);
    expect(back[1]).toEqual(row("e", { review: set.review }));
    expect(reg.withRows(FORM, preamble, back)).toBe(preamble);
    // notes= leaves the review alone
    expect(reg.setRow(FORM, set, ["notes=other"]).review).toEqual(set.review);
  });

  it("findings or conflict clears it", () => {
    const set = record(row("d", { flags: ["design"] }), go);
    for (const verdict of ["findings", "conflict"]) {
      const cleared = record(set, { verdict, id: "s13" }, null);
      expect("review" in cleared).toBe(false);
      expect(cleared).toEqual(row("d", { flags: ["design"] }));
    }
    expect(() => reg.reviewPair(go, null, today)).toThrow(/plan text/);
    expect(() => reg.setRow(FORM, row("d"), ["review=abc s1 2026-12-01"])).toThrow(/a review is/);
  });

  it("designReview is ok only for a go whose hash matches the current plan", () => {
    const set = record(row("d", { flags: ["design"] }), go);
    expect(reg.designReview(set, PLAN)).toEqual({ ok: true, why: lineWith("s12", today) });
    expect(reg.designReview(set, PLAN + "\nA change.\n")).toMatchObject({
      ok: false,
      why: expect.stringMatching(/plan changed/),
    });
    expect(reg.designReview(row("d", { flags: ["design"] }), PLAN)).toEqual({
      ok: false,
      why: expect.not.stringContaining("changed"),
    });
    expect(reg.designReview(undefined, PLAN).ok).toBe(false);
    expect(reg.designReview(set, null).ok).toBe(false);
  });
});

describe("stateOf", () => {
  const facts = {
    plans: new Set(["planned", "held", "running", "replan-planned", "draft", "draft-held", "draft-running"]),
    worktrees: new Set(["running", "held-running", "replan-running", "draft-running"]),
    waiting: new Map([["fixes-a", 2]]),
  };
  const cases = [
    [row("finished", { flags: ["done"] }), "done"],
    [row("running"), "running"],
    [row("held-running", { flags: ["hold"] }), "running"],
    [row("held", { flags: ["hold"] }), "hold"],
    [row("planned"), "planned"],
    [row("unwritten"), "to-write"],
    [row("fixes-a", { flags: ["standing"] }), "planned"],
    [row("fixes-b", { flags: ["standing"] }), "idle"],
    [row("fixes-c", { flags: ["standing", "hold"] }), "hold"],
    [row("replan-unwritten", { flags: ["replan"] }), "replan"],
    [row("replan-planned", { flags: ["replan"] }), "replan"],
    [row("replan-running", { flags: ["replan"] }), "running"],
    [row("replan-done", { flags: ["replan", "done"] }), "done"],
    [row("replan-held", { flags: ["replan", "hold"] }), "hold"],
    [row("fixes-a", { flags: ["standing", "replan"] }), "replan"],
    [row("fixes-d", { flags: ["standing", "replan"] }), "replan"],
    [row("draft", { flags: ["draft"] }), "draft"],
    [row("draft-held", { flags: ["draft", "hold"] }), "hold"],
    [row("draft-replan", { flags: ["draft", "replan"] }), "draft"],
    [row("draft-running", { flags: ["draft"] }), "running"],
  ];
  it.each(cases)("%o is %s", (r, state) => expect(reg.stateOf(r, facts)).toBe(state));
});

describe("findings", () => {
  const problems = (rows, items = []) =>
    checks.findings(FORM, rows, items).map((f) => `${f.id}: ${f.problem}`);

  it("finds nothing in a sound table", () => {
    expect(
      problems([row("a"), row("b", { after: ["a"] })], [{ id: "B-1", status: "triaged", prd: "a" }]),
    ).toEqual([]);
  });

  it("finds a leftover design flag, which flags-= still clears (RISA-2677)", () => {
    const set = row("a", { flags: ["design", "hold"] });
    expect(problems([set])).toEqual([lineWith(/^a: /, '"design"')]);
    expect(reg.setRow(FORM, set, ["flags-=design"]).flags).toEqual(["hold"]);
    expect(() => reg.setRow(FORM, set, ["flags-=desing"])).toThrow(/unknown flag desing/);
  });

  it("takes the flags that change a model; design is retired (RISA-2677)", () => {
    for (const f of [
      "design-fable",
      "plan-skeptic-fable",
      "code-skeptic-fable",
      "skeptic-fable",
      "builder-fable",
      "builder-codex",
      "planner-codex",
    ]) {
      const s = reg.setRow(FORM, row("a"), [`flags+=${f}`]);
      expect(s.flags).toEqual([f]);
      expect(problems([s])).toEqual([]);
    }
    expect(() => reg.setRow(FORM, row("a"), ["flags+=design"])).toThrow(/unknown flag design/);
  });

  it("refuses two models for one builder, and takes a Codex planner beside Fable's reviews (RISA-6374)", () => {
    const fable = row("a", { flags: ["builder", "builder-fable"] });
    expect(() => reg.setRow(FORM, fable, ["flags+=builder-codex"])).toThrow(reg.BUILDER_MODELS);
    expect(reg.setRow(FORM, fable, ["flags=builder,builder-codex"]).flags).toEqual([
      "builder",
      "builder-codex",
    ]);
    expect(reg.setRow(FORM, row("a"), ["flags=design-fable,planner-codex"]).flags).toHaveLength(2);
  });

  it("builder-fable on a running topic's row changes its flags and nothing else (RISA-5141)", () => {
    const running = row("a", { state: "running", flags: ["builder"] });
    expect(reg.setRow(FORM, running, ["flags+=builder-fable"])).toEqual({
      ...running,
      flags: ["builder", "builder-fable"],
    });
    expect(
      reg.setRow(FORM, { ...running, flags: ["builder", "builder-fable"] }, ["flags-=builder-fable"]),
    ).toEqual(running);
  });

  it("accepts the replan flag: added and removed alone, round-tripped, and no finding", () => {
    const base = row("a", { flags: ["standing", "alone"], notes: "kept" });
    const set = reg.setRow(FORM, base, ["flags+=replan"]);
    expect(set).toEqual(row("a", { flags: ["standing", "alone", "replan"], notes: "kept" }));
    expect(reg.setRow(FORM, set, ["flags-=replan"])).toEqual(base);
    const preamble = reg.withRows(FORM, NEW, [set]);
    expect(preamble).toContain("| `a` | standing, alone, replan | — | — | kept |");
    expect(reg.rowsOf(FORM, preamble)).toEqual([set]);
    expect(reg.withRows(FORM, preamble, reg.rowsOf(FORM, preamble))).toBe(preamble);
    expect(problems([set, reg.setRow(FORM, row("b"), ["flags=replan"])])).toEqual([]);
    expect(reg.STATES).toContain("replan");
  });

  it("accepts the draft flag: added and removed alone, round-tripped, and no finding", () => {
    const base = row("a", { notes: "kept" });
    const set = reg.setRow(FORM, base, ["flags+=draft"]);
    expect(set).toEqual(row("a", { flags: ["draft"], notes: "kept" }));
    expect(reg.setRow(FORM, set, ["flags-=draft"])).toEqual(base);
    expect(reg.rowsOf(FORM, reg.withRows(FORM, NEW, [set]))).toEqual([set]);
    expect(problems([set])).toEqual([]);
    expect(reg.STATES).toContain("draft");
  });

  it("finds an After topic with no row, and an unknown flag", () => {
    expect(problems([row("a", { after: ["ghost"], flags: ["paused"] })])).toEqual([
      lineWith(/^a: /, '"paused"', "hold", "done"),
      lineWith(/^a: /, '"ghost"'),
    ]);
  });

  it("finds each cycle once, from the topic first in the table", () => {
    const rows = [
      row("a", { after: ["c"] }),
      row("b", { after: ["a"] }),
      row("c", { after: ["b"] }),
      row("d", { after: ["d"] }),
    ];
    expect(problems(rows)).toEqual([lineWith(/^a: /, "a → c → b → a"), lineWith(/^d: /, "d → d")]);
  });

  it("finds waiting items with no row, and waiting items on a done topic", () => {
    const items = [
      { id: "B-1", status: "triaged", prd: "ghost" },
      { id: "B-2", status: "in-progress", prd: "ghost" },
      { id: "B-3", status: "triaged", prd: "old" },
      { id: "B-4", status: "landed", prd: "old" },
      { id: "B-5", status: "dropped", prd: "nowhere" },
      { id: "B-6", status: "inbox", prd: "" },
    ];
    expect(problems([row("old", { flags: ["done"] })], items)).toEqual([
      lineWith(/^ghost: /, "B-1", "B-2"),
      lineWith(/^B-3: /, /\bold\b/),
    ]);
  });

  it("finds a topic with two rows", () => {
    expect(problems([row("a"), row("a")])).toEqual([lineWith(/^a: .*\brow\b/)]);
  });

  it("is never fixable", () => {
    expect(checks.findings(FORM, [row("a", { after: ["x"] })], []).every((f) => f.fixable === false)).toBe(
      true,
    );
  });
});

describe("the archive's rows", () => {
  const ARCHIVE = "# Backlog archive\n\nFinished items.";
  const rows = [
    row("a", { flags: ["done"] }),
    row("b", { after: ["a", "c"] }),
    row("c", { flags: ["done"], notes: "landed" }),
    row("d", { flags: ["standing"] }),
    row("e", { flags: ["done"] }),
  ];

  it("moves only done rows, keeps one with a worktree, and keeps the moved ones in the stored After", () => {
    const x = checks.archiveDone(rows, new Set(["e"]));
    expect(topics(x.moved)).toEqual(["a", "c"]);
    expect(x.kept).toEqual(["e"]);
    expect(topics(x.rows)).toEqual(["b", "d", "e"]);
    expect(x.rows[0].after).toEqual(["a", "c"]);
    expect(x.rows[1]).toBe(rows[3]);
    const again = checks.archiveDone(x.rows, new Set(["e"]));
    expect(again.moved).toEqual([]);
    expect(again.rows).toEqual(x.rows);
    // prd list reads the archived topics out of After, as before the stored After kept them.
    const archived = new Set(topics(x.moved));
    expect(checks.withoutAfter(x.rows, archived).map((r) => r.after)).toEqual([[], [], []]);
  });

  it("still finds a held follow-on of an archived topic due its checkpoint (RISA-2112)", () => {
    const followOn = row("f", { flags: ["hold"], after: ["a"] });
    followOn.held = { date: "2026-01-02", why: checkpointWhy("follows a") };
    const x = checks.archiveDone([rows[0], followOn, row("g", { after: ["f"] })]);
    expect(topics(x.moved)).toEqual(["a"]);
    expect(dueCheckpoints(x.rows, topics(x.moved)).map((r) => r.topic)).toEqual(["f"]);
  });

  it("drops archived topics from the open rows' After that ask ranks, and leaves done rows out", () => {
    const live = [row("b", { after: ["a", "d"] }), row("d"), row("e", { flags: ["done"] })];
    expect(checks.openRowsOf(live, ["a"])).toEqual([
      { topic: "b", after: ["d"] },
      { topic: "d", after: [] },
    ]);
  });

  it("adds the table to an archive without one, then appends to it, and reads it back", () => {
    expect(checks.archivedRowsOf(FORM, ARCHIVE)).toEqual([]);
    const once = checks.withArchivedRows(FORM, ARCHIVE, [rows[0]]);
    expect(once).toContain(`## PRDs\n\n${checks.archiveIntro(FORM)}\n\n| PRD | Flags |`);
    expect(checks.archivedRowsOf(FORM, once)).toEqual([rows[0]]);
    const twice = checks.withArchivedRows(FORM, once, [rows[0], rows[2]]);
    expect(checks.archivedRowsOf(FORM, twice)).toEqual([rows[0], rows[2]]);
    expect(twice.match(/## PRDs/g)).toHaveLength(1);
    expect(() => checks.withArchivedRows(FORM, `${ARCHIVE}\n\n## PRDs\n\nNo table.`, [])).toThrow(
      /\bno table\b/,
    );
  });

  it("takes an archived topic's name", () => {
    expect(() => reg.addRow(FORM, [row("b")], "a", [], { last: true }, { archived: ["a"] })).toThrow(
      lineWith('"a"', "plans/backlog-archive.md"),
    );
  });

  it("counts an archived topic as known and done in the findings", () => {
    const found = (live, items, archived) =>
      checks.findings(FORM, live, items, archived).map((f) => `${f.id}: ${f.problem}`);
    expect(found([row("b", { after: ["a"] })], [], [rows[0]])).toEqual([]);
    expect(found([row("b")], [{ id: "B-1", status: "triaged", prd: "a" }], [rows[0]])).toEqual([
      lineWith(/^B-1: .*\ba\b/),
    ]);
    expect(found([row("a")], [], [rows[0]])).toEqual([lineWith(/^a: /, "plans/backlog-archive.md")]);
  });

  it("reads an After on an archived topic as met, as doctor does (RISA-999)", () => {
    const live = [row("b", { after: ["a", "d"] }), row("d"), row("f", { after: ["d"] })];
    const read = checks.withoutAfter(live, new Set(["a"]));
    expect(read.map((r) => r.after)).toEqual([["d"], [], ["d"]]);
    expect(read[1]).toBe(live[1]);
    expect(live[0].after).toEqual(["a", "d"]);
    expect(checks.findings(FORM, live, [], [rows[0]])).toEqual([]);
  });
});

describe("the builder flag (RISA-4686)", () => {
  it("sets and clears, on a standing row too (RISA-4689)", () => {
    const plain = row("lamp", { flags: ["alone"] });
    const marked = reg.setRow(FORM, plain, ["flags+=builder"]);
    expect(marked.flags).toEqual(["alone", "builder"]);
    expect(reg.setRow(FORM, marked, ["flags-=builder"])).toEqual(plain);
    const standing = row("fixes-lamp", { flags: ["standing"] });
    const fixes = reg.setRow(FORM, standing, ["flags+=builder"]);
    expect(fixes.flags).toEqual(["standing", "builder"]);
    expect(reg.setRow(FORM, fixes, ["flags-=builder"])).toEqual(standing);
  });

  it("is refused beside lander, whichever comes second, and takes its place in one call", () => {
    const lander = row("fixes-lamp", { flags: ["standing", "lander"] });
    expect(() => reg.setRow(FORM, lander, ["flags+=builder"])).toThrow(reg.BUILDER_LANDER);
    const fixes = row("fixes-lamp", { flags: ["standing", "builder"] });
    expect(() => reg.setRow(FORM, fixes, ["flags+=lander"])).toThrow(reg.BUILDER_LANDER);
    expect(reg.setRow(FORM, lander, ["flags-=lander", "flags+=builder"]).flags).toEqual([
      "standing",
      "builder",
    ]);
  });
});

describe("the slices flag (RISA-4691)", () => {
  it("is refused beside builder, whichever comes second, and swaps with it in one call", () => {
    const sliced = reg.setRow(FORM, row("lamp", { flags: [] }), ["flags+=slices"]);
    expect(sliced.flags).toEqual(["slices"]);
    expect(() => reg.setRow(FORM, sliced, ["flags+=builder"])).toThrow(reg.BUILDER_SLICES);
    const built = row("lamp", { flags: ["builder"] });
    expect(() => reg.setRow(FORM, built, ["flags+=slices"])).toThrow(reg.BUILDER_SLICES);
    expect(reg.setRow(FORM, built, ["flags-=builder", "flags+=slices"]).flags).toEqual(["slices"]);
    expect(reg.setRow(FORM, sliced, ["flags+=builder", "flags-=slices"]).flags).toEqual(["builder"]);
  });
});

describe("the areas a hot file claims", () => {
  /** @type {import("./topic-rows.ts").Areas} */
  const areas = {
    names: ["store"],
    paths: (name) => (name === "store" ? ["loops/store/", "loops/s.ts"] : undefined),
  };

  it("names a claim the repo's areas don't have, and every claim with no map", () => {
    const hot = ["context:gone", "context:store", "loops/a.mjs"];
    expect(unknownAreas(hot, areas)).toEqual(["context:gone"]);
    expect(unknownAreas(hot, null)).toEqual(["context:gone", "context:store"]);
    expect(unknownAreas(["loops/a.mjs"], null)).toEqual([]);
  });

  it("gives a claimed area as its paths, and nothing for a claim with no map", () => {
    expect(hotPaths(["context:store", "web/"], areas)).toEqual(["loops/store/", "loops/s.ts", "web/"]);
    expect(hotPaths(["context:store", "web/", "web/"], null)).toEqual(["web/"]);
  });
});
