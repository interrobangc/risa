// The PRD cap a start is judged by (new-first.ts firstFacts, RISA-5240): the worktrees the script counted, less
// each topic down since its session was ended idle, read from real records in a temp folder. All made up.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newRules } from "../build/door.ts";
import { writeRecord } from "../sessions/record.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { firstFacts } from "./new-first.ts";

/** @type {string} */ let root;
/** @type {string} */ let sessions;
beforeAll(() => {
  root = tempDir("new-cap-");
  sessions = join(root, "records");
  mkdirSync(join(root, "garden"));
  mkdirSync(join(root, "orchard"));
});
afterAll(() => removeTemp(root));

describe("a start at the cap", () => {
  const prds = () => {
    const asked = { main: root, loops: root, kind: "prd", topic: "pond", "prd-count": "2", "max-prds": "2" };
    return firstFacts(asked, [], { ...process.env, RISA_SESSIONS_DIR: sessions }).prds();
  };
  const refused = () => newRules().prdCapRefusal({ ...prds(), exists: false, prdCmd: "risa" });

  it("is refused for two topics at work, and let through once one of them is down idle", () => {
    const fields = { kind: "prd", pid: 999_999, started: "2027-01-15T01:00:00Z" };
    for (const topic of ["garden", "orchard"]) writeRecord(sessions, `prd-${topic}`, { ...fields, topic });
    expect(refused()).toContain("already 2 PRD worktrees (cap 2");
    writeRecord(sessions, "prd-garden", { idleEnd: { at: "2027-01-15T03:00:00Z", items: [] } });
    expect(prds().count).toBe(1);
    expect(refused()).toBe("");
    // The other one parked, as the dispatcher's last tick found it, and back once its session is live (RISA-6014).
    mkdirSync(join(root, ".loops"));
    const state = JSON.stringify({ parkedLanes: ["orchard"] });
    writeFileSync(join(root, ".loops", ".dispatch.json"), state);
    expect(prds().count).toBe(0);
    // One ended idle whose launch failed on its way back has its lane.
    const failed = { ...JSON.parse(state), codexFailed: { "prd-garden": "no" } };
    writeFileSync(join(root, ".loops", ".dispatch.json"), JSON.stringify(failed));
    expect(prds().count).toBe(1);
    // So has each while its launch is out.
    writeFileSync(join(root, ".loops", ".dispatch.json"), state);
    const launch = (/** @type {string | undefined} */ launchingAt) => {
      for (const topic of ["garden", "orchard"])
        writeRecord(sessions, `prd-${topic}`, { started: "2026-01-15T01:00:00Z", launchingAt });
    };
    launch(new Date().toISOString());
    expect(prds().count).toBe(2);
    launch(undefined);
    // One the tick couldn't tell of counts, one ended idle too.
    const unsure = JSON.stringify({
      parkedLanes: ["orchard", "garden"],
      parkedUnsure: ["orchard", "garden"],
    });
    writeFileSync(join(root, ".loops", ".dispatch.json"), unsure);
    expect(prds().count).toBe(2);
    writeFileSync(join(root, ".loops", ".dispatch.json"), state);
    // One whose record can't be read may have somebody in it (RISA-6161).
    const file = join(sessions, "prd-orchard.json");
    const whole = readFileSync(file, "utf8");
    writeFileSync(file, "{ cut");
    expect(prds().count).toBe(1);
    writeFileSync(file, "null");
    expect(prds().count).toBe(1);
    writeFileSync(file, whole);
    expect(prds().count).toBe(0);
    // With the dispatcher's state unreadable, every worktree counts.
    writeFileSync(join(root, ".loops", ".dispatch.json"), "{ cut");
    expect(prds().count).toBe(2);
    writeFileSync(join(root, ".loops", ".dispatch.json"), state);
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeRecord(sessions, "prd-orchard", { pid: process.pid, started });
    expect(prds().count).toBe(1);
  });
});
