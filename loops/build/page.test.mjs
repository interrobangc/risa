// Build against its page (PAGE.md, RISA-5043): the door exports what seal.json lists and no more, it loads
// with require() on any config, light, and never reaches the hub's operations module, its seal lets in only
// the listed doors, and nobody else spells a hand-off's path, the watch's folder or a slice's record name
// but the listed.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
const map = loadMap(ROOT);
const read = (/** @type {string} */ path) => readFileSync(join(ROOT, path), "utf8");

/** TEXT without its comment lines. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, "");

/** Every module and script by its path from the root, tests and their helpers left out. */
const files = ["loops", "backlog", "ci", "release", "bin"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)),
  )
  .filter((f) => /\.(?:ts|mjs|sh)$|^bin\//.test(f) && !/\.test\.mjs$|-fixture\.(?:ts|mjs)$/.test(f))
  .filter((f) => !f.includes("node_modules") && !f.startsWith("loops/test-support/"));
const own = files.filter((f) => contextOf(map, f) === "build");
const outside = files.filter((f) => contextOf(map, f) !== "build");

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
    { build: { ...seal, leaving: {}, entering: {} } },
  );

/** A hand-off's or the watch's folder in a path, or a slice's record name put together. */
const SPELLED = /["'`/]\.(?:handoffs|watch)(?![\w.-])|["'`]slice-\$/;

/** Who else spells one, and why. */
const SPELLED_ELSEWHERE = {
  "loops/commands/usage.ts": "the help's words",
};

/** A stack slot's folder, or a down mark's, in a path; the shell's `$leases` is the first. */
const MARKS = /["'`/]\.(?:slots|down\.json|stay-down\.json|recover\.lock)(?![\w.-])|\$\{?leases\b/;

/** Who else builds one, and what ends it. */
const MARKS_ELSEWHERE = {
  "loops/commands/down.sh":
    "an argument of recover-lib.ts' words, which a changed word would end: not this topic",
  "loops/commands/ls.sh": "$leases: rewrite-workshop-20-later",
  "loops/commands/recover.sh":
    "an argument of recover-lib.ts' words, which a changed word would end: not this topic",
  "loops/shared/lib.sh": "$leases, which ls.sh walks: rewrite-workshop-20-later",
};

/** The workshop's modules: build's own, and the fronts its scripts call. Each part of rewrite-workshop-20 adds its. */
const WORKSHOP = [
  ...[
    "down-marks",
    "inventory",
    "new-rules",
    "new-start",
    "recover-rules",
    "rm-registry",
    "rm-rules",
    "slice-merged",
    "slot-wait",
    "slots",
    "stack-rules",
    "tidy",
    "tidy-facts",
    "tidy-machine",
    "tidy-rows",
    "tidy-text",
    "tidy-work",
  ].map((f) => `loops/build/${f}.ts`),
  ...["inventory-facts", "recover-lib", "slot-front"].map((f) => `loops/commands/${f}.ts`),
  ...["front", "read", "worktrees"].map((f) => `loops/commands/stack-${f}.ts`),
  ...["first", "front", "wait"].map((f) => `loops/commands/new-${f}.ts`),
  ...["checks", "fate", "first", "read", "registry-step", "steps"].map((f) => `loops/commands/rm-${f}.ts`),
  ...["tidy-acts", "tidy-cli", "tidy-read", "tidy-sources"].map((f) => `loops/commands/${f}.ts`),
  ...["machine", "rows", "work"].map((f) => `loops/commands/tidy-sources-${f}.ts`),
];

/** The lines of each top-level function of TEXT, by name: from its first to the next statement at the margin. @param {string} text */
const functionLines = (text) =>
  text.split(/\n(?=[^\s})])/).flatMap((block) => {
    const name = /^(?:export )?(?:(?:async )?function\*? |const (?=\w+ = [^;]*?=>))(\w+)/.exec(block)?.[1];
    return name ? [{ name, lines: block.trimEnd().split("\n").length }] : [];
  });

