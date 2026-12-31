// Testing against its page (PAGE.md, RISA-4929): the door exports what seal.json lists and no more, it
// loads with require(), what runs or loads by path is listed, its seal lets in only the base and
// queueing's door, no module here names what testing must never know, no other reads the check log's lines,
// and the files of ci/, which stay there, stand in layers (seal.json's `layers`), each importing only
// those before it, the client held in both directions.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix } from "node:path";
import { describe, expect, it } from "vitest";
import { relativeImports } from "../test-support/test-backlog-files.mjs";
import { brokenSeals } from "../checks/context-report.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { isCodeModule, moduleFiles } from "../context-map.ts";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "../..");
/** @type {{ door: string, entries: string[], layers: Record<string, string[]>, beside: string[], gates: string[], imports: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const modules = readdirSync(HERE).filter((f) => /\.(ts|sh)$/.test(f) && !/fixture/.test(f));
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** Another area's module, landing's run log, or a backlog file. */
const NEVER = [
  /\b(?:asks|attention|landing|sessions|commands)\/[\w.-]+/g,
  /\brun-log\b/g,
  /\bRISA_RUN_LOG\b/g,
  /\bbacklog\/[\w.-]+/g,
];
/** What a module may still name, by name: a browser run's result, until landing's round (PAGE.md, _Not here yet_). */
const STILL = /** @type {Record<string, string[]>} */ ({ "lease-results.ts": ["run-log"] });

/** What blame and filing may not name: a notice or the board it stands on. "Brake" is a verdict's kind. */
const NOTICE = /notice|\bboard/gi;

/** Risa's own checks and later sub-rounds' code, which read the tiers' data by path until then (PAGE.md, _Not here yet_). */
const TIER_READERS = [
  "loops/check-budget.ts",
  "loops/check-plan.ts",
  "loops/project-check.ts",
  "loops/time-gate.ts",
  "loops/tooling-lint.ts",
];
/** Who reads the quarantine list by path: Risa's project check and the tests' side (PAGE.md, _Not here yet_). */
const LIST_READERS = [
  "loops/project-check.ts",
  "loops/test-support/quarantine-run.ts",
  "loops/test-support/test-quarantine.mjs",
];
/** The door's side of ci/. */
const DOOR_SIDE = [
  "loops/testing/ci-client.ts",
  "loops/testing/ci-evidence.ts",
  "loops/testing/ci-filing.ts",
  seal.door,
];

/** The checkout's code modules in FOLDERS, no test among them. @param {string[]} folders */
const codeIn = (...folders) =>
  folders
    .flatMap((d) => readdirSync(join(ROOT, d), { recursive: true }).map((f) => posix.join(d, String(f))))
    .filter((f) => /\.(mjs|ts)$/.test(f) && !/\.test\.|\.d\.ts$|node_modules|fixture/.test(f));

/** What FILE imports, static or not, from the root. @param {string} file */
const importsOf = (file) =>
  relativeImports(join(ROOT, file))
    .map((s) => posix.join(posix.dirname(file), s))
    .filter((f) => existsSync(join(ROOT, f)));

