// Dispatch against its page (PAGE.md, RISA-5075): the door exports what seal.json lists and no more, each
// name on the page; it loads with require() on any config, light, and neither it nor what it loads on a call
// reaches the tick, its steps, the front or the hub's operations; the seal refuses an import past it.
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
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const page = readFileSync(join(HERE, "PAGE.md"), "utf8");
const map = loadMap(ROOT);
const FOLDER = seal.door.replace(/door\.ts$/, "");
const read = (/** @type {string} */ path) => readFileSync(join(ROOT, path), "utf8");

/** What the door never loads, at once or on a call: the tick, its steps, the front, the hub's operations. */
const STEPS = readdirSync(HERE).filter(
  (f) =>
    /^step(-.*)?\.ts$/.test(f) ||
    (f.endsWith(".ts") && /^export (async )?(function|const) \w+Step\b/m.test(read(`${FOLDER}${f}`))),
);
const NEVER = [...STEPS, "tick.ts", "tick-list.ts", "main.ts", "run-loop.ts", "../store/hub-ops.ts"].map(
  (f) => resolve(HERE, f),
);

/** The door's own light modules: what a taker of the door pays for it. One more is said with every taker's new load. */
const LIGHT = [
  ...["code-stamp", "dispatch-tick", "door", "lock", "lock-holder", "names"],
  ...["state-words", "worktrees", "../shared/dispatch-names"],
].map((f) => resolve(HERE, `${f}.ts`));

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
    { dispatch: { ...seal, leaving: {}, entering: {} } },
  );

