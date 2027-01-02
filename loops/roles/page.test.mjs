// Agent roles against its page (PAGE.md, RISA-4803): the door exports what seal.json lists and no
// more, no module here names what agent roles must never know, and the seal stops an import of a
// context it doesn't list.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** What is live, where a fact comes from and a provider's program: whole words, plural or not. */
const NEVER = new Set("lease slot pid record mailbox claude codex".split(" "));

/**
 * The words of NEVER in TEXT, each part of a camel-case or joined name read as a word, `risa
 * backlog`, and a flag of a provider's program. TypeScript's `Record<` type is none.
 * @param {string} text
 */
const neverWords = (text) => {
  const code = text.replace(/\bRecord</g, "<");
  const words = code
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/);
  return words
    .filter((w) => NEVER.has(w) || NEVER.has(w.replace(/e?s$/, "")) || NEVER.has(w.replace(/s$/, "")))
    .concat(words.join(" ").match(/\brisa backlog\b/g) ?? [])
    .concat(code.match(/--(?:model|tools|allowedTools|disallowedTools|agents|settings|effort)\b/g) ?? []);
};

/** What the seal says of an import from FROM (its context) to TO. */
const imported = (
  /** @type {[string, string]} */ [from, fromContext],
  /** @type {[string, string]} */ [to, toContext],
) =>
  brokenSeals(
    /** @type {any} */ ({ edges: [{ from, to, fromContext, toContext }], fromShared: [], required: [] }),
    { roles: seal },
  );

describe("agent roles' page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("names the files run by path, and its door exports none of them", () => {
    const text = readFileSync(join(HERE, "door.ts"), "utf8");
    for (const entry of seal.entries) {
      expect(existsSync(join(HERE, "../..", entry)), entry).toBe(true);
      expect(text).not.toContain(`from "./${entry.split("/").pop()}"`);
    }
  });

  it("finds a forbidden word inside a name, and not inside another word", () => {
    expect(neverWords("ownerPid RISA_SLICE_SLOT_HELD")).toEqual(["pid", "slot"]);
    expect(neverWords("two leases, a release, rapid recording, Record<string, string>")).toEqual(["leases"]);
    expect(neverWords("run `risa backlog show`, then x --model y")).toEqual(["risa backlog", "--model"]);
  });

  it("is kept by every module: none names what agent roles must never know", () => {
    const modules = readdirSync(HERE, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && !/\.test\.mjs$|\.md$|-fixture\.ts$/.test(f.name))
      .map((f) => relative(HERE, join(f.parentPath, f.name)));
    // A provider's id is a key of the role table's data, alone or ending a row's flag, and nowhere else.
    const textOf = (/** @type {string} */ f) => {
      const text = readFileSync(join(HERE, f), "utf8");
      return f === "table.ts" ? text.replace(/\b(?:claude|codex)"?: /g, "") : text;
    };
    const found = modules.flatMap((f) => neverWords(textOf(f)).map((w) => `${f}: ${w}`));
    expect(modules).toEqual(expect.arrayContaining(["docs.ts", "kinds/backlog.ts"]));
    expect(found).toEqual([]);
  });

  it("imports the base alone, and is imported by its door alone", () => {
    const own = /** @type {[string, string]} */ (["loops/roles/docs.ts", "roles"]);
    const other = /** @type {[string, string]} */ (["loops/sessions/captain.ts", "sessions"]);
    expect(imported(own, ["loops/config/config.ts", "config"])).toEqual([]);
    // The store is the preferences' alone.
    const store = readdirSync(HERE).filter(
      (f) => f.endsWith(".ts") && /private-store-/.test(readFileSync(join(HERE, f), "utf8")),
    );
    expect(store.sort()).toEqual(["prefs-copy.ts", "prefs-home.ts"]);
    expect(imported(own, other)).toHaveLength(1);
    expect(imported(other, own)).toHaveLength(1);
    expect(imported(other, [seal.door, "roles"])).toEqual([]);
  });
});
