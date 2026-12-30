// Sessions against its page (PAGE.md, RISA-5020): the door exports what seal.json lists and no more, it
// loads with require() whatever the config says and never reaches the hub's operations module, its seal
// refuses the areas above, only the listed modules run as a process, and nobody outside builds a path
// to a record or a heartbeat.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenSeals } from "../checks/context-report.ts";
import { contextOf, loadMap } from "../context-map.ts";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, "../..");
/** @type {{ door: string, entries: string[], imports: string[], exports: string[], leaving: Record<string, string>, entering: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));
const map = loadMap(ROOT);
/** The modules of this folder the map gives sessions: the others wait here for their own area's round. */
const modules = readdirSync(HERE)
  .filter((f) => /\.ts$/.test(f) && !/fixture/.test(f))
  .filter((f) => contextOf(map, `loops/sessions/${f}`) === "sessions");
const textOf = (/** @type {string} */ f) => readFileSync(join(HERE, f), "utf8");

/** TEXT without its comment lines, a shell script's too. @param {string} text */
const codeIn = (text) => text.replace(/^\s*(?:\/\/|\*|\/\*|#).*$/gm, "");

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
    { sessions: { ...seal, leaving: {}, entering: {} } },
  );

/** Every module and script of another area, tests and their helpers left out, by its path from the root. */
const outside = ["loops", "backlog", "ci", "release", "bin"]
  .flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1)),
  )
  .filter((f) => /\.(?:ts|mjs|sh)$|^bin\//.test(f) && !/\.test\.mjs$|-fixture\.(?:mjs|ts)$/.test(f))
  .filter((f) => !f.includes("node_modules") && !f.startsWith("loops/test-support/"))
  .filter((f) => contextOf(map, f) !== "sessions");

describe("sessions' page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    expect(Object.keys(door).sort()).toEqual([...seal.exports].sort());
  });

  it("has a door that loads with require(), with a missing or a broken config too", () => {
    const load = `const d = require("node:module").createRequire(${JSON.stringify(join(HERE, "x.cjs"))})("./door.ts"); console.log(Object.keys(d).length)`;
    const broken = join(testTempDir("sessions-door-"), "risa.json");
    writeFileSync(broken, "{ not json");
    for (const config of [join(testTempDir("sessions-door-"), "none.json"), broken]) {
      const r = runGroup(process.execPath, ["-e", load], {
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: config, NODE_OPTIONS: "" },
      });
      expect(r.stdout.trim(), r.stderr).toBe(String(seal.exports.length));
    }
  });

  it("loads each module it keeps for a call with require() too: none has a top-level await", () => {
    const kept = Array.from(textOf("door.ts").matchAll(/require\("(\.\/[^"]+)"\)/g), (m) => m[1]);
    expect(kept.length).toBeGreaterThan(0);
    const load = `const r = require("node:module").createRequire(${JSON.stringify(join(HERE, "x.cjs"))}); for (const f of ${JSON.stringify(kept)}) r(f)`;
    const r = runGroup(process.execPath, ["-e", load], {
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    expect(r.status, r.stderr).toBe(0);
  });

  it("never reaches the module that serves the hub, and loads what reaches the hub only on a call", () => {
    const all = Array.from(loadedModules(join(HERE, "door.ts"), HERE));
    const atOnce = Array.from(loadedModules(join(HERE, "door.ts")));
    expect(all).not.toContain(resolve(HERE, "../store/hub-ops.ts"));
    for (const f of [
      "request-store",
      "bye",
      "session-end",
      "agent-job",
      "prompt-facts",
      "release-cycle",
      "open-choice",
    ]) {
      expect(all).toContain(join(HERE, `${f}.ts`));
      expect(atOnce).not.toContain(join(HERE, `${f}.ts`));
    }
    expect(atOnce.filter((f) => /\/(?:dispatch|planning|backlog|jobs)\//.test(f))).toEqual([]);
  });

  it("has no module that runs as a process but the listed ones", () => {
    const run = modules.filter((f) => /\bisMain\(|^await /m.test(textOf(f)));
    expect(run.map((f) => `loops/sessions/${f}`).sort()).toEqual([...seal.entries].sort());
  });

  it("has shell scripts that start no program of an area above but the listed ones", () => {
    const above = /\$bin\/((?!sessions\/|shared\/|roles\/)[\w-]+(?:\/[\w-]+)*\.(?:sh|ts|mjs))/g;
    const started = readdirSync(HERE)
      .filter((f) => f.endsWith(".sh"))
      .flatMap((f) => Array.from(codeIn(textOf(f)).matchAll(above), (m) => `${f}: ${m[1]}`));
    expect([...new Set(started)].sort()).toEqual([
      "end-session.sh: commands/end-front.ts",
      "end-session.sh: commands/message-pickup.ts",
      "open-session.sh: commands/open-front.ts",
      "rotate-into.sh: commands/cli.ts",
      "rotate-into.sh: commands/rotate-front.ts",
      "rotate-into.sh: commands/session-front.ts",
      "rotate-into.sh: commands/slice-front.ts",
      "rotate-into.sh: prompt.sh",
      "rotate-into.sh: store/brief-home.ts",
      "rotate.sh: commands/close-verdict.ts",
      "rotate.sh: commands/new.sh",
      "rotate.sh: commands/rm.sh",
      "rotate.sh: commands/rotate-front.ts",
      "rotate.sh: commands/slice-front.ts",
      "rotate.sh: commands/stack-lib.sh",
      "session.sh: commands/cost-front.ts",
      "session.sh: planning/builder-topic.ts",
    ]);
  });

  it("refuses an import of an area above, and one past the door", () => {
    for (const [to, context] of [
      ["loops/dispatch/keep-alive.ts", "dispatch"],
      ["loops/commands/here.ts", "commands"],
      ["loops/landing/landed.ts", "landing"],
      ["loops/scheduling/account-choice.ts", "scheduling"],
      ["loops/cost/metrics.ts", "cost"],
      ["loops/testing/door.ts", "testing"],
      ["loops/review/door.ts", "review"],
      ["loops/planning/door.ts", "planning"],
      ["loops/store/hub-ops.ts", "store"],
    ])
      expect(importing("loops/sessions/record.ts", "sessions", to, context), to).toHaveLength(1);
    const past = "loops/sessions/record.ts";
    expect(importing("loops/dispatch/x.ts", "dispatch", past, "sessions")).toHaveLength(1);
    expect(importing("loops/dispatch/x.ts", "dispatch", seal.door, "sessions")).toEqual([]);
  });

  it("alone reads the process table for a session, its waits and its environment", () => {
    const code = (/** @type {string} */ f) => codeIn(readFileSync(join(ROOT, f), "utf8"));
    const names = /\bfunction (?:processCwds|waitsUnder|scanSessions|envOf)\b/;
    // tidy's processCwds parses an lsof already run, for a worktree's processes, no session's.
    expect(outside.filter((f) => names.test(code(f)))).toEqual(["loops/commands/tidy-sources-work.ts"]);
    for (const f of ["ask-facts", "message-facts", "pickup-facts", "workers"])
      expect(code(`loops/commands/${f}.ts`), f).not.toMatch(/\bprocessTable\b|\bpassProbe\b|\brecordLive\b/);
  });

  it("alone builds a path to a record or a heartbeat, but the listed files", () => {
    // The folder as a whole word: a string's or a path's part, never a field (`facts.sessions`).
    const FOLDER = /["'`/]\.(?:sessions|heartbeat)\b/;
    const code = (/** @type {string} */ f) => codeIn(readFileSync(join(ROOT, f), "utf8"));
    expect(outside.filter((f) => FOLDER.test(code(f))).sort()).toEqual([
      // The front door's defaults, handed on as RISA_SESSIONS_DIR.
      "loops/commands/arms.ts",
      "loops/commands/hotfix-arm.ts",
      // Tells another checkout by its folder.
      "loops/commands/launch.ts",
      // The scripts that set RISA_SESSIONS_DIR.
      "loops/commands/ls.sh",
      "loops/commands/rm.sh",
      "loops/commands/routes.ts",
      // The inbox keeper's folder, in its own checkout.
      "loops/commands/start-arms.ts",
      // Only Node's own modules, to stay light (RISA-4173).
      "loops/dispatch/lock-holder.ts",
      // A base that may not import sessions.
      "loops/messaging/wait-stop.ts",
      "loops/messaging/watch-start.ts",
    ]);
  });

  it("names no file of the dispatcher's or the backlog's, and no git ref but a sign-off's own branch", () => {
    const named = /["'`/](?:\.dispatch|\.wave-go|backlog\.md)\b|\brefs\/(?:heads|remotes|tags)\b/;
    expect(modules.filter((f) => named.test(codeIn(textOf(f))))).toEqual(["bye.ts"]);
    expect(codeIn(textOf("bye.ts"))).not.toMatch(/["'`/](?:\.dispatch|\.wave-go|backlog\.md)\b/);
  });

  it("leaves a program's own flags to its adapter", () => {
    for (const f of modules) {
      const code = codeIn(textOf(f));
      expect(code, f).not.toMatch(/--(?:permission-mode|remote-control|tools)\b/);
      // `--model` is a risa command's own option in these; `--model-by` is session.sh's, and a line that names
      // `risa rotate … --model` for the user isn't a program's.
      const own = [
        "agent-job.ts",
        "request-store.ts",
        "request-text.ts",
        "rotate-facts.ts",
        "session-command.ts",
      ];
      if (!own.includes(f))
        expect(code.replace(/rotate [^`\n]*--model\b/g, ""), f).not.toMatch(/--model\b(?!-by)/);
    }
  });
});