describe("dispatch's page", () => {
  it("lists every name the door exports, and none it doesn't, each on the page", () => {
    expect(Object.keys(door).sort()).toEqual([...seal.exports].sort());
    expect(seal.exports.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  it("has a door that loads with require(), and all it loads on a call, with a missing and a broken config", () => {
    const cwd = testTempDir("dispatch-door-");
    const broken = join(cwd, "risa.json");
    writeFileSync(broken, "{");
    const onCall = Array.from(read(seal.door).matchAll(/=> require\("(\.[^"]+)"\)/g), (m) =>
      resolve(HERE, m[1]),
    );
    expect(onCall.length).toBeGreaterThan(2);
    // Each name it loads on a call is called for real: require() refuses a module that awaits at its top.
    const code = `const d = require(${JSON.stringify(DOOR)});
      for (const f of ${JSON.stringify(onCall)}) require(f);
      const words = d.tickWords({ env: {}, cwd: ${JSON.stringify(cwd)} });
      console.log(JSON.stringify([d.liveJobs([]), words[0], typeof d.waitStates]))`;
    for (const config of [broken, join(cwd, "none.json")]) {
      const env = childEnv({ RISA_CONFIG: config, RISA_MAIN: cwd });
      const r = runGroup(process.execPath, ["-e", code], { cwd, encoding: "utf8", env });
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, '[[],"--on-lost","function"]']);
    }
  });

  it("loads the follow-ups on a call, and never the tick, its steps, the front or the hub's operations", () => {
    const atOnce = loadedModules(DOOR);
    const all = loadedModules(DOOR, HERE);
    for (const f of [
      "dispatcher-here.ts",
      "dispatcher-service.ts",
      "gather-here.ts",
      "live-work.ts",
      "log.ts",
      "marks.ts",
      "resume-line.ts",
      "tick-jobs.ts",
      "unblock-states.ts",
    ]) {
      expect(all.has(join(HERE, f)), f).toBe(true);
      expect(atOnce.has(join(HERE, f)), f).toBe(false);
    }
    expect(STEPS).toContain("step-stuck.ts");
    expect(NEVER.filter((f) => all.has(f))).toEqual([]);
    // At once: its light modules and no other of dispatch's, and nothing of fleet's.
    const own = [...atOnce].filter((f) => f.startsWith(HERE) || f.endsWith("/dispatch-names.ts"));
    expect(own.sort()).toEqual([...LIGHT].sort());
    expect([...atOnce].filter((f) => f.includes("/loops/fleet/"))).toEqual([]);
    // What the dispatcher started with is read as launch-bin.ts loads: never by a reader of the door.
    expect(atOnce.has(join(HERE, "launch-bin.ts"))).toBe(false);
  });

  it("has a state and facts that reach no step", () => {
    for (const f of ["state.ts", "facts.ts"]) {
      const all = loadedModules(join(HERE, f), HERE);
      expect(
        NEVER.slice(0, -1).filter((m) => all.has(m)),
        f,
      ).toEqual([]);
    }
  });

  it("lists every program here", () => {
    const run = readdirSync(HERE).filter(
      // By the map: the slot command is scheduling's, in this folder until its last part.
      (f) =>
        f.endsWith(".ts") &&
        contextOf(map, `${FOLDER}${f}`) === "dispatch" &&
        /\bisMain\(/.test(read(`${FOLDER}${f}`)),
    );
    // The tender and the coordinator's program stay where they were (PAGE.md says why).
    const there = ["loops/sessions/coordinator.ts", "loops/sessions/tend.ts"];
    expect([...run.map((f) => `${FOLDER}${f}`), ...there].sort()).toEqual([...seal.entries].sort());
  });

  it("has a tender and a coordinator's program that name no file of the dispatcher's", () => {
    const sessions = readdirSync(join(ROOT, "loops/sessions"));
    const programs = sessions.filter((f) => /^(tend(-.*)?|coordinator)\.ts$/.test(f));
    expect(programs).toContain("tend-facts.ts");
    expect(programs.filter((f) => read(`loops/sessions/${f}`).includes(".dispatch."))).toEqual([]);
  });

  it("is alone in spelling its files' names, but for the shell, a help text and a refusal's words", () => {
    const spelled = /\.dispatch\.(lock|json|log)|\.dispatch-intent|\.watchdog\.json|\.stay-down\.json/;
    const code = (/** @type {string} */ f) =>
      read(f)
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\/?\*|#)/.test(l));
    const files = ["loops", "backlog", "ci", "bin", "release"].flatMap((folder) =>
      readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" }).map((f) => `${folder}/${f}`),
    );
    const others = files.filter(
      (f) =>
        /(\.(ts|mjs|sh)|^bin\/\w+)$/.test(f) &&
        !/\.test\.mjs$|fixture|node_modules|^loops\/test-support\//.test(f) &&
        !f.startsWith(FOLDER),
    );
    expect(others).toContain("loops/sessions/tend-facts.ts");
    expect(others.filter((f) => code(f).some((l) => spelled.test(l))).sort()).toEqual([
      "loops/commands/down.sh", // the stay-down mark, written with no program of this release
      "loops/commands/lander-front.ts", // whether a dispatcher runs here, for the lander: the lock and the state beside the sessions folder
      "loops/commands/recover.sh", // the lock, the log, the stay-down mark and the intent
      "loops/commands/usage.ts", // a help text
      "loops/scheduling/offers.ts", // a refusal's words
      "loops/shared/lib.sh", // the lock, for the shell commands
    ]);
  });

  it("lets no module of the fleet command in or out past a door, nor the store take one", () => {
    const listed = [...Object.keys(seal.leaving), ...Object.keys(seal.entering)];
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((f) => /\/fleet[\w-]*\.ts$/.test(f))).toEqual([]);
    const { allowed } = JSON.parse(readFileSync(join(ROOT, "loops/checks/context-pairs.json"), "utf8"));
    expect(allowed).toHaveProperty(["store -> attention"]);
    expect(allowed).not.toHaveProperty(["store -> commands"]);
  });

  it("refuses an import past another area's door, and one past this", () => {
    const own = `${FOLDER}keep-alive.ts`;
    for (const [to, context] of [
      ["loops/commands/launch.ts", "commands"],
      ["loops/landing/landed.ts", "landing"],
      ["loops/scheduling/claims.ts", "scheduling"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing(own, "dispatch", to, context), to).toHaveLength(1);
    expect(importing(own, "dispatch", "loops/landing/door.ts", "landing")).toEqual([]);
    expect(importing("loops/commands/x.ts", "commands", own, "dispatch")).toHaveLength(1);
    expect(importing("loops/commands/x.ts", "commands", seal.door, "dispatch")).toEqual([]);
  });
});
