// Scheduling against its page (PAGE.md, RISA-5063): the door exports what seal.json lists and no more, each
// name on the page, it loads with require() on any config, light, and never reaches the hub's operations
// module, its seal lets in only the listed doors, and no module here spells a session record's folder or the
// dispatcher's files.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { contextOf, loadMap } from "../context-map.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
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

/** The contexts the hub's child may load any module of. */
const HUB_CHILD = "attention config fleet messaging providers queueing shared store usage".split(" ");
/** Those it may load these modules of alone. @type {Record<string, string[]>} */
const HUB_CHILD_ONLY = {
  scheduling: ["loops/scheduling/claim-rules.ts"],
  landing: ["loops/landing/hub-journal.ts", "loops/landing/land-note.ts"],
  review: ["loops/review/hub-skeptics.ts"],
};

/** TEXT without its comment lines. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, "");

/** Every module the map gives scheduling, by its path from the root, tests and their helpers left out. */
const own = readdirSync(join(ROOT, "loops"), { recursive: true, encoding: "utf8" })
  .map((f) => `loops/${f}`)
  .filter((f) => /\.ts$/.test(f) && !/-fixture\.ts$/.test(f) && contextOf(map, f) === "scheduling");

/** Every code file of the repo, by its path from the root, tests and their fixtures left out. */
const codeFiles = () =>
  ["loops", "backlog", "ci", "bin"]
    .flatMap((dir) =>
      readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f}`),
    )
    .filter(
      (f) =>
        /(?:\.(?:ts|mjs|sh)|^bin\/[\w-]+)$/.test(f) &&
        !/\.test\.mjs$|-fixture\.(?:mjs|ts)$|node_modules/.test(f),
    );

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
    { scheduling: { ...seal, leaving: {}, entering: {} } },
  );

/** A session record's folder, or the dispatcher's state file or lock, in a path. */
const SPELLED = /["'`/]\.(?:sessions\b|dispatch\.(?:json|lock)\b)/;

