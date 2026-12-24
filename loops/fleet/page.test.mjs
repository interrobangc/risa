// Fleet against its page (PAGE.md, RISA-4930): the door exports what seal.json lists and no more, it
// loads with require() whatever the project's config is and never reaches the hub's operations, its
// seal lets in only the base and two doors, no module of fleet's names what fleet must never know,
// no other code builds the names of fleet's files, and the folder holds no other area's module.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contextOf, loadMap, moduleFiles } from "../context-map.ts";
import { brokenSeals } from "../checks/context-report.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "../..");
/** @type {{ door: string, entries: string[], imports: string[], leaving: Record<string, string>, entering: Record<string, string>, exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const map = loadMap(ROOT);
const code = moduleFiles(ROOT).filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\.mjs$|fixture/.test(f));
const modules = code.filter((f) => contextOf(map, f) === "fleet");
const textOf = (/** @type {string} */ f) => readFileSync(join(ROOT, f), "utf8");

/** Another area's module, a file of the dispatcher's, or a name only a claim's, a budget's, a rank's, an answer's or a session record's reader uses. */
const NEVER = [
  /\b(?:sessions|asks|dispatch|landing|backlog|scheduling|roles|usage|messaging)\/[\w-]+\.(?:ts|mjs)\b/g,
  /\bfleet-(?:claims|queue|budget|records|view)\b/g,
  /\b(?:parse|render)(?:Claims|Budgets|Ranks|Answers|Ledger)\b/g,
  /\.(?:dispatch|dispatch-intent|stay-down|watchdog)\.json\b|\.dispatch\.(?:lock|log)\b/g,
  /\b(?:recordLive|readPending|heartbeatOf|claimsNow|budgetsNow|ranksNow)\b/g,
];

/** What TEXT names that NEVER lists. @param {string} text */
const neverWords = (text) => NEVER.flatMap((re) => text.match(re) ?? []);

