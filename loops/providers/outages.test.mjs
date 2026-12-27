// The notes of the programs that are out (outages.ts): who tells, and of which outage.
import { existsSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { clearOutage, noteOutage, outageTold } from "./outages.ts";

const root = tempDir("outages-");
afterAll(() => removeTemp(root));

let n = 0;
/** @type {NodeJS.ProcessEnv} */
let env;
let notes = "";
beforeEach(() => {
  const dir = join(root, String(++n));
  env = { HOME: dir, RISA_ACCOUNT_STATE: join(dir, "account.json") };
  notes = join(dir, "program-outages");
});
const T = Date.parse("2026-01-05T08:00:00Z");
const file = () => join(notes, readdirSync(notes)[0]);
/** The note's teller took it MS before T. */
const taken = (/** @type {number} */ ms) => utimesSync(file(), new Date(T - ms), new Date(T - ms));

describe("the note of an outage", () => {
  it("is news to one run, and again to one only once its teller has had its time, under the same start", () => {
    const first = noteOutage(env, "codex", "Codex is logged out", T - 600_000);
    expect(first).toEqual({ since: new Date(T - 600_000).toISOString() });
    taken(60_000);
    expect(noteOutage(env, "codex", "Codex is logged out", T)).toBeNull();
    taken(600_000);
    expect(noteOutage(env, "codex", "Codex is logged out", T)).toEqual(first);
    expect(noteOutage(env, "codex", "Codex is logged out")).toBeNull();
    expect(readdirSync(notes)).toHaveLength(1);
  });

  it("once told is nobody's news, until the program has answered", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", T - 600_000) ?? { since: "" };
    outageTold(env, "codex", since);
    taken(600_000);
    expect(noteOutage(env, "codex", "Codex is logged out", T)).toBeNull();
    clearOutage(env, "codex");
    expect(noteOutage(env, "codex", "Codex is logged out", T)).toEqual({ since: new Date(T).toISOString() });
  });

  it("isn't marked told by the teller of an earlier outage, nor made again by it", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", T - 600_000) ?? { since: "" };
    clearOutage(env, "codex");
    outageTold(env, "codex", since);
    expect(readdirSync(notes)).toEqual([]);
    noteOutage(env, "codex", "Codex is logged out", T);
    outageTold(env, "codex", since);
    expect(JSON.parse(readFileSync(file(), "utf8")).told).toBeUndefined();
    expect(existsSync(`${file()}.lock`)).toBe(false);
  });
});
