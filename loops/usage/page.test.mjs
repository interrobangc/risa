// Usage against its page (PAGE.md, RISA-4926): the door exports what seal.json lists and no more, it
// loads with require(), its seal lets in only the base and providers' door, and no module here names
// what usage must never know.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const modules = readdirSync(HERE).filter((f) => /\.ts$/.test(f) && !/fixture/.test(f));
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** A session's record, another area's folder, or a log's format. */
const NEVER = [
  /\bheartbeat\b/gi,
  /\b(?:sessions|asks|landing|checks)\/[\w.-]+/g,
  /\brun-log\b/g,
  /\bcheck-times\b/g,
  /\bRISA_(?:RUN|CHECK)_LOG\b/g,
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
    { usage: seal },
  );

const LOOPS = join(HERE, "..");

/** The sites outside usage that build the readings folder by hand, each with why it may. */
const FOLDER_BY_HAND = {
  "commands/ls.sh": "shell",
  "commands/new.sh": "shell",
  "commands/routes.ts": "loaded at the start of every command, so it imports no domain",
  "dispatch/lock-holder.ts": "imports only Node built-ins, so asks and autostart stay light (RISA-4173)",
};

/** The readings folder's name built into a path: quoted alone, or after a shell variable or a template's. */
const FOLDER = /["'`]\.usage["'`]|\$(?:\w+|\{[^}]*\})\/(?:\.loops\/)?\.usage\b|["'`]\.loops\/\.usage["'`]/;

describe("usage's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require()", () => {
    const required = createRequire(import.meta.url)("./door.ts");
    expect(Object.keys(required)).toEqual(expect.arrayContaining(seal.exports));
  });

  it("names the modules that run as processes", () => {
    const run = modules.filter((f) => /\bisMain\(/.test(textOf(f)));
    expect(run.map((f) => `loops/usage/${f}`)).toEqual(seal.entries);
    for (const entry of seal.entries) expect(modules).toContain(basename(entry));
  });

  it("refuses an import of another area or an unlisted store module, and one past the door", () => {
    for (const [to, context] of [
      ["loops/sessions/heartbeat.ts", "sessions"],
      ["loops/review/door.ts", "review"],
      ["loops/landing/run-log.ts", "landing"],
      ["loops/checks/line-limit.ts", "checks"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing("loops/usage/lane-hours.ts", "usage", to, context), to).toHaveLength(1);
    for (const [to, context] of [
      ["loops/providers/door.ts", "providers"],
      ["loops/store/hub-db.ts", "store"],
    ])
      expect(importing("loops/usage/hub-cost.ts", "usage", to, context), to).toEqual([]);
    expect(importing("loops/fleet/x.ts", "fleet", "loops/usage/token-price.ts", "usage")).toHaveLength(1);
    expect(importing("loops/fleet/x.ts", "fleet", seal.door, "usage")).toEqual([]);
  });

  it("alone builds the readings folder, but for the listed sites", () => {
    expect(
      ['join(loops, ".usage")', "$loops/.usage", "`${main}/.loops/.usage`"].every((t) => FOLDER.test(t)),
    ).toBe(true);
    expect(FOLDER.test("// the readings (.loops/.usage/<session>.json)")).toBe(false);
    const code = readdirSync(LOOPS, { recursive: true })
      .map(String)
      .filter(
        (f) =>
          /\.(ts|mjs|sh)$/.test(f) &&
          !/\.test\.mjs$|fixture|^test-support\/|^sample-project\/|^usage\//.test(f),
      );
    const built = code.filter((f) => FOLDER.test(readFileSync(join(LOOPS, f), "utf8")));
    expect(code).toContain("scheduling/lanes.ts");
    expect(built.sort()).toEqual(Object.keys(FOLDER_BY_HAND));
  });

  it("finds a record, another area's module and a log, and not the plain words", () => {
    expect(neverWords('from "../sessions/heartbeat.ts"')).toEqual(["heartbeat", "sessions/heartbeat.ts"]);
    expect(neverWords("asks/asks.ts landing/run-log.ts RISA_RUN_LOG .check-times.log")).toEqual([
      "asks/asks.ts",
      "landing/run-log.ts",
      "run-log",
      "check-times",
      "RISA_RUN_LOG",
    ]);
    expect(neverWords("a session's usage, checked at each landing; who asks")).toEqual([]);
  });

  it("is kept by every module: none names what usage must never know, or exits as it loads", () => {
    const found = modules.flatMap((f) => neverWords(textOf(f)).map((w) => `${f}: ${w}`));
    expect(modules).toContain("token-price.ts");
    expect(found).toEqual([]);
    expect(
      modules.filter((f) => /from ".*config-or-exit|^import ".*config-or-exit/m.test(textOf(f))),
    ).toEqual([]);
  });

  it("leaves in loops/cost/ only the entry sessions name and what the page says waits", () => {
    const left = readdirSync(join(HERE, "../cost")).filter((f) => !/\.test\.mjs$/.test(f));
    expect(left.sort()).toEqual(
      ["ceilings.ts", "cost-churn.ts", "escapes.ts", "metrics.ts", "skeptic-rates.ts", "usage.mjs"].sort(),
    );
    const page = textOf("PAGE.md");
    for (const f of left) expect(page, f).toContain(f);
  });
});
