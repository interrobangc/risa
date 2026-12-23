// Providers against its page (PAGE.md, RISA-4804): the door exports what seal.json lists and no
// more, no module here names what providers must never know, and none imports another area.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { namesOf } from "../config/names.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** This folder's modules (paths from it), its own folders' too. */
const modules = readdirSync(HERE, { recursive: true, encoding: "utf8" }).filter(
  (f) => /\.(ts|mjs)$/.test(f) && !/\.test\.mjs$|-fixture\.ts$/.test(f),
);

/** Kinds and roles whose name is also a plain word of code or English here (`.slice(`, an account's plan). */
const PLAIN = ["slice", "side", "helper", "plan", "review"];

/** What a role or a kind of session is called, where mail goes, and what scheduling places: whole words, plural or not. */
const NEVER = new Set(
  [...namesOf("kinds"), ...namesOf("agents"), "builder", "researcher", "mailbox", "topic", "lane", "budget"]
    .flatMap((name) => name.split("-"))
    .filter((w) => !PLAIN.includes(w)),
);

/** The memory's files name the project's store by its config key, and the command that runs them. */
const MEMORY = /^memory-[\w-]+\.ts$/;
const memoryMay = ["inbox", "backlog"];

/** The words of NEVER in TEXT, each part of a camel-case or joined name read as a word. @param {string} text */
const neverWords = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => NEVER.has(w) || NEVER.has(w.replace(/e?s$/, "")) || NEVER.has(w.replace(/s$/, "")));

describe("providers' page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has the start's words and the remote name on every adapter, as its page names them", () => {
    const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
    for (const word of /** @type {const} */ (["startWords", "remoteName"])) {
      expect(page).toContain(`\`${word}\``);
      for (const a of door.adapters()) expect(typeof a[word], `${a.id} ${word}`).toBe("function");
    }
  });

  it("finds a forbidden word inside a name, and not inside another word", () => {
    expect(neverWords("mailboxOf RISA_LANE_COUNT recoveryPrd")).toEqual([
      "mailbox",
      "lane",
      "recovery",
      "prd",
    ]);
    expect(neverWords("two skeptics, budgeted planes, extended")).toEqual(["skeptics"]);
  });

  it("is kept by every module: none names what providers must never know", () => {
    const found = modules.flatMap((f) =>
      neverWords(readFileSync(join(HERE, f), "utf8"))
        .filter((w) => !(MEMORY.test(f) && memoryMay.includes(w)))
        .map((w) => `${f}: ${w}`),
    );
    expect(modules).toContain("codex/driver.ts");
    expect(found).toEqual([]);
  });

  it("is sealed: no other context in, and none past the door", () => {
    const broken = (
      /** @type {string} */ from,
      /** @type {string} */ fromContext,
      /** @type {string} */ to,
      /** @type {string} */ toContext,
    ) =>
      brokenSeals(
        /** @type {any} */ ({ edges: [{ from, to, fromContext, toContext }], fromShared: [], required: [] }),
        { providers: seal },
      );
    for (const [to, context] of [
      ["loops/messaging/messages.ts", "messaging"],
      ["loops/sessions/sessions.ts", "sessions"],
      ["loops/usage/limits.ts", "usage"],
    ])
      expect(broken("loops/providers/codex/driver.ts", "providers", to, context)).toHaveLength(1);
    // The store is the memory's alone.
    const store = modules.filter((f) => /private-store-/.test(readFileSync(join(HERE, f), "utf8")));
    expect(store.filter((f) => !MEMORY.test(f))).toEqual([]);
    expect(broken("loops/fleet/x.ts", "fleet", "loops/providers/registry.ts", "providers")).toHaveLength(1);
    expect(broken("loops/fleet/x.ts", "fleet", seal.door, "providers")).toEqual([]);
  });
});