const textIn = (/** @type {string} */ f) => readFileSync(join(ROOT, f), "utf8");
/** A static import or re-export of a value, a bare import, or a lazy one: not `import("x").Type`, types alone. */
const LOADS =
  /^(?:import|export)\b(?! type\b)[^;]*?\bfrom\s*"(\.[^"]+)"|^import\s*"(\.[^"]+)"|(?<!\btypeof )\bimport\(\s*"(\.[^"]+)"\s*\)(?!\.(?!then\b))/gm;
const loadsIn = (/** @type {string} */ text) =>
  [...text.matchAll(LOADS)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
/** What FILE loads as it runs, from the root. @param {string} file */
const loadsOf = (file) => loadsIn(textIn(file)).map((to) => posix.join(posix.dirname(file), to));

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
    { testing: seal },
  );

describe("testing's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require()", () => {
    const required = createRequire(import.meta.url)("./door.ts");
    expect(Object.keys(required)).toEqual(expect.arrayContaining(seal.exports));
  });

  it("lists the modules that run as processes or are loaded by path, each named by a file outside", () => {
    const ours = [
      ...modules.map((f) => `loops/testing/${f}`),
      ...Object.values(seal.layers).flat(),
      ...seal.beside,
    ];
    const run = ours.filter((f) => /\bisMain\(|process\.argv\[1\]/.test(textIn(f)));
    expect(run).toEqual(expect.arrayContaining(["ci/outstanding.mjs", "ci/wait-check.ts"]));
    expect(seal.entries).toEqual(expect.arrayContaining(run));
    // Each is started or loaded by its path: a file that isn't its own test, nor imports it, names it.
    const tracked = runGroup(
      "git",
      ["-C", ROOT, "ls-files", "loops", "vitest.config.mjs", "package.json", ".github/workflows/ci.yml"],
      {
        encoding: "utf8",
      },
    ).stdout;
    const namers = tracked
      .split("\n")
      .filter(
        (f) =>
          /\.(ts|mjs|sh|json|yml)$/.test(f) && !/\.test\.|\/seal\.json$/.test(f) && existsSync(join(ROOT, f)),
      )
      // A comment starts nothing.
      .map((f) => ({
        f,
        text: readFileSync(join(ROOT, f), "utf8").replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, ""),
      }));
    for (const entry of seal.entries) {
      // One outside loops/testing by its folder too: loops/landing has a wait-check.ts of its own (RISA-4994).
      const name = entry.startsWith("ci/") ? `ci/${basename(entry)}` : basename(entry);
      const by = namers.filter(
        ({ f, text }) => f !== entry && text.includes(name) && !text.includes(`from "./${basename(entry)}"`),
      );
      expect(
        by.map(({ f }) => f),
        entry,
      ).not.toEqual([]);
    }
  });

  it("refuses an import of asks, landing, sessions, commands or the store, and one past the door", () => {
    for (const [to, context] of [
      ["loops/attention/notices.ts", "attention"],
      ["loops/landing/run-log.ts", "landing"],
      ["loops/sessions/heartbeat.ts", "sessions"],
      ["loops/commands/routes.ts", "commands"],
      ["loops/store/hub-db.ts", "store"],
    ])
      expect(importing("loops/testing/check-gate.ts", "testing", to, context), to).toHaveLength(1);
    expect(importing("loops/testing/check-gate.ts", "testing", "loops/queueing/door.ts", "queueing")).toEqual(
      [],
    );
    expect(importing("loops/landing/x.ts", "landing", "loops/testing/test-table.ts", "testing")).toHaveLength(
      1,
    );
    expect(importing("loops/landing/x.ts", "landing", seal.door, "testing")).toEqual([]);
  });

  it("finds another area's module, the run log and a backlog file, and not the plain words", () => {
    expect(
      neverWords('from "../attention/notices.ts"; landing/run-log.ts RISA_RUN_LOG backlog/some-file.ts'),
    ).toEqual([
      "attention/notices.ts",
      "landing/run-log.ts",
      "run-log",
      "RISA_RUN_LOG",
      "backlog/some-file.ts",
    ]);
    expect(neverWords("a landing asks for its checks; the sessions' commands, the backlog")).toEqual([]);
  });

  it("is kept by every module: none names what testing must never know, but what the page still lists", () => {
    expect(modules).toEqual(expect.arrayContaining(["check-gate.sh", "lease-kinds.ts"]));
    for (const f of modules) expect([...new Set(neverWords(textOf(f)))].sort(), f).toEqual(STILL[f] ?? []);
  });

  it("alone knows the check log's format: no other file splits a line of it", () => {
    const outside = moduleFiles(ROOT).filter((f) => isCodeModule(f) && !f.startsWith("loops/testing/"));
    const naming = outside.filter((f) =>
      /check-times\.log|RISA_CHECK_LOG|\bcheckLog\b/.test(readFileSync(join(ROOT, f), "utf8")),
    );
    expect(naming).toEqual(expect.arrayContaining(["loops/cost/metrics.ts", "loops/cost/cost-churn.ts"]));
    const splits = naming.flatMap((f) => {
      const n = readFileSync(join(ROOT, f), "utf8").match(/\.split\("\\t"\)/g)?.length ?? 0;
      return n ? [`${f} ${n}`] : [];
    });
    // Metrics' one is the browser flake log's.
    expect(splits).toEqual(["loops/cost/metrics.ts 1"]);
  });

  it("has layers in ci/, each importing only its own files and those before it", () => {
    const names = Object.keys(seal.layers);
    expect(names).toEqual(["shape", "causes", "client", "blame", "filing"]);
    for (const [at, name] of names.entries()) {
      const known = names.slice(0, at + 1).flatMap((n) => seal.layers[n] ?? []);
      for (const f of seal.layers[name] ?? [])
        expect(
          loadsOf(f).filter((to) => to.startsWith("ci/") && !known.includes(to)),
          f,
        ).toEqual([]);
    }
    // The walk reads every import that loads, and leaves out one of types alone.
    expect(
      loadsIn(`import "./a.mjs";
import {
  b,
} from "./b.mjs";
export { c } from "./c.mjs";
import type { D } from "./no.ts";
/** @type {import("./no.mjs").E} */
const f = () => { return import("./f.mjs"); };
import("./g.mjs").then(use);
type H = typeof import("./no.ts");
const i = (await import("./i.mjs")).i;`),
    ).toEqual(["./a.mjs", "./b.mjs", "./c.mjs", "./f.mjs", "./g.mjs", "./i.mjs"]);
    expect(loadsOf("ci/ci-runs.mjs")).toEqual(expect.arrayContaining(["ci/ci-io.mjs", "ci/job-causes.mjs"]));
    expect(importsOf("ci/job-causes.mjs")).toContain("ci/ci-io.mjs");
    expect(loadsOf("ci/job-causes.mjs")).toEqual(["ci/verdict-shape.mjs"]);
  });

  it("knows every code file of ci/: in a layer, beside them, or landing's gates", () => {
    const listed = [...Object.values(seal.layers).flat(), ...seal.beside, ...seal.gates];
    expect(codeIn("ci").sort()).toEqual(listed.sort());
  });

  it("has layers that import nothing of asks, landing or commands but the shared loader", () => {
    for (const f of Object.values(seal.layers).flat()) {
      const found = importsOf(f).filter((to) => /^loops\/(asks|landing|commands)\//.test(to));
      expect(
        found.filter((to) => to !== "loops/commands/ts-hook.mjs"),
        f,
      ).toEqual([]);
    }
    // The walk does read them: the client's door is one import away from ci.mjs's ports.
    expect(importsOf("ci/ci.mjs")).toContain("loops/landing/door.ts");
  });

  it("has a client that knows no word of the backlog", () => {
    expect(textIn("ci/ci-io.mjs").match(/backlog/gi) ?? []).toEqual([]);
    expect(textIn("ci/backlog-calls.mjs")).toMatch(/backlog/);
  });

  it("has a blame and a filing that know no notice and no board", () => {
    for (const f of [...(seal.layers.blame ?? []), ...(seal.layers.filing ?? [])])
      expect(textIn(f).match(NOTICE) ?? [], f).toEqual([]);
    // Landing's, in one file, which knows blame and is known by its callers.
    expect(textIn("ci/brake-notice.mjs")).toMatch(NOTICE);
    expect(importsOf("ci/brake-notice.mjs")).toContain("ci/blame.mjs");
  });

  it("has files in ci/ no other code imports past the door, but the readers the page names", () => {
    const ours = [...Object.values(seal.layers).flat(), ...seal.beside];
    const outside = codeIn("loops", "backlog", "release").filter((f) => !DOOR_SIDE.includes(f));
    const past = outside.flatMap((f) =>
      importsOf(f)
        .filter((to) => ours.includes(to))
        .map((to) => `${f} ${to}`),
    );
    expect(past.sort()).toEqual(
      [
        ...TIER_READERS.map((f) => `${f} ci/tier-data.mjs`),
        ...LIST_READERS.map((f) => `${f} ci/ci-lists.mjs`),
      ].sort(),
    );
  });

  it("gives the CI client, the outstanding runs, blame and the filing when asked", async () => {
    expect(Object.keys(await door.ciClient()).sort()).toEqual([
      "DEFAULT_WAIT_MIN",
      "EXIT",
      "ciStatus",
      "ciTiers",
      "commitRuns",
      "errLines",
      "findVerdict",
      "gitEnv",
      "kindOf",
      "listRuns",
      "realIo",
      "requestRun",
      "rerunInfra",
      "verdictLines",
    ]);
    // The names callers take; one more export breaks none of them (RISA-5424).
    expect(Object.keys(await door.ciOutstanding())).toEqual(
      expect.arrayContaining(["describeRun", "isTopicRun", "outstandingRuns"]),
    );
    expect(Object.keys(await door.ciFiling()).sort()).toEqual([
      "MAYBE_OWN",
      "backlogCalls",
      "ciFile",
      "fileTrunkFailures",
    ]);
    expect(Object.keys(await door.ciEvidence()).sort()).toEqual(["blame", "messageLine", "readInfra"]);
  });
});
