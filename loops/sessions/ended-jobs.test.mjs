// An inbox session that has ended leaves its program's list (RISA-5727): the job its launch kept, removed once
// known dead, never the one its record still names. Against the stub claude of the dispatcher's launches.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { bgCalls, bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { standIn } from "../test-support/stand-in.ts";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { REMOVE_TRIES, keepInboxJob, removeEndedInboxes } from "./ended-jobs.ts";
import { writeRecord } from "./record.ts";

const root = tempDir("ended-jobs-");
const DAY = 24 * 3_600_000;
const saved = { ...process.env };
let n = 0;
let sessions = "";
let state = "";
/** @type {string[]} */ let said;
beforeEach(() => {
  const dir = join(root, `case-${++n}`);
  sessions = join(dir, "sessions");
  state = join(dir, "state");
  for (const d of [sessions, state]) mkdirSync(d, { recursive: true });
  process.env.RISA_CLAUDE_BIN = bgClaudeStub(state);
  said = [];
});
afterEach(() => {
  for (const k of ["RISA_CLAUDE_BIN", "STUB_RM_FAIL"])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});
afterAll(() => removeTemp(root));

const gonePid = () => runShort(process.execPath, ["-e", ""]).pid;
const job = (/** @type {string} */ bgId, more = {}) => ({
  bgId,
  pid: gonePid(),
  started: new Date(Date.now() - 60_000).toISOString(),
  configDir: "/acct/oven",
  ...more,
});
/** When a launch after a job's began. */
const LATER = { started: new Date(Date.now() - 30_000).toISOString() };
const keep = (/** @type {ReturnType<typeof job>} */ j) => keepInboxJob(sessions, "inbox", j);
/** The record names a later session: every job kept here is a former one's. */
const replaced = (more = {}) =>
  writeRecord(sessions, "inbox", { kind: "inbox", headless: "true", ...job("99990000", LATER), ...more });
const tick = (now = Date.now()) => removeEndedInboxes(sessions, (l) => said.push(l), now);
const removed = () => bgCalls(state).filter((c) => c.args[0] === "rm");
const left = () => readdirSync(join(sessions, ".headless", "inbox-jobs"));

describe("an ended inbox session", () => {
  it("is removed once, under its own account, when a fresh one has its name or its end is recorded", () => {
    const [old, now] = [job("aaaa1111"), job("bbbb2222", LATER)];
    keep(old);
    keep(now);
    writeRecord(sessions, "inbox", { kind: "inbox", headless: "true", ...now });
    tick();
    expect(removed()).toEqual([{ args: ["rm", "aaaa1111"], configDir: "/acct/oven" }]);
    // The one the record names waits for its end, dead or not: it may be opened again on its conversation.
    expect(left()).toEqual(["bbbb2222.json"]);
    writeRecord(sessions, "inbox", { ended: new Date().toISOString() });
    tick();
    tick();
    expect(removed().map((c) => c.args[1])).toEqual(["aaaa1111", "bbbb2222"]);
    expect([left(), said]).toEqual([[], []]);
  });

  it("is left alone while it runs, whatever the record says", () => {
    const pid = standIn().pid;
    const running = job("cccc3333", { pid, started: new Date().toISOString() });
    writeFileSync(
      join(state, "claude-bg.row.json"),
      JSON.stringify({ pid, id: running.bgId, kind: "background", state: "working", status: "busy" }),
    );
    keep(running);
    writeRecord(sessions, "inbox", { kind: "inbox", ...running, ended: new Date().toISOString() });
    tick();
    expect([removed(), left()]).toEqual([[], ["cccc3333.json"]]);
  });

  it("whose removal fails is tried a few times, said once, then left", () => {
    process.env.STUB_RM_FAIL = "1";
    keep(job("dddd4444"));
    replaced();
    for (let i = 0; i < REMOVE_TRIES + 2; i++) tick();
    expect(removed()).toHaveLength(REMOVE_TRIES);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("rm refused");
    expect(left()).toEqual([]);
  });

  it("one bad file holds up no other, and no launch yet is nothing to do", () => {
    tick();
    expect(said).toEqual([]);
    keep(job("ffff6666"));
    replaced();
    writeFileSync(join(sessions, ".headless", "inbox-jobs", "bad.json"), "{");
    tick();
    expect(removed().map((c) => c.args[1])).toEqual(["ffff6666"]);
    expect(said).toHaveLength(1);
  });

  it("is kept while no record says it was replaced or ended", () => {
    keep(job("abab7777"));
    tick();
    // The one the dispatcher writes before it opens the session.
    writeRecord(sessions, "inbox", { kind: "inbox", managed: true });
    tick();
    // The same, over an earlier session's record, whose id it keeps; and that session's own.
    const earlier = { started: new Date(Date.now() - 90_000).toISOString() };
    replaced({ ...earlier, pid: undefined, started: undefined });
    tick();
    replaced(earlier);
    tick();
    expect([removed(), left()]).toEqual([[], ["abab7777.json"]]);
  });

  it("is removed once another program's session, which has no such id, has its name", () => {
    keep(job("cdcd8888"));
    replaced({ bgId: "", cli: "codex" });
    tick();
    expect(removed().map((c) => c.args[1])).toEqual(["cdcd8888"]);
  });

  // Last: the list that couldn't be read is remembered a moment.
  it("whose state can't be read is kept for a day from the first such look, then left, and said", () => {
    // The list can't be read: a claude that isn't there.
    process.env.RISA_CLAUDE_BIN = join(state, "none");
    keep(job("eeee5555"));
    replaced();
    const now = Date.now() + 10 * DAY;
    tick(now);
    tick(now + DAY - 1);
    expect([left(), said]).toEqual([["eeee5555.json"], []]);
    tick(now + DAY);
    expect(left()).toEqual([]);
    expect(said).toHaveLength(1);
  });
});
