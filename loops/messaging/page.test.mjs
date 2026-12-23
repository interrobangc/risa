// Messaging against its page (PAGE.md, RISA-4928): the door exports what seal.json lists and no more,
// it loads with require() and never reaches the hub's operations module, its seal lets in only the
// base and two doors, no module here runs as a process, and none names what messaging must never know.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const modules = readdirSync(HERE).filter((f) => /\.ts$/.test(f) && !/fixture/.test(f));
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** Another area's module, a session's heartbeat, or where a project's home is kept. */
const NEVER = [
  /\bheartbeat\b/gi,
  /\b(?:sessions|asks|landing|fleet|dispatch|roles|backlog)\/[\w-]+\.(?:ts|mjs)\b/g,
  /\bHOMES_FILE\b|\bhomes\.json\b/g,
];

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

/** Every module FILE loads as it loads, and on a call from this folder, by its relative imports. @param {string} file @param {Set<string>} [seen] */
function reached(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, "utf8");
  const from = /^(?:import|export)\s+(?!type\b)[^"';]*?from\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"/gm;
  const onCall = /(?<!typeof )\b(?:import|require)\("(\.[^"]+)"\)/g;
  const found = [...text.matchAll(from), ...(dirname(file) === HERE ? text.matchAll(onCall) : [])];
  for (const [, named, bare] of found) reached(resolve(dirname(file), named ?? bare), seen);
  return seen;
}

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
    const all = Array.from(reached(join(HERE, "door.ts")));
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
      ["loops/fleet/home.ts", "fleet"],
      ["loops/landing/link-check.ts", "landing"],
      ["loops/asks/notices.ts", "asks"],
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
    expect(neverWords("fleet/home.ts reads homes.json")).toEqual(["fleet/home.ts", "homes.json"]);
    expect(neverWords("a session's folder, its project's home, who asks")).toEqual([]);
  });

  it("is kept by every module: none names what messaging must never know", () => {
    const found = modules.flatMap((f) => neverWords(textOf(f)).map((w) => `${f}: ${w}`));
    expect(modules).toContain("turn-publish.ts");
    expect(found).toEqual([]);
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
