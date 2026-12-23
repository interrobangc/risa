// static-all.ts (RISA-3851): the static step runs every script to its end, on a
// throwaway package.json of stub scripts (fictional): two failing and one passing
// all run, both failures print under their names and the exit names both; all
// passing exits 0; the failure digest still reads two failed sections from it.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLog } from "../testing/check-times.ts";
import { digest } from "./check-digest.ts";
import { STATIC_SCRIPTS, entriesChanged, scopedSteps } from "./static-all.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const SCRIPT = new URL("./static-all.ts", import.meta.url).pathname;
const ROOT = new URL("../..", import.meta.url).pathname;
const CHECK_RUN = new URL("../check-run.sh", import.meta.url).pathname;

// A stub script: a file printing LINES and exiting CODE, written into DIR.
const say = (lines, code) => (dir, name) => {
  writeFileSync(
    join(dir, `${name}.mjs`),
    `console.log(${JSON.stringify(lines.join("\n"))});process.exit(${code});`,
  );
  return `node ${name}.mjs`;
};

// An ESLint stylish problem and a tsc error, each from its own stub script.
const LINT = [
  "/work/loops/orchard.mjs",
  "  3:7  error  'pear' is assigned a value but never used  no-unused-vars",
];
const TSC = ["loops/grove.ts(4,9): error TS7006: Parameter 'plum' implicitly has an 'any' type."];

