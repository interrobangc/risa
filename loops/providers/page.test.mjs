// Providers against its page (PAGE.md, RISA-4804): the door exports what seal.json lists and no
// more, no module here names what providers must never know, and only the Codex adapter imports
// sessions, for the driver still there.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { AGENT_ROLES, ALL_HEADLESS_KINDS } from "../config/machine.ts";
import { relativeImports } from "../test-support/test-backlog-files.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const LOOPS = resolve(HERE, "..");
/** @type {{ door: string, imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** This folder's modules (paths from it), its own folders' too. */
const modules = readdirSync(HERE, { recursive: true, encoding: "utf8" }).filter(
  (f) => /\.(ts|mjs)$/.test(f) && !/\.test\.mjs$|-fixture\.ts$/.test(f),
);

/** Kinds and roles whose name is also a plain word of code or English here (`.slice(`, an account's plan). */
const PLAIN = ["slice", "side", "helper", "plan", "review"];

/** What a role or a kind of session is called, where mail goes, and what scheduling places: whole words, plural or not. */
const NEVER = new Set(
  [...ALL_HEADLESS_KINDS, ...AGENT_ROLES, "builder", "researcher", "mailbox", "topic", "lane", "budget"]
    .flatMap((name) => name.split("-"))
    .filter((w) => !PLAIN.includes(w)),
);

/** The words of NEVER in TEXT, each part of a camel-case or joined name read as a word. @param {string} text */
const neverWords = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => NEVER.has(w) || NEVER.has(w.replace(/e?s$/, "")) || NEVER.has(w.replace(/s$/, "")));

/** Until the driver moves here (Part 3): the one module that may import sessions, and what of it. */
const FROM_SESSIONS = {
  "adapters/codex.ts": ["sessions/codex-driver-files.ts", "sessions/codex-hooks.ts"],
};

/** The imports of sessions in MODULE (its path from here), whose text's specifiers are SPECS, that FROM_SESSIONS doesn't allow. */
const strayImports = (/** @type {string} */ module, /** @type {string[]} */ specs) =>
  specs
    .map((spec) => relative(LOOPS, resolve(HERE, module, "..", spec)))
    .filter((to) => to.startsWith("sessions/"))
    .filter((to) => !(/** @type {Record<string, string[]>} */ (FROM_SESSIONS)[module]?.includes(to)))
    .map((to) => `${module} -> ${to}`);

describe("providers' page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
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
      neverWords(readFileSync(join(HERE, f), "utf8")).map((w) => `${f}: ${w}`),
    );
    expect(modules).toContain("adapters/codex.ts");
    expect(found).toEqual([]);
  });

  it("lets the Codex adapter alone import sessions, for the driver's files", () => {
    expect(strayImports("registry.ts", ["../sessions/codex-hooks.ts"])).toHaveLength(1);
    expect(strayImports("adapters/codex.ts", ["../../sessions/sessions.ts"])).toHaveLength(1);
    expect(modules.flatMap((f) => strayImports(f, relativeImports(join(HERE, f))))).toEqual([]);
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
    expect(broken("loops/providers/registry.ts", "providers", "loops/asks/messages.ts", "asks")).toHaveLength(
      1,
    );
    expect(broken("loops/fleet/x.ts", "fleet", "loops/providers/registry.ts", "providers")).toHaveLength(1);
    expect(broken("loops/fleet/x.ts", "fleet", seal.door, "providers")).toEqual([]);
  });
});
