// Attention against its page (PAGE.md, RISA-4986): the door exports what seal.json lists and no more,
// it loads with require() and never reaches the hub's operations module, its seal lets in only the
// base and two doors, only the listed modules run as a process, and none names what attention must
// never know.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, "../..");
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string>, leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const modules = readdirSync(HERE).filter((f) => /\.ts$/.test(f) && !/fixture/.test(f));
/** The one-time move of a folder's asks to the hub: no part of the domain, only kept beside it until it goes. */
const MOVE = "asks-import.ts";
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** Another area's module, a session's heartbeat or records, the process table, a skeptic's record, a backlog file, a git ref. */
const NEVER = [
  /\bheartbeats?\b/gi,
  /["'`/]\.sessions\b/g,
  /\bpassProbe\b|["'`]ps["'`]/g,
  /\bskeptic-dir\b|\bSKEPTIC_DIR\w*|["'`/]\.skeptic\b/g,
  /\bbacklog\.json\b|\bbacklog\/(?!door\.ts)[\w/-]+\.(?:ts|mjs)\b/g,
  /\brefs\/\w+|\borigin\/\w+/g,
  /\b(?:sessions|landing|planning|commands|jobs|dispatch|fleet|roles|asks)\/[\w-]+\.(?:ts|mjs|sh)\b/g,
];

/** What TEXT names that NEVER lists. @param {string} text */
const neverWords = (text) => NEVER.flatMap((re) => text.match(re) ?? []);

/** TEXT without its comment lines. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");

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
    // The move to the hub (asks-import.ts) has its own test below; here every other module is meant.
    { attention: { ...seal, leaving: {}, entering: {} } },
  );

/** Every module and script outside this folder, tests left out, by its path from the root. */
const outside = ["loops", "backlog", "ci", "release", "bin"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)),
  )
  .filter((f) => /\.(?:ts|mjs|sh)$|^bin\//.test(f) && !/\.test\.mjs$/.test(f))
  .filter((f) => !f.startsWith("loops/attention/") && !f.includes("node_modules"));

describe("attention's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require(), and never reaches the module that serves the hub", () => {
    const required = createRequire(import.meta.url)("./door.ts");
    expect(Object.keys(required)).toEqual(expect.arrayContaining(seal.exports));
    const all = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    // Loaded on a call: the reports bring backlog's and messaging's doors, and no hub call needs the rest.
    const atOnce = Array.from(loadedModules(join(HERE, "door.ts")));
    for (const f of [
      "report",
      "report-file",
      "signal",
      "listen",
      "notices",
      "notice-gate",
      "report-hold",
      "wait-states",
    ]) {
      expect(all).toContain(join(HERE, `${f}.ts`));
      expect(atOnce).not.toContain(join(HERE, `${f}.ts`));
    }
    expect(atOnce.filter((f) => /\/(?:backlog|messaging)\//.test(f))).toEqual([]);
    expect(all).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
  });

  it("has no module that runs as a process but the listed ones, which the door never loads", () => {
    const run = modules.filter((f) => /\bisMain\(|^await /m.test(textOf(f)));
    expect(run.map((f) => `loops/attention/${f}`)).toEqual(
      seal.entries.filter((e) => !Object.hasOwn(seal.entering, e)),
    );
    const loaded = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    for (const f of run) expect(loaded, f).not.toContain(join(HERE, f));
  });

  it("refuses an import of another area or an unlisted store module, and one past the door", () => {
    for (const [to, context] of [
      ["loops/sessions/sessions.ts", "sessions"],
      ["loops/landing/run-log.ts", "landing"],
      ["loops/planning/door.ts", "planning"],
      ["loops/commands/message-send.ts", "commands"],
      ["loops/jobs/door.ts", "jobs"],
      ["loops/dispatch/autostart.ts", "dispatch"],
      ["loops/fleet/door.ts", "fleet"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing("loops/attention/notices.ts", "attention", to, context), to).toHaveLength(1);
    const outage = "loops/store/hub-outage.ts";
    expect(importing("loops/attention/notices.ts", "attention", outage, "store")).toEqual([]);
    const past = "loops/attention/notices.ts";
    expect(importing("loops/dispatch/x.ts", "dispatch", past, "attention")).toHaveLength(1);
    expect(importing("loops/dispatch/x.ts", "dispatch", seal.door, "attention")).toEqual([]);
  });

  it("finds each thing attention must never know, and not the plain words", () => {
    for (const [text, found] of [
      ['from "../sessions/sessions.ts"', "sessions/sessions.ts"],
      ["the go-between's heartbeat", "heartbeat"],
      ['join(main, ".loops", ".sessions")', '".sessions'],
      ['execFileSync("ps", args)', '"ps"'],
      ["skeptic-dir", "skeptic-dir"],
      ["backlog/items.ts", "backlog/items.ts"],
      ["git log origin/main", "origin/main"],
    ])
      expect(neverWords(text), text).toEqual([found]);
    expect(neverWords("a session's name, a skeptic's verdict; from \"../../backlog/door.ts\"")).toEqual([]);
  });

  it("is kept by every module: no code names what attention must never know", () => {
    expect(modules).toContain("notices.ts");
    for (const f of modules) if (f !== MOVE) expect(neverWords(codeIn(textOf(f))), f).toEqual([]);
    expect(modules.filter((f) => /["'`]git["'`]/.test(textOf(f)))).toEqual(["notice.ts"]);
  });

  it("alone builds its folders' paths, but the listed files", () => {
    const FOLDER = /["'`/]\.(?:asks|notices)\b/;
    const code = (/** @type {string} */ f) => codeIn(readFileSync(join(ROOT, f), "utf8"));
    expect(outside.filter((f) => f.endsWith(".ts") && FOLDER.test(code(f))).sort()).toEqual([
      // The route table's defaults, handed on as RISA_ASKS_DIR and RISA_NOTICES_DIR.
      "loops/commands/arms.ts",
      "loops/commands/cli.ts",
      "loops/commands/routes.ts",
      // The help's words.
      "loops/commands/usage.ts",
      // Only Node's own modules, to stay light (RISA-4173).
      "loops/dispatch/lock-holder.ts",
    ]);
  });

  it("keeps the move to the hub apart: only it imports from above, and only the listed files take it", () => {
    expect(Object.keys(seal.entering)).toEqual([`loops/attention/${MOVE}`]);
    const above = [
      ...textOf(MOVE).matchAll(
        /from "\.\.\/((?:dispatch|fleet|sessions)\/[\w-]+\.ts|store\/private-store-write\.ts)"/g,
      ),
    ];
    expect(above.map(([, f]) => `loops/${f}`).sort()).toEqual(Object.keys(seal.leaving).sort());
    const imports = (/** @type {string} */ text) => /["'][^"']*\basks-import\.ts["']/.test(codeIn(text));
    expect(modules.filter((f) => f !== MOVE && imports(textOf(f)))).toEqual([]);
    expect(outside.filter((f) => imports(readFileSync(join(ROOT, f), "utf8"))).sort()).toEqual([
      // `risa asks --move` runs it. All go with it, once every project is on the hub.
      "loops/commands/asks-front.ts",
      // `risa tidy` deletes the files it sent.
      "loops/commands/tidy-acts.ts",
      "loops/commands/tidy-sources-rows.ts",
      // The tick says a folder is still in files (moveNote); dispatch's round.
      "loops/dispatch/step-notice.ts",
    ]);
  });

  it("leaves no name of a module that moved in, but where an older release is meant", () => {
    const gone =
      /\basks\/(?:ask|asks|card|card-gate|asks-[\w]+|ask-(?:list|text|record)|fleet-asks|headless-ask|notices?|notice-gate|report|report-file|signal|job-lost|wait-states)\.(?:ts|mjs)\b/;
    expect(outside.filter((f) => gone.test(readFileSync(join(ROOT, f), "utf8"))).sort()).toEqual([
      // The old paths of commands an older release's front door still names.
      "loops/commands/route.ts",
      // The ask command of the release a project pins.
      "loops/sessions/release-script.ts",
    ]);
  });

  it("is taken past its door by path only to run the notice command", () => {
    const named = outside.flatMap((f) =>
      [...codeIn(readFileSync(join(ROOT, f), "utf8")).matchAll(/\battention\/([\w-]+)\.ts\b/g)]
        .filter(([, name]) => name !== "door")
        .map(([, name]) => `${f}: ${name}`),
    );
    expect([...new Set(named)].sort()).toEqual([
      "loops/commands/arms.ts: notice",
      "loops/commands/asks-front.ts: asks-import",
      "loops/commands/tidy-acts.ts: asks-import",
      "loops/commands/tidy-sources-rows.ts: asks-import",
      "loops/dispatch/step-notice.ts: asks-import",
      "loops/landing/land-after-acts.ts: notice",
      "loops/test-support/arms-logic-record.ts: notice-gate",
      "loops/test-support/arms-record.ts: notice-gate",
      "loops/test-support/sync-tool.ts: notice-gate",
    ]);
  });
});
