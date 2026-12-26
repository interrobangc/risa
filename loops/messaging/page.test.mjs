// Messaging against its page (PAGE.md, RISA-4928): the door exports what seal.json lists and no more,
// it loads with require() and never reaches the hub's operations module, its seal lets in only the
// base and two doors, no module here runs as a process, and none names what messaging must never know.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const modules = readdirSync(HERE).filter((f) => /\.ts$/.test(f) && !/fixture/.test(f));
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** Another area's module, a session's heartbeat, what a message means, or where a project's home is kept. */
const NEVER = [
  /\bheartbeat\b/gi,
  /\b(?:sessions|asks|attention|landing|fleet|dispatch|roles|backlog)\/[\w-]+\.(?:ts|mjs)\b/g,
  /\bHOMES_FILE\b|\bhomes\.json\b/g,
  /\breport\b/gi,
];
/** The folder of the sessions' records, by its name. */
const RECORDS = /["'`/]\.sessions\b/;

/** What TEXT names that NEVER lists. @param {string} text */
const neverWords = (text) => NEVER.flatMap((re) => text.match(re) ?? []);

/** The seal's word on FROM importing TO. @param {string} from @param {string} fromContext @param {string} to @param {string} toContext */
const importing = (from, fromContext, to, toContext) =>
  brokenSeals(
    {
      edges: [{ from, to, fromContext, toContext }],
      fromShared: [],
      required: [],
      unmapped: [],
      missing: [],
      twice: [],
      unknownContext: [],
    },
    { messaging: seal },
  );

/** Every module and script of ROOT's folder DIR, by its path from ROOT. @param {string} root @param {string} dir */
const filesIn = (root, dir) =>
  readdirSync(join(root, dir), { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => /\.(?:ts|mjs|sh|md)$/.test(f) && !f.endsWith(".test.mjs"));

describe("messaging's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require(), and never reaches the module that serves the hub", () => {
    const required = createRequire(import.meta.url)("./door.ts");
    expect(Object.keys(required)).toEqual(expect.arrayContaining(seal.exports));
    const all = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    expect(all).toContain(resolve(HERE, "../store/hub-db.ts"));
    expect(all).toContain(join(HERE, "watcher.ts"));
    expect(all).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
  });

  it("has no module that runs as a process", () => {
    expect(seal.entries).toEqual([]);
    expect(modules.filter((f) => /\bisMain\(|^await /m.test(textOf(f)))).toEqual([]);
  });

  it("refuses an import of another area or an unlisted store module, and one past the door", () => {
    for (const [to, context] of [
      ["loops/sessions/sessions.ts", "sessions"],
      ["loops/fleet/peers.ts", "fleet"],
      ["loops/landing/link-check.ts", "landing"],
      ["loops/review/door.ts", "review"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing("loops/messaging/hub-turns.ts", "messaging", to, context), to).toHaveLength(1);
    expect(importing("loops/messaging/hub-turns.ts", "messaging", "loops/store/hub-db.ts", "store")).toEqual(
      [],
    );
    expect(
      importing("loops/fleet/x.ts", "fleet", "loops/messaging/turn-publish.ts", "messaging"),
    ).toHaveLength(1);
    expect(importing("loops/fleet/x.ts", "fleet", seal.door, "messaging")).toEqual([]);
  });

  it("finds another area's module, a heartbeat and the homes file, and not the plain words", () => {
    expect(neverWords('from "../sessions/heartbeat.ts"')).toEqual(["heartbeat", "sessions/heartbeat.ts"]);
    expect(neverWords("fleet/peers.ts reads homes.json")).toEqual(["fleet/peers.ts", "homes.json"]);
    expect(neverWords("whether it is a report")).toEqual(["report"]);
    expect(neverWords("a session's folder, its project's home, who asks, reports()")).toEqual([]);
  });

  it("is kept by every module: none names what messaging must never know", () => {
    const found = modules.flatMap((f) => neverWords(textOf(f)).map((w) => `${f}: ${w}`));
    expect(modules).toContain("turn-publish.ts");
    expect(found).toEqual([]);
  });

  it("reads no file or folder in a module that names the records folder", () => {
    expect(RECORDS.test("facts.sessions(main)")).toBe(false);
    // In a module that names it, wherever the name is used: any reader called, node's or another module's, but one
    // of its own (whose reads are here too) and a read of a process's own facts.
    const read = /(?<!function )\b((?:read|open|load|list|createRead)[A-Z]?\w*)\((?!`\/proc\/)/g;
    const naming = modules.filter((f) => RECORDS.test(textOf(f)));
    const calls = naming.flatMap((f) => {
      const code = textOf(f).replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
      return [...code.matchAll(read)]
        .map((m) => String(m[1]))
        .filter((name) => !code.includes(`function ${name}(`))
        .map((name) => `${f}: ${name}`);
    });
    expect(calls).toEqual([]);
  });

  it("is where the message commands went: only the reader of an older release's processes names the old file", () => {
    const root = resolve(HERE, "../..");
    const files = ["loops", "docs", "backlog", "ci"].flatMap((dir) => filesIn(root, dir));
    expect(files).toContain("loops/landing/land.sh");
    const old = files.filter((f) =>
      /\basks\/message\.(?:ts|mjs)\b/.test(readFileSync(join(root, f), "utf8")),
    );
    expect(old).toEqual(["loops/commands/route.ts"]);
  });
});