function staticRun(scripts, names, env = {}) {
  const dir = testTempDir("static-all-");
  const run = Object.fromEntries(Object.entries(scripts).map(([name, stub]) => [name, stub(dir, name)]));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", private: true, scripts: run }));
  const r = runGroup(process.execPath, [SCRIPT, ...names], {
    cwd: dir,
    encoding: "utf8",
    limit: 60,
    env: { ...process.env, ...env },
  });
  return { dir, status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("static-all", () => {
  it("runs every script past failures, prints each failure under its name and exits naming both", () => {
    const { dir, status, out } = staticRun(
      {
        lint: say(LINT, 1),
        fine: () => `node -e "require('fs').writeFileSync('ran-fine','')"`,
        typecheck: say(TSC, 2),
      },
      ["lint", "fine", "typecheck"],
    );
    expect(status).not.toBe(0);
    const at = (s) => out.indexOf(s);
    // Each failure's own output sits between its script's name and the next script's.
    expect(at("static: lint")).toBeLessThan(at(LINT[1].trim().slice(0, 10)));
    expect(at(LINT[1].trim().slice(0, 10))).toBeLessThan(at("static: fine"));
    expect(at("static: fine")).toBeLessThan(at("static: typecheck"));
    expect(at("static: typecheck")).toBeLessThan(at("error TS7006"));
    expect(out).toMatch(/static failed: lint, typecheck/);
    expect(existsSync(join(dir, "ran-fine"))).toBe(true);

    // The digest reads both failed sections from the one run.
    const lines = digest({ output: out, step: "static", exit: status, logPath: "/work/.check-last.log" });
    expect(lines).toContain("lint:");
    expect(lines).toContain("typecheck:");
    expect(lines.some((l) => l.includes("orchard.mjs:3 no-unused-vars"))).toBe(true);
    expect(lines.some((l) => l.includes("TS7006"))).toBe(true);
  });

  it("exits 0 when every script passes", () => {
    const ok = say([], 0);
    const { status, out } = staticRun({ a: ok, b: ok }, ["a", "b"]);
    expect(status).toBe(0);
    expect(out).not.toMatch(/failed/);
  });

  it("keeps each script's seconds in the check's state, so a stalled static step names its script (RISA-4217)", () => {
    const ok = say([], 0);
    const state = testTempDir("static-all-state-");
    const { status } = staticRun({ a: ok, b: say([], 1) }, ["a", "b"], { RISA_CHECK_STATE: state });
    expect(status).not.toBe(0);
    const kept = readFileSync(join(state, "static-times"), "utf8").trim().split("\n");
    expect(kept.map((l) => l.split(" ")[1])).toEqual(["a", "b"]);
    expect(kept.every((l) => /^\d+ /.test(l))).toBe(true);
  });

  it("leaves each script's seconds in a passing check's log line, the slowest printed (RISA-4504)", () => {
    const dir = testTempDir("static-all-check-");
    const log = join(dir, "check-log");
    const scripts = { "pear:check": "node -e 0", plum: "sleep 1.2" };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", private: true, scripts }));
    const command = [process.execPath, SCRIPT, "pear:check", "plum"];
    const r = runGroup("bash", [CHECK_RUN, "slice", "orchard", "--", ...command], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: { ...process.env, RISA_CHECK_LOG: log, RISA_LOAD_GATE: "off", RISA_CHECK_HEAD: "" },
    });
    expect(r.status).toBe(0);
    const [run] = parseLog(readFileSync(log, "utf8")).runs;
    expect(run.exit).toBe(0);
    expect(run.scriptTimes.map((t) => t.script)).toEqual(["pear:check", "plum"]);
    expect(run.scriptTimes[1].seconds).toBeGreaterThanOrEqual(1);
    expect(r.stdout).toMatch(/slowest scripts: .*plum \d+ s/);
  });

  // A silence limit of 4 s on a fake clock the quiet script itself moves: a second of the
  // clock to each 0.3 s of processor time it uses (Linux's ps counts whole seconds, so the
  // limit's 5 must hold one), or to each 50 ms it only waits.
  it.each([
    ["works", "isn't stopped", { status: 0, exit: 0, breach: "" }],
    ["hangs", "is stopped", { status: 124, exit: 124, breach: "silence" }],
  ])("a quiet script that %s past the silence limit %s (RISA-4471)", (script, _, ended) => {
    const dir = testTempDir("static-all-silence-");
    const [clock, log] = [join(dir, "clock"), join(dir, "check-log")];
    writeFileSync(
      join(dir, "quiet.mjs"),
      `import { renameSync, writeFileSync } from "node:fs";
let t = 2000000000;
const tick = () => (writeFileSync("clock.new", ++t + "\\n"), renameSync("clock.new", "clock"));
const used = () => { const c = process.cpuUsage(); return (c.user + c.system) / 1e6; };
if (process.argv[2] === "hangs") setInterval(tick, 50);
else for (let i = 1; i <= 6; i++) { while (used() < 0.3 * i); tick(); }
`,
    );
    const scripts = { works: "node quiet.mjs works", hangs: "node quiet.mjs hangs" };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", private: true, scripts }));
    writeFileSync(clock, "2000000000\n");
    const r = runGroup("bash", [CHECK_RUN, "slice", script, "--", process.execPath, SCRIPT, script], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: {
        ...process.env,
        RISA_CHECK_LOG: log,
        RISA_LOAD_GATE: "off",
        RISA_CHECK_HEAD: "",
        RISA_CLOCK_FILE: clock,
        RISA_CHECK_SILENCE: "4",
        RISA_CHECK_BUDGET_LOAD: "1",
        RISA_CHECK_POLL: "0.02",
        RISA_CHECK_KILL_GRACE: "0",
      },
    });
    const { exit, breach } = parseLog(readFileSync(log, "utf8")).runs.at(-1);
    expect({ status: r.status, exit, breach }).toEqual(ended);
  });
});

