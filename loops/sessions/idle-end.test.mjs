// The mark of a session ended idle (idle-end.ts, RISA-5240), read from real record files in a temp folder.
// Every session and topic is made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { downIdle, idleBack, idleDownTopics, idleEndOf, namesNothing } from "./idle-end.ts";
import { STARTED } from "./launch-find.ts";
import { readRecord, takenBy, writeRecord } from "./record.ts";

const AT = "2027-01-15T03:00:00Z";
const idleEnd = { at: AT, items: ["B-1"], question: "a9", waits: ["w1"] };

describe("the mark", () => {
  it("counts until the session's next start, and not when it can't be read", () => {
    expect(idleEndOf({ idleEnd, started: "2027-01-15T01:00:00Z" })).toEqual(idleEnd);
    expect(idleEndOf({ idleEnd, started: "2027-01-15T04:00:00Z" })).toBeNull();
    for (const bad of [undefined, "yes", {}, { at: "soon", items: [] }, { at: AT }])
      expect(idleEndOf({ idleEnd: bad })).toBeNull();
  });

  it("puts a topic down only while its session is known not to run", () => {
    expect(downIdle({ idleEnd, live: false })).toBe(true);
    expect(downIdle({ idleEnd, live: true })).toBe(false);
    expect(downIdle({ idleEnd, live: false, unknown: true })).toBe(false);
    expect(downIdle({ live: false })).toBe(false);
    expect(downIdle(undefined)).toBe(false);
  });

  it("says what brings the topic back", () => {
    expect(idleBack(idleEnd)).toMatch(/^a9 is answered, or its wait w1 ends, or .*message/);
    expect(idleBack({})).toMatch(/^it gets work .*message/);
    const rest = idleBack({ self: true, questions: ["a3", "a4"], waits: ["w1"], after: ["orchard"] });
    for (const name of ["a3", "a4", "w1", "orchard"]) expect(rest).toContain(name);
  });

  it("tells a session's own end that names nothing from one that does, and from an idle end", () => {
    expect(namesNothing({ self: true })).toBe(true);
    expect(namesNothing({ self: true, questions: [], waits: [], after: [] })).toBe(true);
    for (const named of [{ questions: ["a3"] }, { waits: ["w1"] }, { after: ["orchard"] }])
      expect(namesNothing({ self: true, ...named })).toBe(false);
    expect(namesNothing({})).toBe(false);
    expect(idleBack({ self: true })).not.toBe(idleBack({}));
  });
});

describe("the topics down, from the records' folder", () => {
  /** @type {string} */ let loops;
  /** @type {string} */ let sessions;
  beforeAll(() => {
    loops = tempDir("idle-end-");
    sessions = join(loops, "records");
    for (const d of ["garden", "orchard", "barn", "mill", "records"]) mkdirSync(join(loops, d));
    const record = (/** @type {string} */ topic, more = {}) =>
      writeRecord(sessions, `prd-${topic}`, { kind: "prd", topic, pid: 999_999, idleEnd, ...more });
    record("garden");
    record("orchard", { idleEnd: undefined });
    record("gone");
    record("mill", { pid: process.pid });
    // One that can't be read holds its lane.
    writeFileSync(join(sessions, "prd-barn.json"), "{ cut");
  });
  afterAll(() => removeTemp(loops));
  const state = (/** @type {Record<string, any>} */ r) => ({
    state: r.pid === process.pid ? "live" : "dead",
  });

  it("names the marked one with a worktree whose session is gone, and no other", () => {
    expect(idleDownTopics(sessions, loops, state)).toEqual([{ topic: "garden", end: idleEnd }]);
    expect(idleDownTopics(sessions, loops, () => ({ state: "unknown" }))).toEqual([]);
  });

  it("is printed by the sessions command, for the status", async () => {
    const cli = new URL("sessions.ts", import.meta.url).pathname;
    const env = { ...process.env, RISA_SESSIONS_DIR: sessions };
    const r = await runGroup("node", [cli, "idle-down", loops], { env, encoding: "utf8" });
    expect(r.stdout).toContain(`garden\t${AT}\ta9 is answered`);
    expect(r.stdout).not.toContain("orchard");
  });

  it("goes at a session's next start: a launch's fields, a claude's own taking, session.sh's words", async () => {
    for (const fields of [STARTED, takenBy(process.pid, Date.now())]) {
      writeRecord(sessions, "prd-start", { idleEnd });
      writeRecord(sessions, "prd-start", fields);
      expect(readRecord(sessions, "prd-start")).not.toHaveProperty("idleEnd");
    }
  });
});
