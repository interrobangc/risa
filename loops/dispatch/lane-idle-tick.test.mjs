// The idle lane through real ticks (RISA-5240): dispatch.mjs on dispatch-fixture.mjs's throwaway repo, the
// session a real process, its heartbeat, record and question real files. What the decision makes of the facts is
// lane-idle.test.mjs's; each dispatcher run is seconds of node children, so one story is all there is here.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LANE_IDLE_SESSION } from "./lane-idle.ts";
import { createMessage, sessionMailbox } from "../messaging/messages.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";
import {
  T0,
  answer,
  askFile,
  asks,
  calls,
  dispatch,
  dstate,
  gone,
  loops,
  ok,
  openCalls,
  sessions,
  setClock,
  setRows,
  until,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

/** @type {any} */ let child;
afterEach(() => {
  if (child && !gone(child)) process.kill(-child.pid, "SIGKILL");
});

const MIN = 60;
const iso = (/** @type {number} */ secs) => new Date(secs * 1000).toISOString();
const recordFile = () => join(sessions, "prd-x.json");
const record = () => JSON.parse(readFileSync(recordFile(), "utf8"));
/** The session's last event at SECS. */
const beat = (/** @type {number} */ secs) => {
  const dir = join(loops, ".heartbeat", "prd-x");
  mkdirSync(dir, { recursive: true });
  const at = iso(secs);
  const fields = {
    session: "prd-x",
    pid: child.pid,
    agent: null,
    lastStart: at,
    lastEnd: at,
    stoppedAt: at,
    running: {},
  };
  writeFileSync(join(dir, "session.json"), JSON.stringify(fields));
};
const reports = () =>
  readdirSync(asks)
    .map((f) => askFile(f.replace(/\.json$/, "")))
    .filter((a) => a.session === LANE_IDLE_SESSION);

describe("a lane idle on a question", () => {
  it(
    "is told, ended with its worktree kept, its lane given to the next topic, and back once it is answered",
    async () => {
      worktree("x", "prd/x");
      writeFileSync(join(loops, "x", "half-done.txt"), "not committed\n");
      child = spawnGroup("bash", ["-c", "while :; do sleep 1; done"], { stdio: "ignore" });
      mkdirSync(sessions, { recursive: true });
      const fields = { pid: child.pid, kind: "prd", topic: "x", managed: true, auto: true };
      writeFileSync(recordFile(), JSON.stringify({ ...fields, started: new Date().toISOString() }));
      // The project's mailbox has a reader here, so a message to the session is taken.
      const reader = {
        pid: process.pid,
        kind: "backlog",
        started: new Date(Date.now() - 1000).toISOString(),
      };
      writeFileSync(join(sessions, "backlog.json"), JSON.stringify(reader));
      mkdirSync(asks, { recursive: true });
      const ask = {
        id: "a9",
        kind: "question",
        topic: "x",
        session: "prd-x",
        text: "Which?",
        options: ["a", "b"],
      };
      writeFileSync(
        join(asks, "a9.json"),
        JSON.stringify({ ...ask, defaults: false, askedAt: iso(T0 - 20 * MIN) }),
      );
      setRows([
        { topic: "x", state: "running" },
        { topic: "y", state: "planned", waiting: 1, waitingIds: ["B-2"] },
      ]);
      writeFileSync(join(loops, ".prd-cap"), "1\n");

      beat(T0 - 16 * MIN);
      // No hub here: the message waits in the outbox, said on stderr.
      expect(dispatch().stdout).toContain("lane-idle: told prd-x");
      // The tell was read and nothing more: idle again for the grace.
      beat(T0 + 1);
      setClock(T0 + 6 * MIN);
      const end = ok();
      expect(end).toContain("lane-idle: ended prd-x");
      await until(() => gone(child));
      expect(record().idleEnd).toMatchObject({ question: "a9" });
      expect(readFileSync(join(loops, "x", "half-done.txt"), "utf8")).toBe("not committed\n");
      expect(reports()).toHaveLength(1);
      expect(dstate().laneIdle ?? {}).toEqual({});

      // Its place is free: the next topic starts at a cap of 1, and x is not opened.
      setClock(T0 + 7 * MIN);
      ok();
      expect(calls("new").join("\n")).toContain("y");
      expect(openCalls()).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "comes back in its own worktree when the question is answered",
    () => {
      worktree("x", "prd/x");
      child = null;
      mkdirSync(sessions, { recursive: true });
      const idleEnd = { at: iso(T0 - 5 * MIN), items: [], question: "a9" };
      const fields = { pid: 999_999, kind: "prd", topic: "x", managed: true, auto: true, idleEnd };
      writeFileSync(recordFile(), JSON.stringify({ ...fields, started: iso(T0 - 90 * MIN) }));
      mkdirSync(asks, { recursive: true });
      const ask = {
        id: "a9",
        kind: "question",
        topic: "x",
        session: "prd-x",
        text: "Which?",
        options: ["a", "b"],
      };
      writeFileSync(
        join(asks, "a9.json"),
        JSON.stringify({ ...ask, defaults: false, askedAt: iso(T0 - 20 * MIN) }),
      );
      setRows([{ topic: "x", state: "running" }]);
      ok();
      expect(openCalls()).toEqual([]);
      answer("a9", "a");
      setClock(T0 + MIN);
      ok();
      expect(openCalls()).toEqual([["x"]]);
      expect(dstate().reopens ?? {}).toEqual({});
    },
    scaledWait(60_000),
  );

  // One that ended itself rests the same way (RISA-5225), but mail it left undone since its start counts:
  // OLDER is how many minutes ago a word was sent that brings nothing back.
  it.each([
    ["ended idle", (/** @type {string} */ at) => ({ idleEnd: { at, items: [] } }), 31],
    ["that ended itself", (/** @type {string} */ at) => ({ selfEnded: at, selfEndItems: "[]" }), 91],
  ])(
    "%s, comes back on a word sent to it since its end, once; a program's notice and an older word bring nothing back",
    (how, markOf, older) => {
      worktree("x", "prd/x");
      child = null;
      mkdirSync(sessions, { recursive: true });
      const down = (/** @type {number} */ at, started = at - 60 * MIN) => {
        const fields = {
          ...{ pid: 999_999, kind: "prd", topic: "x", managed: true, auto: true },
          ...markOf(iso(at)),
        };
        writeFileSync(recordFile(), JSON.stringify({ ...fields, started: iso(started) }));
      };
      // The cases share the project: no case reads another's words.
      const box = sessionMailbox(join(loops, ".."), "prd-x", {});
      rmSync(box, { recursive: true, force: true });
      const mail = (/** @type {string} */ session, /** @type {number} */ at) =>
        createMessage(box, {
          from: { project: "sample", machine: "laptop", session },
          to: "sample",
          session: "prd-x",
          text: "land",
          sentAt: iso(at),
          now: at * 1000,
        });
      setRows([{ topic: "x", state: "running" }]);
      down(T0 - 30 * MIN);
      mail("coordinator", T0 - older * MIN);
      mail("dispatch", T0 - 5 * MIN);
      ok();
      expect(openCalls()).toEqual([]);
      // For one that ended itself: sent before its end, and left unread by it.
      mail("coordinator", T0 - (how === "ended idle" ? 4 : 40) * MIN);
      setClock(T0 + MIN);
      ok();
      expect(openCalls()).toEqual([["x"]]);
      // Ended again with that word still undone: it stays down, one that ended itself while nothing is in hand.
      down(T0 + 2 * MIN, T0 + MIN);
      setClock(T0 + 3 * MIN);
      ok();
      expect(openCalls()).toEqual([["x"]]);
      if (how === "ended idle") return;
      writeFileSync(join(loops, "x", "fence.js"), "1\n");
      expect(ok()).toContain("prd-x died (reopen 1 of 2)");
    },
    scaledWait(60_000),
  );
});