// A slice's quick check scales with its diff (RISA-4447): with RISA_STATIC_CHANGED set,
// on stub scripts (fictional) that each leave a mark naming the files they were given.
describe("static-all scoped to a diff (RISA-4447)", () => {
  const MARK = `const fs=require("fs");fs.writeFileSync("ran-"+process.argv[2].replace(":","_"),process.argv.slice(3).join(" "))`;
  function scoped(changed) {
    const dir = testTempDir("static-all-scoped-");
    writeFileSync(join(dir, "mark.cjs"), MARK);
    const names = [...STATIC_SCRIPTS.map((s) => s.script), "lint:files"];
    const scripts = Object.fromEntries(names.map((n) => [n, `node mark.cjs ${n}`]));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", private: true, scripts }));
    mkdirSync(join(dir, "loops/orchard"), { recursive: true });
    writeFileSync(join(dir, "loops/orchard/grove.test.mjs"), "");
    const r = runGroup(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: { ...process.env, RISA_STATIC_CHANGED: changed, RISA_STATIC_BASE: "" },
    });
    expect(r.status).toBe(0);
    const ran = readdirSync(dir).filter((f) => f.startsWith("ran-"));
    const args = (n) => readFileSync(join(dir, `ran-${n}`), "utf8");
    return { ran: ran.map((f) => f.slice(4).replace("_", ":")).sort(), args };
  }

  it("a one-file test-only diff runs no whole-repo script whose inputs it doesn't touch", () => {
    const { ran, args } = scoped("loops/orchard/grove.test.mjs\n");
    expect(ran).toEqual([
      "format:check",
      "lines:check",
      "lint:files",
      "models:check",
      "providers:check",
      "rules:check",
      "times:missing",
    ]);
    expect(args("lint_files")).toBe("loops/orchard/grove.test.mjs");
    expect(args("format_check")).toBe("loops/orchard/grove.test.mjs");
  });

  it("runs every script whole when the diff touches the checks' config, or names nothing", () => {
    const whole = STATIC_SCRIPTS.map((s) => s.script).sort();
    for (const changed of ["loops/orchard/grove.test.mjs\npackage.json", ""]) {
      const { ran, args } = scoped(changed);
      expect(ran).toEqual(whole);
      expect(args("lint")).toBe("");
    }
  });
});

// RISA-4057: a check judges the commit it names, so files the format step fixed must never pass as committed.
describe("static-all after the format step fixed files", () => {
  it("fails under a check, which has no verdict to give, and passes outside one", () => {
    const dir = testTempDir("static-all-formatted-");
    const scripts = {
      "format:check":
        "node -e \"if (process.env.RISA_CHECK_STATE) fs.writeFileSync(process.env.RISA_CHECK_STATE + '/formatted', 'fig.md')\"",
    };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", private: true, scripts }));
    const run = (/** @type {string} */ state) =>
      runGroup(process.execPath, [SCRIPT, "format:check"], {
        cwd: dir,
        encoding: "utf8",
        limit: 60,
        env: { ...process.env, RISA_CHECK_STATE: state },
      }).status;
    expect([run(dir), run("")]).toEqual([1, 0]);
  });
});

