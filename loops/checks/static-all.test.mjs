// static-all.ts (RISA-3851): the static step runs every script to its end, on a
// throwaway package.json of stub scripts (fictional): two failing and one passing
// all run, both failures print under their names and the exit names both; all
// passing exits 0; the failure digest still reads two failed sections from it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { digest } from "./check-digest.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const SCRIPT = new URL("./static-all.ts", import.meta.url).pathname;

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
});
