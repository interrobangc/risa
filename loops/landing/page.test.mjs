// Landing against its page (PAGE.md, RISA-5042): the door exports what seal.json lists and no more, it
// loads with require() on any config and never reaches the hub's operations module, its seal lets in only
// the listed doors and modules, and nobody else builds the path of its records but the listed.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { contextOf, loadMap } from "../context-map.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, "../..");
const DOOR = join(HERE, "door.ts");
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], temporary: Record<string, string>, leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
/** @type {{ gates: string[] }} */
const testing = JSON.parse(readFileSync(resolve(HERE, "../testing/seal.json"), "utf8"));
const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
const map = loadMap(ROOT);
const FOLDER = seal.door.replace(/door\.ts$/, "");
const read = (/** @type {string} */ path) => readFileSync(join(ROOT, path), "utf8");

/** TEXT without its comment lines. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, "");

/** The seal's word on FROM importing TO, what a later part ends left out. @param {string} from @param {string} fromContext @param {string} to @param {string} toContext */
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
    { landing: { ...seal, leaving: {}, entering: {} } },
  );

/** Every module and script outside this folder, tests and their fixtures left out, by its path from the root. */
const outside = ["loops", "backlog", "ci", "release", "bin"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)),
  )
  .filter((f) => /\.(?:ts|mjs|sh)$|^bin\//.test(f) && !/\.test\.mjs$|-fixture\.(?:ts|mjs)$/.test(f))
  .filter((f) => !f.startsWith(FOLDER) && !f.includes("node_modules"));
const outsideWith = (/** @type {RegExp} */ named) =>
  outside.filter((f) => named.test(codeIn(read(f)))).sort();

/** The run log, the journal's folder, the ships' or the credits' mark, spelled in a path. */
const BUILT = /["'`/]\.(?:run-log\.jsonl|landing|ships|codex-credits\.json)(?![\w.])/;

/** Who else spells one of them, and why. */
const BUILT_ELSEWHERE = {
  "loops/commands/routes.ts":
    "the ships folder's default: the route table loads two modules, and stays light",
  "loops/commands/usage.ts": "the help's words",
  "loops/shared/run-log-path.ts": "where the run log is, for those that may not import landing",
};

/** Who asks where the run log is without the door, and why. */
const PATH_TAKERS = {
  "loops/attention/report.ts": "reads and writes it by the ports landing's front hands it",
  "loops/attention/signal.ts": "the same",
  "loops/commands/new-front.ts":
    "a slice's start, in the log of the checkout new.sh runs for, whatever sessions folder is set",
  "loops/commands/rm-steps.ts": "a slice's end, in the main checkout's log whatever sessions folder is set",
  "loops/commands/status-extra.ts": "the usual times, which metrics.ts reads from the file",
  "loops/commands/watch-sources.ts": "the usual times, which metrics.ts reads from the file",
  "loops/cost/metrics.ts": "reads the file whole, and must stay light",
  "loops/testing/lease-results.ts": "reads the log from a mark of its size on, which no door name gives",
};

describe("landing's page", () => {
  it("lists every name the door exports, and none it doesn't, each on the page", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
    expect(listed.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  it("has a door that loads with require(), and all it loads on a call, with a missing and a broken config", () => {
    const cwd = testTempDir("landing-door-");
    const broken = join(cwd, "risa.json");
    writeFileSync(broken, "{");
    const onCall = [...read(seal.door).matchAll(/ require\("(\.[^"]+)"\)/g)].map((m) => join(HERE, m[1]));
    expect(onCall.length).toBeGreaterThan(5);
    const code = `for (const f of ${JSON.stringify([DOOR, ...onCall])}) require(f); console.log("loaded")`;
    for (const config of [broken, join(cwd, "none.json")]) {
      const env = childEnv({ RISA_CONFIG: config });
      const r = runGroup(process.execPath, ["-e", code], { cwd, encoding: "utf8", env });
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, "loaded"]);
    }
  });

  it("never reaches the module that serves the hub, and loads the gates on a call", () => {
    const all = Array.from(loadedModules(DOOR, HERE));
    const atOnce = Array.from(loadedModules(DOOR));
    for (const f of ["cross", "land-target", "land-skeptic", "ci-paths", "ci-ports"]) {
      expect(all).toContain(join(HERE, `${f}.ts`));
      expect(atOnce).not.toContain(join(HERE, `${f}.ts`));
    }
    expect(all).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
  });

  it("lists every program here, and the gates in ci/ testing leaves to it", () => {
    const run = readdirSync(HERE).filter(
      // By the map: `risa finish` is dispatch's, kept at its path here.
      (f) =>
        contextOf(map, `${FOLDER}${f}`) === "landing" &&
        (f.endsWith(".sh") || (f.endsWith(".ts") && /\bisMain\(/.test(read(`${FOLDER}${f}`)))),
    );
    expect([...run.map((f) => `${FOLDER}${f}`), ...testing.gates].sort()).toEqual([...seal.entries].sort());
  });

  it("refuses an import of an unlisted module, and one past the door", () => {
    const own = `${FOLDER}landed.ts`;
    for (const [to, context] of [
      ["loops/dispatch/keep-alive.ts", "dispatch"],
      ["loops/commands/report-facts.ts", "commands"],
      ["loops/cost/metrics.ts", "cost"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing(own, "landing", to, context), to).toHaveLength(1);
    expect(importing(own, "landing", "loops/store/hub-kinds.ts", "store")).toEqual([]);
    expect(importing("loops/dispatch/x.ts", "dispatch", own, "landing")).toHaveLength(1);
    expect(importing("loops/dispatch/x.ts", "dispatch", seal.door, "landing")).toEqual([]);
  });

  it("ships and proposes a release with nothing of the dispatcher's or the commands'", () => {
    const own = readdirSync(HERE).filter((f) =>
      /^(?:ship|tag|machine-move|report-signal)[\w-]*\.ts$/.test(f),
    );
    expect(own.length).toBeGreaterThan(12);
    expect(
      own.filter((f) =>
        /(?:from |import\()"(?:\.\.\/)+(?:dispatch|commands)\//.test(codeIn(read(`${FOLDER}${f}`))),
      ),
    ).toEqual([]);
  });

  it("knows a line that builds a path of its records, and not a field of the same name", () => {
    for (const line of [
      'join(main, ".loops", ".run-log.jsonl")',
      "`${main}/.loops/.landing`",
      '"$loops/.run-log.jsonl"',
      'def("RISA_SHIPS_DIR", ".ships")',
      'join(loops, ".codex-credits.json")',
    ])
      expect(BUILT.test(line), line).toBe(true);
    for (const line of ["wave.landing?.landed", "wave.landing.codex", '"hooks.landing"'])
      expect(BUILT.test(line), line).toBe(false);
  });

  it("has its own shell functions: the shared library defines none of them, and starts only the run log", () => {
    const defined = (/** @type {string} */ path) =>
      [...read(path).matchAll(/^([a-z_][a-z0-9_]*)\(\)/gm)].map((m) => m[1]);
    const own = defined(`${FOLDER}landing-lib.sh`);
    expect(own).toEqual(
      expect.arrayContaining(["dev_sync", "land_push_trunk", "pr_verdict", "propose_tier"]),
    );
    // What landing's programs do now, and no shell function should again.
    const gone = ["main_install", "tooling_record_file", "trunk_drift", "trunk_lists", "trunk_list_taken"];
    const shared = defined("loops/shared/lib.sh");
    expect(shared.filter((name) => own.includes(name) || gone.includes(name))).toEqual([]);
    const started = codeIn(read("loops/shared/lib.sh")).match(/landing\/[\w.-]+/g);
    expect([...new Set(started)]).toEqual(["landing/run-log.ts"]);
  });

  it("alone builds a path of its records, but the listed", () => {
    expect(outsideWith(BUILT)).toEqual(Object.keys(BUILT_ELSEWHERE));
  });

  it("is asked for the run log's path but by the listed", () => {
    const takers = outsideWith(/run-log-path\.ts"/);
    expect(takers).toEqual(Object.keys(PATH_TAKERS));
    // Each reads a checkout's log: runLogPath would follow the sessions folder to another one.
    expect(takers.filter((f) => /\brunLogPath\b/.test(codeIn(read(f))))).toEqual([]);
  });
});
