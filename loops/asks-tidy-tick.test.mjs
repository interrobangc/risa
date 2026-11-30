// The dispatcher's tidy (asks-relay-2): each tick, after the due defaults, a report filed
// RISA_ASK_REPORT_DAYS (3) ago expires and an ask answered or dismissed
// RISA_ASK_ARCHIVE_DAYS (1) ago moves to the archive (asks.mjs tidyAsks); a dry run writes
// nothing, and an archived answer to the dispatcher's own ask is still acted on. The
// throwaway repo is dispatch-fixture.mjs's; nothing real is started. All of it is fictional.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, dismissAsk } from "./asks.mjs";
import {
  T0,
  answer,
  askFile,
  asks,
  deadRecord,
  dstate,
  ok,
  setClock,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

const DAY_S = 86_400;
/** The knobs unset, whatever the machine's environment says. */
const KNOBS = { RISA_ASK_REPORT_DAYS: "", RISA_ASK_ARCHIVE_DAYS: "" };
const tick = (args = ["--once"]) => ok(args, KNOBS);
const archived = (/** @type {string} */ id) =>
  JSON.parse(readFileSync(join(asks, "archive", `${id}.json`), "utf8"));
const files = (/** @type {string} */ dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
const report = (/** @type {number} */ daysAgo) =>
  createAsk(asks, {
    kind: "report",
    topic: "x",
    text: "Slice 2 landed on prd/x.",
    session: "prd-x",
    now: (T0 - daysAgo * DAY_S) * 1000,
  });

describe("the tick tidies the asks", () => {
  it("a report filed 4 days ago expires, with the line", () => {
    report(4);
    const out = tick();
    expect(out).toContain("asks: 1 reports expired, 0 archived");
    expect(askFile("a1")).toMatchObject({ expired: true, doneAt: new Date(T0 * 1000).toISOString() });
  });

  it("an answered ask 2 days old moves to the archive", () => {
    const q = createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Split slice 2 in two?",
      options: ["split", "keep"],
      session: "prd-x",
      now: (T0 - 3 * DAY_S) * 1000,
    });
    setClock(T0 - 2 * DAY_S);
    answer(q.id, "keep");
    setClock(T0);
    expect(tick()).toContain("asks: 0 reports expired, 1 archived");
    expect(files(asks)).toEqual([]);
    expect(archived("a1")).toMatchObject({ answer: "keep" });
  });

  it("a dry run changes no file", () => {
    report(4);
    const q = createAsk(asks, { kind: "question", topic: "x", text: "Keep?", options: ["yes", "no"] });
    dismissAsk(asks, q.id, { now: (T0 - 2 * DAY_S) * 1000 });
    const before = files(asks).map((f) => readFileSync(join(asks, f), "utf8"));
    const out = tick(["--dry-run"]);
    expect(out).not.toContain("asks:");
    expect(files(asks).map((f) => readFileSync(join(asks, f), "utf8"))).toEqual(before);
    expect(existsSync(join(asks, "archive"))).toBe(false);
  });

  it("nothing to tidy prints no asks line", () => {
    report(1);
    expect(tick()).not.toContain("asks:");
    expect(askFile("a1").doneAt).toBeNull();
  });

  it("the dispatcher's own ask, archived, is still read by id: acted on, not asked again", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    tick();
    tick();
    expect(tick()).toContain("filed ask a1");
    expect(dstate().asked).toEqual({ "prd-a": { id: "a1", topic: "a" } });
    answer("a1", "hold the topic");
    setClock(T0 + 2 * DAY_S);
    const out = tick();
    expect(out).toContain("asks: 0 reports expired, 1 archived");
    expect(out).toContain('ask a1 answered "hold the topic": a flagged hold');
    expect(out).not.toContain("asking again");
    expect(out).not.toContain("filed ask");
    expect(archived("a1")).toMatchObject({ answer: "hold the topic" });
    expect(dstate().asked).toEqual({});
  });
});
