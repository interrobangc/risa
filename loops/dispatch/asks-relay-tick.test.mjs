// The go-between's fallback (asks-relay): a `push: "go-between"` question the backlog
// session didn't relay in time, or whose backlog session has gone, from an asker that
// can't push it (headless, ended, the dispatcher), is handed back to the dispatcher
// (attention's fallbackPushes, handToDispatcher) and its tick pushes it through the helper,
// as self-recovery-4's push step does (headless-push.test.mjs). The dispatcher's own asks
// start no helper when `risa ask` printed the relay line. The throwaway repo and stub
// claude are dispatch/dispatch-fixture.mjs's; nothing real is started. All of it is fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk } from "../attention/door.ts";
import {
  T0,
  askFile,
  asks,
  deadRecord,
  ok,
  helperStarts,
  openCalls,
  sessions,
  setClock,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";

const HELPER_SESSION = "dispatch-push";

useDispatchRepo();

describe("the tick hands an unrelayed question to the dispatcher", () => {
  const record = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ fields) => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(fields));
  };
  /** A record live by isLive: this test's own pid, started when it did. */
  const live = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ fields) =>
    record(name, {
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      ...fields,
    });
  const goBetween = () => live("backlog", { kind: "backlog", topic: "backlog" });
  /** A question from SESSION filed MIN minutes before T0, as `ask` files it with a go-between live. */
  const file = (/** @type {string} */ session, /** @type {number} */ min) =>
    createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Split slice 2 in two?",
      options: ["split", "keep"],
      session,
      push: "go-between",
      now: (T0 - min * 60) * 1000,
    });

  it("a dead plan-x's question with no backlog session: handed over, one helper with its text, then pushed", () => {
    record("plan-x", { kind: "plan", topic: "x", pid: 999_999, ended: "2026-01-01T01:00:00Z" });
    file("plan-x", 1);
    expect(ok(["--once"])).toContain("push: a1 (x) handed to the dispatcher");
    // Unjudged, it is pushed once it is two minutes old, as it blocks now (RISA-6249).
    expect(helperStarts()).toEqual([]);
    setClock(T0 + 60);
    const out = ok(["--once"]);
    expect(out).toContain("push: pushed a1 (x) for plan-x");
    expect(askFile("a1").push).toBe("dispatcher");
    expect(askFile("a1").pushedAt).toBe(new Date((T0 + 60) * 1000).toISOString());
    const opened = helperStarts();
    expect(opened).toHaveLength(1);
    // Its prompt, the start's last argument, carries the question's line.
    expect(opened[0].at(-1)).toContain("x: Split slice 2 in two?");
    ok(["--once"]);
    expect(helperStarts()).toHaveLength(1);
  });

  it("with a live backlog session: nothing at 5 minutes, the hand-over at 11", () => {
    goBetween();
    record("plan-x", { kind: "plan", topic: "x", pid: 999_999, ended: "2026-01-01T01:00:00Z" });
    file("plan-x", 5);
    expect(ok(["--once"])).not.toContain("push:");
    expect(askFile("a1").push).toBe("go-between");
    expect(helperStarts()).toEqual([]);
    setClock(T0 + 6 * 60);
    expect(ok(["--once"])).toContain("push: a1 (x) handed to the dispatcher");
    expect(askFile("a1")).toMatchObject({ push: "dispatcher" });
    expect(askFile("a1").pushedAt).toBeTruthy();
    expect(helperStarts()).toHaveLength(1);
  });

  it("a live tab asker's overdue question is never handed over", () => {
    goBetween();
    live("prd-x", { kind: "prd", topic: "x" });
    file("prd-x", 11);
    expect(ok(["--once"])).not.toContain("push:");
    expect(askFile("a1").push).toBe("go-between");
    expect(askFile("a1")).not.toHaveProperty("pushedAt");
    expect(helperStarts()).toEqual([]);
  });

  it("the dispatcher's own reopen ask, filed while the backlog session is live, starts no helper", () => {
    goBetween();
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    ok();
    ok();
    const out = ok();
    expect(out).toContain("filed ask a1");
    expect(out).toContain(`${HELPER_SESSION}: none started: the backlog session relays it`);
    expect(askFile("a1")).toMatchObject({ session: "dispatch", push: "go-between" });
    expect(helperStarts()).toEqual([]);
    expect(openCalls()).toHaveLength(2);
  });
});