describe("build's page", () => {
  it("lists every name the door exports, and none it doesn't, each on the page", () => {
    expect(Object.keys(door).sort()).toEqual([...seal.exports].sort());
    expect(seal.exports.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  it("has a door that loads with require(), with a missing and a broken config", () => {
    const cwd = testTempDir("build-door-");
    const broken = join(cwd, "risa.json");
    writeFileSync(broken, "{");
    const code = `console.log(require(${JSON.stringify(DOOR)}).recordName("shelf", 2))`;
    for (const config of [broken, join(cwd, "none.json")]) {
      const env = childEnv({ RISA_CONFIG: config });
      const r = runGroup(process.execPath, ["-e", code], { cwd, encoding: "utf8", env });
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, "slice-shelf-2"]);
    }
  });

  it("loads one module of its own at once, the rest on a call, and never the one that serves the hub", () => {
    const atOnce = Array.from(loadedModules(DOOR), (f) => f.slice(ROOT.length + 1));
    expect(atOnce.filter((f) => contextOf(map, f) === "build").sort()).toEqual([
      "loops/build/door.ts",
      "loops/build/slice-merged.ts",
    ]);
    // Roles' names come with a hand-off or a slice's name, never with the door alone: a front that asks a rule starts without them.
    expect(atOnce.filter((f) => contextOf(map, f) === "roles")).toEqual([]);
    const loads = read(seal.door).matchAll(/(?:\(require|await import)\("(\.[^"]+)"\)/g);
    const onCall = [...loads].map((m) => resolve(HERE, m[1]));
    expect(onCall).not.toEqual([]);
    for (const f of [DOOR, ...onCall])
      expect(Array.from(loadedModules(f)), f).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
  });

  it("answers each name it loads on a call", async () => {
    const root = testTempDir("build-door-calls-");
    mkdirSync(join(root, ".loops", ".sessions"), { recursive: true });
    runGroup("git", ["init", "-q", root]);
    /** @type {import("./door.ts").WatchSources} */
    const sources = { workers: () => [], liveJobs: () => [], usual: () => null };
    const env = {
      RISA_WATCH_WAKE: "off",
      RISA_SESSIONS_DIR: join(root, ".loops", ".sessions"),
      RISA_RUN_LOG: join(root, "log"),
    };
    expect((await door.reading({ topic: "shelf", env, sources })).workers).toEqual([]);
    expect(await door.nextReading({ topic: "shelf", env, sources, timeout: 0 })).toBeNull();
    expect(await door.readHandoffOut("shelf", "2", env)).toMatchObject({ exit: 1, out: "" });
    expect(await door.markSlice("shelf", ["2", "nudged"], {}, env)).toMatchObject({ exit: 0, err: "" });
    const last = door.lastWatch(door.watchDirOf(join(root, ".loops"), env), "shelf", () => {});
    expect(last.marks).toMatchObject([{ slice: "2" }]);
    expect(await door.headlessPrompt({ prompt: "A shelf.", n: 2 })).toContain(door.handoffMarker(2));
    expect(door.stackDownAtHandoff(root, "shelf", "2")).toEqual({ said: "", failed: false });
    const none = /** @type {any} */ ({});
    // Each refuses what it is asked, with its own module's words, before it reads anything.
    await expect(door.slicePrompt(["shelf"], {}, none)).rejects.toThrow("slice <topic> <n>");
    await expect(door.topicPrompt("plan", [], {}, none)).rejects.toThrow("topic");
  });

  it("has no module that runs as a process but the listed ones", () => {
    const run = own.filter((f) => /\bisMain\(/.test(read(f)));
    expect(run.sort()).toEqual([...seal.entries].sort());
  });

  it("refuses an import of another area, and one past the door", () => {
    const inside = "loops/build/handoff.ts";
    for (const [to, context] of [
      ["loops/dispatch/state.ts", "dispatch"],
      ["loops/commands/workers.ts", "commands"],
      ["loops/cost/metrics.ts", "cost"],
      ["loops/landing/carry.ts", "landing"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing(inside, "build", to, context), to).toHaveLength(1);
    expect(importing(inside, "build", "loops/roles/door.ts", "roles")).toEqual([]);
    // The lander asks landing what a landing did, and keeps its waves through the store's hub modules.
    expect(importing(inside, "build", "loops/landing/door.ts", "landing")).toEqual([]);
    expect(importing(inside, "build", "loops/store/hub-kinds.ts", "store")).toEqual([]);
    expect(importing("loops/dispatch/x.ts", "dispatch", inside, "build")).toHaveLength(1);
    expect(importing("loops/dispatch/x.ts", "dispatch", seal.door, "build")).toEqual([]);
  });

  it("alone spells them, but the listed", () => {
    const found = outside.filter((f) => SPELLED.test(codeIn(read(f)))).sort();
    expect(found).toEqual(Object.keys(SPELLED_ELSEWHERE));
  });

  it("keeps each of the workshop's modules under 600 lines and each function of one under 80", () => {
    const long = `const a = 1;\nfunction big(\n  x: string,\n): void {\n${"  a();\n\n".repeat(50)}}\n\nconst one = () => 1;\n`;
    expect(functionLines(long)).toEqual([
      { name: "big", lines: 104 },
      { name: "one", lines: 1 },
    ]);
    for (const f of WORKSHOP) {
      const text = read(f);
      expect(text.split("\n").length, f).toBeLessThanOrEqual(600);
      expect(
        functionLines(text).filter((fn) => fn.lines > 80),
        f,
      ).toEqual([]);
    }
  });

  it("leaves the slice queue's folder to scheduling: no module of the workshop, and no new.sh, spells it", () => {
    const spelled = /\.slice-queue\b/;
    expect(spelled.test("$loops/.slice-queue")).toBe(true);
    expect([...WORKSHOP, "loops/commands/new.sh"].filter((f) => spelled.test(codeIn(read(f))))).toEqual([]);
  });

  it("alone builds a slot's path and a down mark's, one module each, but the listed", () => {
    const building = (/** @type {string[]} */ some) => some.filter((f) => MARKS.test(codeIn(read(f)))).sort();
    expect(building(outside)).toEqual(Object.keys(MARKS_ELSEWHERE));
    expect(building(own)).toEqual(["loops/build/down-marks.ts", "loops/build/slots.ts"]);
  });

  it("has no caller left of the shell's slot and held functions, which went with their rules", () => {
    const gone =
      /\b(?:lease_slot|leased_by|any_slot|slot_front|slot_busy|lease_free_slot|slice_held|release_slot)\b/;
    expect(gone.test('trap "release_slot" ERR')).toBe(true);
    // A slice's slot, scheduling's, given back by a function of that script's own with the same name.
    const own = ["loops/sessions/rotate-into.sh"];
    expect(files.filter((f) => gone.test(codeIn(read(f)))).sort()).toEqual(own);
    expect(read(own[0])).toMatch(/^release_slot\(\) \{$/m);
  });

  it("spells a hand-off's folder, a slice's record name and a model in one module each", () => {
    const spelling = (/** @type {RegExp} */ named) => own.filter((f) => named.test(codeIn(read(f))));
    expect(spelling(/["'`/]\.handoffs\b/)).toEqual(["loops/build/handoff.ts"]);
    expect(spelling(/["'`]slice-\$\{(?!process)/)).toEqual([]);
    // A session's record is sessions' to read: build hands it on whole, and asks its facts (sessionFacts, hookSession).
    const fields = /(?<![-\w])record\??\.\w|\bRISA_SESSION_(?:NAME|ID|PID)\b/;
    // The lander, as it arrived from dispatch (rewrite-lander-19, a move): its mark and model in a session's
    // record (`lander`, `landerBack`, `model`: existing data); lander-start.ts names the wave's record so, and
    // lander-wake.ts reads who resolves from RISA_SESSION_NAME.
    expect(spelling(fields)).toEqual([
      "loops/build/lander-model.ts",
      "loops/build/lander-start.ts",
      "loops/build/lander-store.ts",
      "loops/build/lander-wake.ts",
    ]);
    // A session's program, folder and launch are sessions' to know, the drain and the dispatcher's files dispatch's.
    // But git's --name-only (case-clash.ts, lander-facts.ts, lander-handlers.ts) and the --model of `risa job agent`,
    // a command's own flag (lander-review.ts, lander-wake.ts).
    expect(spelling(/["'`]--(?:model|bg|name|headless|alone|cli)\b|CLAUDE_CONFIG_DIR|configDir\b/)).toEqual([
      "loops/build/case-clash.ts",
      "loops/build/lander-facts.ts",
      "loops/build/lander-handlers.ts",
      "loops/build/lander-review.ts",
      "loops/build/lander-wake.ts",
    ]);
    expect(spelling(/["'`/](?:session\.sh|headless\.ts|\.drain|\.dispatch)\b/)).toEqual([]);
    // A check's log and a verdict's folder are their own areas'; one module names a first attempt's model.
    expect(spelling(/\.check-times|RISA_CHECK_LOG|["'`/]\.skeptic\b/)).toEqual([]);
    expect(spelling(/["'`](?:sonnet|opus)["'`]/)).toEqual(["loops/build/redo-log.ts"]);
  });
});