describe("scheduling's page", () => {
  it("lists every name the door exports, and none it doesn't, each on the page", () => {
    expect(Object.keys(door).sort()).toEqual([...seal.exports].sort());
    expect(seal.exports.filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  });

  it("has a door that loads with require(), with a missing and a broken config, and so does what it keeps for a call", () => {
    const cwd = testTempDir("scheduling-door-");
    const broken = join(cwd, "risa.json");
    writeFileSync(broken, "{");
    const kept = Array.from(read(seal.door).matchAll(/=> require\("(\.[^"]+)"\)/g), (m) =>
      resolve(HERE, m[1]),
    );
    expect(kept.length).toBeGreaterThan(0);
    const code = `const d = require(${JSON.stringify(DOOR)}); for (const f of ${JSON.stringify(kept)}) require(f); console.log(d.swapPercent({}))`;
    for (const config of [broken, join(cwd, "none.json")]) {
      const env = childEnv({ RISA_CONFIG: config });
      const r = runGroup(process.execPath, ["-e", code], { cwd, encoding: "utf8", env });
      expect([r.status, r.stdout.trim()], r.stderr).toEqual([0, "99"]);
    }
  });

  it("loads its light modules at once, the rest on a call, and never the one that serves the hub", () => {
    const atOnce = Array.from(loadedModules(DOOR), (f) => f.slice(ROOT.length + 1));
    expect(atOnce.filter((f) => contextOf(map, f) === "scheduling").sort()).toEqual([
      "loops/scheduling/account-choice.ts",
      "loops/scheduling/account-mode.ts",
      "loops/scheduling/caps.ts",
      "loops/scheduling/claim-rules.ts",
      "loops/scheduling/door.ts",
      "loops/scheduling/drain-state.ts",
      "loops/scheduling/ledger.ts",
      "loops/scheduling/load-brake.ts",
      "loops/scheduling/pause-words.ts",
      "loops/scheduling/pick-facts.ts",
      "loops/scheduling/wave-min.ts",
    ]);
    // The urgent routing brings the roles, which nearly doubled the door's load (RISA-5101).
    expect(atOnce.filter((f) => f.startsWith("loops/roles/"))).toEqual([]);
    expect(Array.from(loadedModules(DOOR, HERE))).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
  });

  it("keeps the claims' rules free of every other module", () => {
    expect(Array.from(loadedModules(join(HERE, "claim-rules.ts")))).toEqual([join(HERE, "claim-rules.ts")]);
  });

  // Every hub call starts it, so nothing that runs sessions, topics or the backlog may come in by a door it
  // reads (RISA-5809): what is new here is a choice, never a side effect. Loading less is always fine (RISA-5819).
  it("keeps the hub's child to the contexts whose operations it serves, and what they rest on", () => {
    const loaded = Array.from(loadedModules(resolve(HERE, "../store/hub-ops.ts")), (f) =>
      f.slice(ROOT.length + 1),
    );
    const beyond = loaded.filter((f) => {
      const context = contextOf(map, f) ?? "";
      return HUB_CHILD_ONLY[context] ? !HUB_CHILD_ONLY[context].includes(f) : !HUB_CHILD.includes(context);
    });
    expect(beyond).toEqual([]);
  });

  // What the store's git calls take their limit from, and a path's real place: read by nearly every module,
  // the hub's child among them, so an import of theirs would reach all of it (RISA-5818).
  it("keeps the time limit and the paths free of every other module", () => {
    for (const f of ["deadline.ts", "paths.ts"].map((name) => resolve(HERE, "../shared", name)))
      expect(Array.from(loadedModules(f))).toEqual([f]);
  });

  it("keeps the ledger free of the backlog", () => {
    const loaded = Array.from(loadedModules(join(HERE, "ledger.ts")), (f) => f.slice(ROOT.length + 1));
    expect(loaded).toContain("loops/shared/list-file.ts");
    expect(loaded.filter((f) => !f.startsWith("loops/shared/"))).toEqual(["loops/scheduling/ledger.ts"]);
    expect(read("loops/scheduling/ledger.ts")).not.toMatch(/from "[^"]*backlog\//);
  });

  it("reads the ranks and the budgets without the pick", () => {
    for (const own of ["budgets.ts", "rank-overlay.ts"])
      expect(Array.from(loadedModules(join(HERE, own))), own).not.toContain(join(HERE, "pick.ts"));
  });

  it("says what a drain is, a pause in words, and what a pick reads and answers, without any other module", () => {
    for (const name of ["drain-state.ts", "pause-words.ts", "pick-facts.ts"])
      expect(Array.from(loadedModules(join(HERE, name)))).toEqual([join(HERE, name)]);
  });

  it("counts a slice's slot by its own four files, no other of scheduling's", () => {
    const loaded = Array.from(loadedModules(join(HERE, "slice-budget.ts")), (f) => f.slice(ROOT.length + 1));
    expect(loaded.filter((f) => contextOf(map, f) === "scheduling").sort()).toEqual([
      "loops/scheduling/slice-budget.ts",
      "loops/scheduling/slice-claims.ts",
      "loops/scheduling/slot-facts.ts",
      "loops/scheduling/slot-reading.ts",
    ]);
  });

  it("answers each name it loads on a call", () => {
    expect(door.clearLaneAccounts(null, "harbor", "2026-03-04T12:00:00.000Z")).toEqual([]);
    expect(door.ranksNow({ store: { read: () => null }, env: {} })).toBeNull();
    const facts = /** @type {any} */ ({ rows: [], worktrees: [] });
    expect(door.applyRanks(facts, null, "shelf")).toEqual({ facts, notes: [] });
    const ledger = door.parseLedger(null);
    expect(door.checkCites(ledger, { project: "shelf", why: "a reason", source: "opus" })).toBeUndefined();
    expect(door.checkLanes({ project: "shelf", why: "a reason", source: "opus", lanes: 2 })).toBeUndefined();
    const noRanks = { v: /** @type {const} */ (1), seq: 0, ranks: [] };
    expect(door.closedIn(noRanks, {})).toEqual([]);
    expect(door.decidedForYou(noRanks, ledger, {})).toEqual([]);
    expect(door.budgetsNow({ store: { read: () => null }, env: {} })).toBeNull();
    expect(door.modelBudgets(door.parseBudgets(null))).toEqual([]);
    expect(door.formatQueue([], { now: 0 })).not.toBe("");
    expect(door.mayStartHere({ cap: 1, running: 1 }).ok).toBe(false);
    expect(door.needsOf("")).toEqual([]);
    const usage = { fiveHour: { percent: 98.5, resetsAt: null }, sevenDay: null, known: true };
    const at = { ...door.drainSettings({}), now: 0, staleMs: 1 };
    expect(door.drainDecision(/** @type {any} */ (usage), at).state).toBe("draining");
    expect(door.isIdle({ session: "slice-a-1", stoppedAt: "2026-03-04T12:00:00.000Z" })).toBe(true);
    expect(door.worksIn({ session: "slice-a-1", stoppedAt: null }, "a-1", Date.now())).toBe(true);
    expect(door.isMergedSlice("/none", "no-number")).toEqual({ merged: false, error: null });
    expect(door.sliceQueue({ RISA_SLICE_QUEUE: "/slots" }, "/none")).toBe("/slots");
    const claims = door.claimsNow({ store: { read: () => null } });
    expect(claims).toEqual({ v: 1, claims: [], ownOnly: true });
    expect(door.applyClaims(facts, claims, { project: "shelf", machine: "harbor" }).facts).toEqual(facts);
    expect(door.formatClaims(claims, { now: 0 })).toBe("no claims");
    const picked = door.pick({ rows: [{ topic: "brackets", state: "hold" }] });
    expect(door.formatPick(picked)).toEqual(["nothing: nothing to do", "  brackets: on hold"]);
    expect(door.openQuestions([])).toEqual([]);
    expect(door.accountNameOf(null, { RISA_MACHINE_CONFIG: "" })).toBe("default");
    expect(door.holdLifts({ until: "RISA-9" }, [])).toBeNull();
    const ended = { at: 0, pid: 7, from: null, to: "backup" };
    const gone = { entry: ended, rec: null, slice: null, current: null, paused: false, done: () => null };
    const normal = { state: /** @type {const} */ ("normal"), why: "" };
    expect(door.swapVerdict({ ...gone, drain: normal }).type).toBe("drop");
    const idle = { read: () => ({}), update: () => {}, resumedLine: "", log: () => {} };
    const alone = { ...idle, holder: () => null, lastResume: () => null };
    const nowhere = testTempDir("scheduling-page-");
    const said = door.pauseCommand({
      resume: true,
      caller: null,
      main: "/none",
      at: () => alone,
      // A home with no machine config, so no hub: with this machine's, the pause went to the live one (RISA-5233).
      env: { RISA_CONFIG: FIXTURE_CONFIG, HOME: nowhere, RISA_MACHINE_CONFIG: join(nowhere, "machine.json") },
    });
    expect(said).toMatchObject({ code: 0 });
    expect(door.waitedItems([])).toEqual({});
    expect(door.releaseClaim("/none", "brackets", { env: {}, config: {} })).toEqual({ out: [], err: [] });
  });

  it("has no module that runs as a process but the listed ones", () => {
    const run = own.filter((f) => /\bisMain\(/.test(read(f)));
    expect(run.sort()).toEqual([...seal.entries].sort());
  });

  it("refuses an import of another area, and one past the door", () => {
    const inside = "loops/scheduling/account-choice.ts";
    for (const [to, context] of [
      ["loops/dispatch/land-idle.ts", "dispatch"],
      ["loops/commands/here.ts", "commands"],
      ["loops/landing/releases.ts", "landing"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing(inside, "scheduling", to, context), to).toHaveLength(1);
    expect(importing(inside, "scheduling", "loops/providers/door.ts", "providers")).toEqual([]);
    expect(importing("loops/dispatch/x.ts", "dispatch", inside, "scheduling")).toHaveLength(1);
    expect(importing("loops/dispatch/x.ts", "dispatch", seal.door, "scheduling")).toEqual([]);
  });

  it("is alone in spelling the wave minimum's file and a go's folder", () => {
    const WAVE = /\.wave-(?:min|go)\b/;
    expect(codeIn(read("loops/scheduling/wave-min.ts"))).toMatch(WAVE);
    const others = codeFiles();
    expect(others.length).toBeGreaterThan(100);
    expect(others.filter((f) => WAVE.test(codeIn(read(f))))).toEqual(["loops/scheduling/wave-min.ts"]);
  });

  it("leaves the slots' folder and its claims to one other file, the slice's start", () => {
    const SLOTS = /["'`/]\.(?:slice-queue|claims)\b/;
    expect(SLOTS.test("facts.claims")).toBe(false);
    expect(codeIn(read("loops/scheduling/slice-claims.ts"))).toMatch(SLOTS);
    const others = codeFiles().filter((f) => contextOf(map, f) !== "scheduling");
    expect(others.filter((f) => SLOTS.test(codeIn(read(f))))).toEqual(["loops/commands/new.sh"]);
  });

  it("spells no session record's folder and no file of the dispatcher's", () => {
    for (const line of ['join(main, ".loops", ".sessions")', "`${loops}/.dispatch.json`", '".dispatch.lock"'])
      expect(SPELLED.test(line), line).toBe(true);
    expect(SPELLED.test("facts.sessions")).toBe(false);
    expect(own.filter((f) => SPELLED.test(codeIn(read(f))))).toEqual([]);
  });
});
