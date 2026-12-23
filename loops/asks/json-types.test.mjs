// The JSON types (types/json.d.mts) against what the real builders make: a row activityRows
// builds over a seeded temp sessions folder, and asks rankAsks ranks from a seeded temp store,
// read with declaredFields (test-support/test-type-fields.mjs), which is tested here on a built file too.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activityRows } from "../sessions/activity.ts";
import { createAsk, listAsks, rankAsks } from "../attention/door.ts";
import { handToCoordinator, markPushed, markRelayed } from "./asks.ts";
import { jobsIn } from "../test-support/job-record.ts";
import { declaredFields, fieldDrift } from "../test-support/test-type-fields.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

const JSON_TYPES = new URL("../../types/json.d.mts", import.meta.url).pathname;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const LIVE = 4242;
const at = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
const required = (/** @type {import("../test-support/test-type-fields.mjs").Fields} */ fields) =>
  Object.keys(fields).filter((k) => !fields[k].optional);

describe("ActivityRow", () => {
  it("declares the fields of a row activityRows builds, every one required", () => {
    const loops = testTempDir("json-types-activity-");
    const [sessions, heartbeat, jobs] = [".sessions", ".heartbeat", ".jobs"].map((d) => join(loops, d));
    for (const d of [sessions, heartbeat, jobs]) mkdirSync(d);
    writeFileSync(
      join(sessions, "prd-demo.json"),
      JSON.stringify({ pid: LIVE, kind: "prd", started: at(60) }),
    );
    mkdirSync(join(heartbeat, "prd-demo"));
    writeFileSync(
      join(heartbeat, "prd-demo", "session.json"),
      JSON.stringify({
        pid: LIVE,
        agent: null,
        busyAt: at(6),
        promptAt: at(6),
        running: { t1: { tool: "Bash", at: at(4), command: "pnpm test" } },
        background: { b1: { command: "pnpm dev", at: at(5), taskId: "bg-1" } },
        subagents: { s1: { label: "Find it", type: "Explore", model: "haiku", at: at(3), background: true } },
      }),
    );
    writeFileSync(
      join(jobs, "j1.json"),
      JSON.stringify({
        id: "j1",
        kind: "command",
        cmd: ["true"],
        cwd: loops,
        runnerPid: LIVE,
        label: "slice check",
        owner: "prd-demo",
        started: at(10),
        state: "running",
      }),
    );
    const rows = activityRows(sessions, {
      heartbeatDir: heartbeat,
      jobs: jobsIn(jobs),
      now: NOW,
      flavor: "none",
      proc: (pid) => (pid === LIVE ? { startedMs: Date.parse(at(60)) } : null),
      jobAlive: () => true,
    });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    // Every nested list is filled, so its element's fields are checked too.
    for (const list of ["commands", "subagents", "jobs"]) expect(row[list].length).toBeGreaterThan(0);
    const { ActivityRow } = declaredFields(JSON_TYPES);
    expect(fieldDrift("ActivityRow", ActivityRow, row)).toEqual([]);
    const optional = (/** @type {import("../test-support/test-type-fields.mjs").Fields} */ fields) =>
      Object.entries(fields).flatMap(([k, f]) => [
        ...(f.optional ? [k] : []),
        ...(f.fields ? optional(f.fields).map((n) => `${k}.${n}`) : []),
      ]);
    expect(optional(ActivityRow)).toEqual([]);
  });
});

describe("AskRow", () => {
  it("declares the fields of the asks rankAsks ranks, requiring only the core", () => {
    const dir = join(testTempDir("json-types-asks-"), "asks");
    const base = { topic: "demo", session: "prd-demo", now: NOW };
    const held = createAsk(dir, {
      ...base,
      kind: "question",
      text: "Land now?",
      options: ["yes", "wait"],
      recommended: "yes",
      defaults: true,
      blocks: "soon",
      push: "go-between",
      for: "tender",
      skeptic: { id: "s1", verdict: "go", why: "it holds" },
    });
    handToCoordinator(dir, held.id, { now: NOW });
    markRelayed(dir, held.id, { pushed: true, now: NOW });
    const decided = createAsk(dir, {
      ...base,
      kind: "question",
      text: "Which file?",
      options: ["a", "b"],
      chose: "a",
      skeptic: { id: "s2", verdict: "decide", why: "a is the hot file", kind: "hard", trigger: "files" },
    });
    const notice = createAsk(dir, {
      ...base,
      kind: "report",
      text: "Usage is high.",
      notice: true,
      push: "go-between",
    });
    createAsk(dir, { ...base, kind: "report", text: "Wave 1 landed." });
    markPushed(dir, decided.id, NOW);
    const ranked = rankAsks(
      listAsks(dir, { owed: isLateCard }),
      { sessions: [{ name: "prd-demo", kind: "prd", live: true }] },
      { machine: "demo-machine" },
    );
    expect(ranked.map((a) => a.id).sort()).toEqual([held.id, decided.id, notice.id, "a4"].sort());
    const { AskRow } = declaredFields(JSON_TYPES);
    expect(ranked.flatMap((a) => fieldDrift(`AskRow ${a.id}`, AskRow, a))).toEqual([]);
    expect(required(AskRow)).toEqual(["id", "kind", "topic", "text"]);
  });
});

describe("declaredFields", () => {
  const file = (/** @type {string} */ text) => {
    const path = join(testTempDir("json-types-fields-"), "demo.d.mts");
    writeFileSync(path, text);
    return path;
  };

  it("reads interfaces and object type aliases, optional and nested fields", () => {
    const path = file(
      [
        "// A header.",
        'import type { Other } from "./other.mjs";',
        'export type Kind = "a" | "b";',
        "/**",
        " * A doc block.",
        " */",
        "export interface Row {",
        "  id: string; // the key",
        "  note?: string | null;",
        "  parts: {",
        "    name: string;",
        "    size?: number;",
        "  }[];",
        "  rows(): Promise<Row[]>;",
        "}",
        "",
        "export type Pair = {",
        "  left?: {",
        "    at: string;",
        "  } | null;",
        "};",
        "export function reader(query: Other): Row;",
      ].join("\n"),
    );
    const scalar = (/** @type {boolean} */ optional) => ({ optional, fields: null });
    expect(declaredFields(path)).toEqual({
      Row: {
        id: scalar(false),
        note: scalar(true),
        parts: { optional: false, fields: { name: scalar(false), size: scalar(true) } },
        rows: scalar(false),
      },
      Pair: { left: { optional: true, fields: { at: scalar(false) } } },
    });
  });

  it("fails an unreadable line with the file and line", () => {
    const path = file(["export interface Row {", "  id: string;", "  a: string; b: number;", "}"].join("\n"));
    expect(() => declaredFields(path)).toThrow(`${path}:3: unreadable line`);
  });
});
