// A headless session started beside another (start-headless.ts): the folder it opens in, the account stamped
// on its record, and what a refused start or a session that isn't headless gives back. Whole starts, stops
// and restarts, on both programs, run in build/slice-start.test.mjs and build/slice-codex.test.mjs.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { readRecord, writeRecord } from "./record.ts";
import { stampAccount, startHeadless, stopHeadless } from "./start-headless.ts";

const NONE = join(import.meta.dirname, "no-machine.json");

/** A launch of `jar-2` beside `jar`, whose record is BESIDE, from a caller whose folder is DIR. */
function launch(/** @type {Record<string, unknown>} */ beside, /** @type {string | undefined} */ dir) {
  const root = testTempDir("start-headless-");
  const sessions = join(root, "sessions");
  mkdirSync(sessions);
  writeRecord(sessions, "jar", { kind: "prd", topic: "jar", ...beside });
  /** @type {any[]} */ const asked = [];
  return {
    ...{ name: "jar-2", kind: "slice", topic: "jar", folder: root, sessions, beside: "jar", asked },
    ...{ program: "claude", model: "opus", prompt: "Label the jars.", continuing: false },
    alone: /** @type {const} */ ("start"),
    env: { HOME: root, RISA_MACHINE_CONFIG: NONE, ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}) },
    /** @type {import("./start-headless.ts").AccountBeside} */
    account: (ask) => {
      asked.push(ask);
      return null;
    },
  };
}

describe("the folder a session beside another opens in", () => {
  it.each([
    ["the other's own", { configDir: "/ada" }, "/mine", "/ada"],
    ["the caller's, when the other names none", {}, "/mine", "/mine"],
    ["none, when neither names one", {}, undefined, undefined],
  ])("is %s", (_, beside, dir, expected) => {
    const l = launch(beside, dir);
    expect(stampAccount(l)).toEqual({ dir: expected, made: false });
    expect(l.asked).toMatchObject([{ prd: { topic: "jar" }, dir: expected, accounts: [] }]);
    expect(readRecord(l.sessions, "jar-2")).toBeNull();
  });
});

describe("the account's stamp", () => {
  it("goes on a fresh start that is given none, and stays on one that goes on", () => {
    const l = launch({}, undefined);
    writeRecord(l.sessions, "jar-2", { kind: "slice", topic: "jar", account: "ada" });
    stampAccount({ ...l, continuing: true });
    expect(readRecord(l.sessions, "jar-2")).toMatchObject({ account: "ada" });
    stampAccount(l);
    expect(readRecord(l.sessions, "jar-2")).not.toHaveProperty("account");
  });
});

it("a start with no model fails before it writes a thing", () => {
  const l = launch({}, undefined);
  expect(startHeadless({ ...l, model: "" })).toEqual({ failed: "--model needs a value" });
  expect([l.asked, readRecord(l.sessions, "jar-2")]).toEqual([[], null]);
});

it("stops nothing for a name with no record, or a session in a tab", () => {
  const l = launch({}, undefined);
  expect([stopHeadless("jar-2", l.sessions), stopHeadless("jar", l.sessions)]).toEqual([null, null]);
});
