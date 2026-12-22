// Jobs against its page (PAGE.md, RISA-4780): the door exports what seal.json lists and no more, and
// no module here names what jobs must never know.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/**
 * What an agent, a session, a role or a model is called, what others wait for, and where a message
 * goes: whole words, plural or not.
 */
const NEVER = new Set(
  (
    "agent session role model claude codex opus sonnet haiku fable gpt planner builder orchestrator " +
    "coordinator skeptic ci pr review mailbox"
  ).split(" "),
);

/** The words of NEVER in TEXT, each part of a camel-case or joined name read as a word, and `risa message`. @param {string} text */
const neverWords = (text) => {
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/);
  return words
    .filter((w) => NEVER.has(w) || NEVER.has(w.replace(/e?s$/, "")) || NEVER.has(w.replace(/s$/, "")))
    .concat(words.join(" ").match(/\brisa messages?\b/g) ?? []);
};

describe("jobs' page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("finds a forbidden word inside a name, and not inside another word", () => {
    expect(neverWords("startAgentJob RISA_SESSION_NAME")).toEqual(["agent", "session"]);
    expect(neverWords("the roles, remodelled in obsession")).toEqual(["roles"]);
    expect(neverWords("ciMet, two mailboxes, a precise preview")).toEqual(["ci", "mailboxes"]);
    expect(neverWords("its message; `risa message --to x`")).toEqual(["risa message"]);
  });

  it("is kept by every module: none names what jobs must never know", () => {
    const modules = readdirSync(HERE).filter((f) => !/\.test\.mjs$|\.md$|-fixture\.ts$/.test(f));
    const found = modules.flatMap((f) =>
      neverWords(readFileSync(join(HERE, f), "utf8")).map((w) => `${f}: ${w}`),
    );
    expect(modules).toContain("record.ts");
    expect(found).toEqual([]);
  });
});
