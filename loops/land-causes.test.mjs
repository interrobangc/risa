// Every refusal landing/land.sh logs names its cause (RISA-1663): a static read of landing/land.sh.
// Each die after the first top-level `trap land_log_end EXIT` follows a refuse_cause=
// in its block (back to the previous die or the function's header); a die "$N" helper
// with none of its own takes it at each call site. Dies before the trap (argument
// parsing: no land-end is logged) are not read.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SCRIPT_PARTS } from "./check-plan.ts";
import { CAUSES } from "./landing/phase-result.ts";

const here = dirname(fileURLToPath(import.meta.url));
const landSh = readFileSync(join(here, "landing/land.sh"), "utf8");
/** The causes the landing's phases name, each checked by its type (phase-result.ts). */
const phaseCauses = SCRIPT_PARTS.flatMap(([, parts]) => parts).flatMap((file) =>
  [...readFileSync(join(here, "..", file), "utf8").matchAll(/(?:\bcause: |\brefuse\(\s*)"([\w-]+)"/g)].map(
    (m) => m[1],
  ),
);

const DIE = /(^|[\s;{(|&])die(?=\s|$)/;
const CAUSE = /(?<![\w$])refuse_cause=/;
const EXIT = /(^|[\s;{(|&])exit(?=\s|$)/;
const CLOSE = /^\s*(fi|done|esac|\}|;;)\s*$/;
const HEADER = /^\s*([A-Za-z_]\w*)\(\)\s*\{/;
const code = (line) => (/^\s*#/.test(line) ? "" : line);
const dieAt = (line) => {
  const c = code(line);
  if (/^\s*die\(\)/.test(c)) return -1;
  const m = DIE.exec(c);
  return m ? m.index + m[1].length : -1;
};

// covered(lines, i, at, start) → whether a refuse_cause= comes before the call at line
// i (column at): earlier on its line, or on a line above, back to the previous call
// (callAt: a die, or the helper's call), an exit, a closed block (a cause set inside
// it was another path's), the enclosing function's header or the trap.
function covered(lines, i, at, start, callAt = dieAt) {
  if (CAUSE.test(code(lines[i]).slice(0, at))) return true;
  for (let j = i - 1; j > start; j--) {
    const c = code(lines[j]);
    if (callAt(c) >= 0 || HEADER.test(c) || EXIT.test(c) || CLOSE.test(c)) return false;
    if (CAUSE.test(c)) return true;
  }
  return false;
}

function enclosing(lines, i, start) {
  for (let j = i; j > start; j--) {
    const m = HEADER.exec(code(lines[j]));
    if (m) return m[1];
  }
  return null;
}

// uncaused(text) → the dies after the trap with no cause: [{ line, text }], 1-based.
export function uncaused(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^trap land_log_end EXIT\s*$/.test(l));
  if (start < 0) throw new Error("no top-level `trap land_log_end EXIT`");
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const at = dieAt(lines[i]);
    if (at < 0 || covered(lines, i, at, start)) continue;
    const fn = /^die\s+"\$\d"/.test(lines[i].slice(at)) ? enclosing(lines, i, start) : null;
    if (fn) {
      const call = new RegExp(`(^|[\\s;{(|&])${fn}(?=\\s|$)`);
      const callAt = (l) => {
        const m = HEADER.test(code(l)) ? null : call.exec(code(l));
        return m ? m.index + m[1].length : -1;
      };
      const bare = [];
      lines.forEach((l, k) => {
        const c = k > start ? callAt(l) : -1;
        if (c >= 0 && !covered(lines, k, c, start, (x) => Math.max(callAt(x), dieAt(x)))) bare.push(k);
      });
      for (const k of bare) out.push({ line: k + 1, text: lines[k].trim() });
      continue;
    }
    out.push({ line: i + 1, text: lines[i].trim() });
  }
  return out;
}

// causesSet(text) → every literal cause assigned (a `${refuse_cause:-x}` default too).
export function causesSet(text) {
  const out = [];
  for (const line of text.split("\n")) {
    for (const m of code(line).matchAll(
      /(?<![\w$])refuse_cause=("?)(\$\{refuse_cause:-([\w-]+)\}|[\w-]*)\1/g,
    )) {
      const value = m[3] ?? m[2];
      if (value) out.push(value);
    }
  }
  return out;
}

describe("landing/land.sh's refusal causes", () => {
  it("every die after the EXIT trap follows a refuse_cause=", () => {
    expect(uncaused(landSh)).toEqual([]);
  });

  it("every cause set is in the vocabulary, and none is other", () => {
    const set = [...causesSet(landSh), ...phaseCauses];
    expect(set.length).toBeGreaterThan(20);
    // As the phases move out of land.sh each cause is still named by one or the other; usage
    // is of the vocabulary alone.
    expect(CAUSES.filter((c) => !set.includes(c))).toEqual(["usage"]);
    expect(set.filter((c) => !CAUSES.includes(c))).toEqual([]);
    expect(set).not.toContain("other");
  });

  it("every program land.sh runs as a phase is a part its suites are picked by", () => {
    const run = [...landSh.matchAll(/run_phase "\$land_here\/([\w-]+\.ts)"/g)].map(
      (m) => `loops/landing/${m[1]}`,
    );
    expect(run.length).toBeGreaterThan(0);
    const [, parts] = SCRIPT_PARTS.find(([script]) => script === "loops/landing/land.sh") ?? [];
    expect(run.filter((file) => !parts?.includes(file))).toEqual([]);
  });

  it("fails on a copy with one cause removed, naming the line", () => {
    const inline = landSh.replace(
      `{ refuse_cause=gh; die "gh couldn't name origin's repository"; }`,
      `die "gh couldn't name origin's repository"`,
    );
    expect(inline).not.toBe(landSh);
    const lines = inline.split("\n");
    const at = lines.findIndex((l) => l.includes(`die "gh couldn't name origin's repository"`));
    expect(uncaused(inline)).toEqual([{ line: at + 1, text: lines[at].trim() }]);

    const block = landSh.replace(
      /refuse_cause=tip-moved\n(\s*die "\$branch's tip moved during the gate)/,
      "$1",
    );
    expect(block).not.toBe(landSh);
    expect(uncaused(block).map((f) => f.text)).toEqual([
      `die "$branch's tip moved during the gate: nothing landed"`,
    ]);
  });

  it("a cause before an earlier die doesn't cover a later one", () => {
    const sh = [
      "trap land_log_end EXIT",
      "f() {",
      "  [[ a ]] || { refuse_cause=gh; die one; }",
      "  [[ b ]] || die two",
      "}",
    ];
    expect(uncaused(sh.join("\n"))).toEqual([{ line: 4, text: "[[ b ]] || die two" }]);
  });

  it('a die "$2" helper takes its cause at each call site', () => {
    const sh = [
      "trap land_log_end EXIT",
      "read_it() {",
      '  x=$(cmd) || die "$2"',
      "}",
      "refuse_cause=gh",
      'read_it 1 "gh failed"',
      'read_it 2 "gh failed again"',
    ];
    expect(uncaused(sh.join("\n"))).toEqual([{ line: 7, text: 'read_it 2 "gh failed again"' }]);
  });

  it("reads nothing before the trap, nor comments or die's own definition", () => {
    const sh = [
      '[[ -n $x ]] || die "which PRD?"',
      "die() { exit 1; }",
      "trap land_log_end EXIT",
      "# die here is prose",
    ];
    expect(uncaused(sh.join("\n"))).toEqual([]);
  });
});