// A change to a check's data or code runs format and lint whole only when their own verdicts
// read it (RISA-4571): a context pair's count ran both over the repo, 300-650 s.
describe("static-all's whole runs (RISA-4571)", () => {
  const steps = (changed, entries = () => null) =>
    Object.fromEntries(
      scopedSteps(changed, STATIC_SCRIPTS, () => true, entries).map((s) => [s.script, s.args ?? "whole"]),
    );
  const LISTS = ["loops/silent-catches.json", "loops/checks/lint-rules.ts"];

  it("keeps format and lint on the changed files past a context pair, every other script whole", () => {
    const changed = ["loops/orchard/grove.ts", "loops/checks/context-pairs.json"];
    const ran = steps(changed);
    expect(Object.keys(ran)).toEqual(STATIC_SCRIPTS.map((s) => s.script));
    expect(ran["format:check"]).toEqual(changed);
    expect(ran.lint).toEqual(["loops/orchard/grove.ts"]);
    expect(ran.contexts).toBe("whole");
  });

  it("runs lint or format whole on a change to what its verdict reads", () => {
    for (const p of ["eslint.config.mjs", "loops/checks/lint-silent-catch.ts", ...LISTS])
      expect(steps([p]).lint).toBe("whole");
    for (const p of [".prettierrc", "loops/checks/format-check.ts"])
      expect(steps([p])["format:check"]).toBe("whole");
  });

  it("lints the file a dropped exception names, unchanged itself", () => {
    const head = "--- a/list\n+++ b/list\n@@ -3 +2,0 @@\n";
    for (const list of LISTS) {
      const named = entriesChanged(
        `${head}-  "loops/orchard/pear.ts": 2,\n-    "loops/orchard/plum.test.mjs",\n`,
      );
      expect(steps([list], () => named).lint).toEqual(
        expect.arrayContaining(["loops/orchard/pear.ts", "loops/orchard/plum.test.mjs"]),
      );
    }
    // A changed line that is no entry, or no change to read: whole.
    expect(entriesChanged(`${head}-  "loops/orchard/pear.ts": 2,\n+const pear = 1;\n`)).toBeNull();
    expect(entriesChanged("")).toBeNull();
  });

  // The real Prettier, ESLint and silent-catch rule, on a throwaway repo whose slice drops an
  // unchanged file's exception, misformats a file and moves a context pair.
  it("each still fails on its own seeded fault, on the files it was narrowed to", () => {
    const dir = testTempDir("static-all-seeded-");
    const write = (path, text) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const git = (...args) => {
      const r = runGroup("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
        limit: 60,
      });
      expect(r.status, r.stderr).toBe(0);
    };
    const scripts = {
      "format:check": `node "${join(ROOT, "loops/checks/format-check.ts")}" --check`,
      lint: "node -e 'process.exit(7)'", // the whole run, which this diff doesn't need
      "lint:files": `node "${join(ROOT, "node_modules/eslint/bin/eslint.js")}" --no-warn-ignored`,
    };
    write("package.json", JSON.stringify({ name: "orchard", private: true, type: "module", scripts }));
    write(
      "eslint.config.mjs",
      `import { readFileSync } from "node:fs";
import { plugin } from ${JSON.stringify(join(ROOT, "loops/checks/lint-silent-catch.ts"))};
const list = JSON.parse(readFileSync("loops/silent-catches.json", "utf8"));
export default [{ plugins: { risa: plugin }, rules: { "risa/silent-catch": ["error", list] } }];
`,
    );
    write("loops/silent-catches.json", '{\n  "loops/pear.mjs": 1,\n  "loops/plum.mjs": 1\n}\n');
    write("loops/checks/context-pairs.json", "{}\n");
    for (const name of ["pear", "plum"]) write(`loops/${name}.mjs`, "try {\n  pick();\n} catch {}\n");
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "init");
    git("checkout", "-qb", "slice");
    write("loops/silent-catches.json", '{\n  "loops/plum.mjs": 1\n}\n');
    write("loops/checks/context-pairs.json", '{ "orchard": 1 }\n');
    write("loops/fig.mjs", "export const fig   = 1\n");
    git("add", ".");
    git("commit", "-qm", "slice");
    const changed = ["loops/silent-catches.json", "loops/checks/context-pairs.json", "loops/fig.mjs"];
    // format:check and lint alone: the other scripts run as they did.
    const run = `import { STATIC_SCRIPTS, runStatic, scopedSteps } from ${JSON.stringify(SCRIPT)};
console.log("failed: " + runStatic(scopedSteps(${JSON.stringify(changed)}, STATIC_SCRIPTS.slice(0, 2))).join(", "));`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", run], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: { ...process.env, RISA_STATIC_BASE: "main" },
    });
    const out = `${r.stdout}${r.stderr}`;
    expect(out).toMatch(/^failed: format:check, lint$/m);
    expect(out).toMatch(/warn.* loops\/fig\.mjs/);
    expect(out).toMatch(/loops\/pear\.mjs\n.*risa\/silent-catch/);
    expect(out).toContain("lint failed (exit 1)");
  });
});