/** What FILE may still name: the modules the seal says are leaving that it imports, and the names it takes from them. @param {string} file */
const leavingWords = (file) => {
  /** @type {Set<string>} */
  const words = new Set();
  for (const [, names, spec] of textOf(file).matchAll(/^import\s+([^"]*?)\s+from\s+"(\.[^"]+)"/gm)) {
    const to = relative(ROOT, resolve(ROOT, dirname(file), spec));
    if (!seal.leaving[to]) continue;
    words.add(to.replace(/^loops\//, "")).add(basename(to).replace(/\.\w+$/, ""));
    for (const n of names.match(/\w+/g) ?? []) words.add(n);
  }
  return words;
};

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
    { fleet: { ...seal, leaving: {}, entering: {} } },
  );

/** Every module FILE loads, by its relative imports: as it loads, or (as the door does) by require() on a call. @param {string} file @param {Set<string>} [seen] */
function reached(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const from =
    /^(?:import|export)\s+(?!type\b)[^"';]*?from\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"|=>\s*require\("(\.[^"]+)"\)/gm;
  for (const [, named, bare, onCall] of readFileSync(file, "utf8").matchAll(from))
    reached(resolve(dirname(file), named ?? bare ?? onCall), seen);
  return seen;
}

/** One of fleet's file names built into a string. */
const FILE_NAME =
  /["'`][\w${}./-]*(?:homes\.json|\.status\.json|\.machine\.json|state-tender\.(?:lock|log|wake))["'`]/;

describe("fleet's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("has a door that loads with require(), whether the project's config is missing or has a key it doesn't know", () => {
    const dir = testTempDir("fleet-door-");
    writeFileSync(join(dir, "odd.json"), JSON.stringify({ name: "bakery", ovenColour: "red" }));
    for (const config of ["gone.json", "odd.json"]) {
      const r = runGroup(
        process.execPath,
        ["-e", `console.log(Object.keys(require(${JSON.stringify(join(ROOT, seal.door))})).join())`],
        {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            RISA_CONFIG: join(dir, config),
            RISA_MACHINE_CONFIG: join(dir, "none.json"),
          },
        },
      );
      expect(r.stderr).toBe("");
      expect(r.stdout.trim().split(",").sort()).toEqual(Object.keys(door).sort());
    }
  });

  it("has a door that never reaches the hub's operations, the exiting config or the dispatcher", () => {
    const all = [...reached(join(ROOT, seal.door))].map((f) => f.slice(ROOT.length + 1));
    expect(all).toContain("loops/fleet/home.ts");
    // Loaded on a call, and what it imports in turn.
    expect(all).toEqual(expect.arrayContaining(["loops/fleet/upgrade.ts", "loops/config/project-pin.ts"]));
    for (const never of [
      "loops/store/hub-ops.ts",
      "loops/config/config-or-exit.ts",
      "loops/dispatch.mjs",
      "loops/scheduling/budgets.ts",
      "loops/scheduling/ledger.ts",
    ])
      expect(all).not.toContain(never);
  });

  it("names the modules that run as processes", () => {
    const run = modules.filter((f) => /^if \(isMain\b/m.test(textOf(f)));
    // The context hook hands this one's path to ts-hook.mjs, which calls it.
    expect([...run, "loops/fleet/tender-wake.ts"].sort()).toEqual([...seal.entries].sort());
  });

  it("refuses an import of another area or an unlisted store module, and one past the door", () => {
    for (const [to, context] of [
      ["loops/sessions/sessions.ts", "sessions"],
      ["loops/review/door.ts", "review"],
      ["loops/dispatch/keep-alive.ts", "dispatch"],
      ["loops/landing/releases.ts", "landing"],
      ["backlog/door.ts", "backlog"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing("loops/fleet/peers.ts", "fleet", to, context), to).toHaveLength(1);
    for (const [to, context] of [
      ["loops/config/config.ts", "config"],
      ["loops/providers/door.ts", "providers"],
      ["loops/store/private-store-read.ts", "store"],
    ])
      expect(importing("loops/fleet/peers.ts", "fleet", to, context), to).toEqual([]);
    for (const past of ["home", "peers"])
      expect(importing("loops/review/x.ts", "review", `loops/fleet/${past}.ts`, "fleet")).toHaveLength(1);
    expect(importing("loops/review/x.ts", "review", seal.door, "fleet")).toEqual([]);
  });

  it("lets nothing in or out past the door: no module still leaving, entering or temporary", () => {
    expect([seal.leaving, seal.entering, seal.temporary]).toEqual([{}, {}, {}]);
    const past = code.flatMap((f) =>
      contextOf(map, f) === "fleet" || contextOf(map, f) === "test-support"
        ? []
        : [...textOf(f).matchAll(/(?:from|import\()\s*"(\.[^"]+)"/g)]
            .map(([, spec]) => relative(ROOT, resolve(ROOT, dirname(f), spec)))
            .filter((to) => modules.includes(to) && to !== seal.door)
            .map((to) => `${f} -> ${to}`),
    );
    expect(past).toEqual([]);
  });

  it("finds another area's module and a claim's reader, and not the plain words", () => {
    expect(neverWords('import { recordLive } from "../sessions/sessions.ts"')).toEqual([
      "sessions/sessions.ts",
      "recordLive",
    ]);
    expect(neverWords("fleet-claims.ts parseClaims")).toEqual(["fleet-claims", "parseClaims"]);
    expect(neverWords('join(loops, ".dispatch.lock"), ".stay-down.json"')).toEqual([
      ".dispatch.lock",
      ".stay-down.json",
    ]);
    expect(neverWords('join(loops, ".watchdog.log")')).toEqual([]);
    expect(neverWords("claims a home; an ask's answer; the heartbeat write of a digest")).toEqual([]);
  });

  it("is kept by every module: none names what fleet must never know, but where the seal says it is leaving", () => {
    const found = modules.flatMap((f) => {
      const gone = leavingWords(f);
      return neverWords(textOf(f)).flatMap((w) => (gone.has(w) ? [] : [`${f}: ${w}`]));
    });
    expect(modules).toContain("loops/fleet/home.ts");
    expect(modules).not.toContain("loops/commands/fleet-front.ts");
    expect(found).toEqual([]);
  });

  it("has a folder with no other area's module", () => {
    const here = code.filter((f) => f.startsWith("loops/fleet/"));
    expect(here).toContain("loops/fleet/home.ts");
    expect(here.filter((f) => !modules.includes(f))).toEqual([]);
  });

  it("has machine modules that name nothing of another area's, the seal's leaving modules included", () => {
    for (const name of ["fleet-machine", "machine-show", "ready"]) {
      expect(modules).toContain(`loops/fleet/${name}.ts`);
      expect(neverWords(textOf(`loops/fleet/${name}.ts`)), name).toEqual([]);
    }
  });

  it("alone builds its files' names", () => {
    expect(
      ['"homes.json"', "`${name}.machine.json`", '"state-tender.lock"'].every((t) => FILE_NAME.test(t)),
    ).toBe(true);
    expect(FILE_NAME.test("the inbox store's homes.json; take moves one")).toBe(false);
    const words = (/** @type {string} */ f) => textOf(f).replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
    const built = code.filter((f) => contextOf(map, f) !== "test-support" && FILE_NAME.test(words(f)));
    expect(built.filter((f) => !modules.includes(f))).toEqual([]);
    expect(built).toContain("loops/fleet/home.ts");
  });
});
