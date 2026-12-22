// Queueing against its page (PAGE.md, RISA-4798): the door exports what seal.json lists and no more,
// it loads with require(), its seal lets in only the base, and no module here names what queueing
// must never know.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** A kind named as a value, another domain's result log or its settings, or who is told when the line changes. */
const NEVER = [
  /(["'`])(?:check|browser)\1/g,
  /[=!]=+ *(?:check|browser)\b/g,
  /\bcheck-times\b/g,
  /\brun-log\b/g,
  /\bRISA_(?:CHECK|RUN)_LOG\b/g,
  /\.jsonl\b/g,
  // What a caller says of its take, which reaches the core as "small" and "expected".
  /\bRISA_LEASE_(?:NO_TESTS|SHORT|PASS|EXPECT)\b/g,
  /\bRISA_LOAD_(?:CHECK_\w+|SMALL_SECS)\b/g,
  /\bcoordinators?\b/gi,
  /\bvitest\b/gi,
];

/** What TEXT names that NEVER lists. @param {string} text */
const neverWords = (text) => NEVER.flatMap((re) => text.match(re) ?? []);

describe("queueing's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require()", () => {
    const required = createRequire(import.meta.url)("./door.ts");
    expect(Object.keys(required)).toEqual(expect.arrayContaining(seal.exports));
  });

  it("names its door and the modules that run as processes, none of them the door's", () => {
    for (const entry of seal.entries)
      expect(readFileSync(join(HERE, "door.ts"), "utf8")).not.toContain(`from "./${basename(entry)}"`);
    const run = readdirSync(HERE).filter((f) => f.endsWith(".ts") && /\bisMain\(/.test(readFileSync(join(HERE, f), "utf8"))); // prettier-ignore
    expect(run.map((f) => `loops/queueing/${f}`)).toEqual(seal.entries);
  });

  it("refuses an import of landing, or of a store module that isn't the base", () => {
    /** The seal's word on queueing importing TO. @param {string} to @param {string} toContext */
    const importing = (to, toContext) =>
      brokenSeals(
        {
          edges: [{ from: "loops/queueing/line.ts", to, fromContext: "queueing", toContext }],
          fromShared: [],
          required: [],
          unmapped: [],
          missing: [],
          twice: [],
          unknownContext: [],
        },
        { queueing: seal },
      );
    expect(importing("loops/landing/land-note.ts", "landing")).toHaveLength(1);
    expect(importing("loops/store/live-backend.ts", "store")).toHaveLength(1);
    expect(importing("loops/store/hub-db.ts", "store")).toEqual([]);
  });

  it("finds a kind named as a value, a result log and who is told, and not the plain words", () => {
    expect(neverWords('if [[ $kind == check ]]; kind === "browser"')).toEqual(['"browser"', "== check"]);
    expect(neverWords(".check-times.log, the Coordinator's note")).toEqual(["check-times", "Coordinator"]);
    expect(neverWords("${RISA_CHECK_LOG:-a.jsonl}")).toEqual(["RISA_CHECK_LOG", ".jsonl"]);
    expect(neverWords("$RISA_LEASE_SHORT $RISA_LOAD_CHECK_LIST")).toEqual([
      "RISA_LEASE_SHORT",
      "RISA_LOAD_CHECK_LIST",
    ]);
    expect(neverWords("a check in the browser waits its turn")).toEqual([]);
  });

  it("is kept by every module: none names what queueing must never know", () => {
    const modules = readdirSync(HERE).filter((f) => !/\.test\.mjs$|\.md$|fixture/.test(f));
    const found = modules.flatMap((f) =>
      neverWords(readFileSync(join(HERE, f), "utf8")).map((w) => `${f}: ${w}`),
    );
    expect(modules).toContain("core.ts");
    expect(found).toEqual([]);
  });
});
