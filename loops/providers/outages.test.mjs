// The notes of the programs that are out (outages.ts): who tells, and of which outage.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import {
  FAILS_TOLD,
  clearFailures,
  clearOutage,
  failureTold,
  noteFailure,
  noteOutage,
  outageTold,
} from "./outages.ts";

/** What another run does just before the next locked change here: after what was read without the lock. */
const between = vi.hoisted(() => ({ run: /** @type {(() => void) | null} */ (null) }));
vi.mock("../shared/update-record.ts", async (original) => {
  const real = /** @type {typeof import("../shared/update-record.ts")} */ (await original());
  return {
    ...real,
    updateRecord: (/** @type {Parameters<typeof real.updateRecord>} */ ...a) => {
      const run = between.run;
      between.run = null;
      run?.();
      return real.updateRecord(...a);
    },
  };
});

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
    const first = noteOutage(env, "codex", "Codex is logged out", { now: T - 600_000 });
    expect(first).toEqual({ since: new Date(T - 600_000).toISOString() });
    taken(60_000);
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toBeNull();
    taken(600_000);
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toEqual(first);
    expect(noteOutage(env, "codex", "Codex is logged out")).toBeNull();
    expect(readdirSync(notes)).toHaveLength(1);
  });

  it("once told is nobody's news, until the program has answered", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", { now: T - 600_000 }) ?? { since: "" };
    outageTold(env, "codex", since);
    taken(600_000);
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toBeNull();
    clearOutage(env, "codex");
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toEqual({
      since: new Date(T).toISOString(),
    });
  });

  it("isn't marked told by the teller of an earlier outage, nor made again by it", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", { now: T - 600_000 }) ?? { since: "" };
    clearOutage(env, "codex");
    outageTold(env, "codex", since);
    expect(readdirSync(notes)).toEqual([]);
    noteOutage(env, "codex", "Codex is logged out", { now: T });
    outageTold(env, "codex", since);
    expect(JSON.parse(readFileSync(file(), "utf8")).told).toBeUndefined();
    expect(existsSync(`${file()}.lock`)).toBe(false);
  });

  it("taken over by another run meanwhile, or over meanwhile, is not this one's news", () => {
    noteOutage(env, "codex", "Codex is logged out", { now: T - 600_000 });
    taken(600_000);
    between.run = () => taken(0);
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toBeNull();
    taken(600_000);
    between.run = () => clearOutage(env, "codex");
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toBeNull();
    expect(readdirSync(notes)).toEqual([]);
  });

  it("that is over isn't brought back by its teller", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", { now: T }) ?? { since: "" };
    between.run = () => clearOutage(env, "codex");
    expect(outageTold(env, "codex", since)).toBe(false);
    expect(readdirSync(notes)).toEqual([]);
  });

  it("is marked told by one call alone", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", { now: T }) ?? { since: "" };
    expect([outageTold(env, "codex", since), outageTold(env, "codex", since)]).toEqual([true, false]);
  });

  it("still counts in a folder nothing can be written to: silent once told, else under its own start", () => {
    const { since } = noteOutage(env, "codex", "Codex is logged out", { now: T - 600_000 }) ?? { since: "" };
    taken(600_000);
    const shut = () => chmodSync(notes, 0o500);
    onTestFinished(() => chmodSync(notes, 0o700));
    shut();
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toEqual({ since });
    chmodSync(notes, 0o700);
    outageTold(env, "codex", since);
    taken(600_000);
    shut();
    expect(noteOutage(env, "codex", "Codex is logged out", { now: T })).toBeNull();
  });

  it("can't be made in such a folder, which is thrown", () => {
    mkdirSync(notes, { recursive: true });
    chmodSync(notes, 0o500);
    onTestFinished(() => chmodSync(notes, 0o700));
    expect(() => noteOutage(env, "codex", "Codex is logged out", { now: T })).toThrow(/EACCES/);
  });
});

describe("a model whose runs fail for a reason nobody knows (RISA-5459)", () => {
  const fail = (/** @type {number} */ at, model = "gpt-tide") =>
    noteFailure(env, "codex", model, "status 403", at);

  it("is news from the third failure in a row, under the first one's time, until somebody was told", () => {
    const since = new Date(T).toISOString();
    for (let i = 0; i < FAILS_TOLD - 1; i++) expect(fail(T + i)).toBeNull();
    // Another model's failures are its own count.
    expect(fail(T + 3, "gpt-ebb")).toBeNull();
    expect(fail(T + 5)).toEqual({ since, times: FAILS_TOLD });
    // Its teller died: the next failure is news under the same start.
    expect(fail(T + 6)).toEqual({ since, times: FAILS_TOLD + 1 });
    failureTold(env, "codex", "gpt-tide", since);
    expect(fail(T + 7)).toBeNull();
  });

  it("is counted anew once that model answered, another's answer leaving it", () => {
    for (let i = 0; i < FAILS_TOLD - 1; i++) fail(T + i);
    clearFailures(env, "codex", "gpt-ebb");
    expect(fail(T + 5)).not.toBeNull();
    clearFailures(env, "codex", "gpt-tide");
    expect(fail(T + 6)).toBeNull();
  });
});
