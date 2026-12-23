// A phase's answer (phase-result.ts) and the helper land.sh runs a phase by (run-phase.sh):
// what goes in comes back whole, and anything else is a refusal, never a go.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { CAUSES, phaseText, writePhase } from "./phase-result.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
let dir;
beforeEach(() => {
  dir = testTempDir("phase-result-");
});

/** run_phase on a program of BODY (`out` is its file), then AFTER; the script's result. */
const run = (body, after, options = {}) => {
  const program = join(dir, "phase.mjs");
  writeFileSync(
    program,
    `import { writePhase } from ${JSON.stringify(join(HERE, "phase-result.ts"))};
import { writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--out") + 1];
${body}
`,
  );
  const script = `set -euo pipefail
source "${join(HERE, "../shared/lib.sh")}"
source "${join(HERE, "run-phase.sh")}"
trap 'rc=$?; echo "ended $rc"; exit $rc' EXIT
run_phase "${program}"
${after}
`;
  return runGroup("bash", ["-c", script], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: dir },
    ...options,
  });
};
const SAY = `printf '%s|' "$phase_outcome" "$phase_reason" "$phase_cause" "$phase_exit"; echo; echo "$phase_why"`;
const left = () => readdirSync(dir).filter((f) => f.startsWith("risa-land-phase"));

describe("a phase's answer, read back by run_phase", () => {
  it("a go, a sync with its reason, and a refusal with its cause, why and exit", () => {
    expect(run(`writePhase(out, { outcome: "go" });`, SAY).stdout).toBe("go||||\n\nended 0\n");
    expect(run(`writePhase(out, { outcome: "sync", reason: "a = b" });`, SAY).stdout).toContain(
      "sync|a = b|||",
    );
    const no = run(
      `writePhase(out, { outcome: "refuse", cause: "queue", why: "dev-sync stopped", exit: 1 });`,
      SAY,
    );
    expect(no.stdout).toBe("refuse||queue|1|\ndev-sync stopped\nended 0\n");
    expect(left()).toEqual([]);
  });

  it("a value with newlines, backslashes and quotes comes back whole", () => {
    const value = "one\\two\\n three\n\n$(four) `five` \"six\" = '7'\\\n";
    const file = join(dir, "seen");
    run(
      `writePhase(out, { outcome: "go", values: { to_test: ${JSON.stringify(value)} } });`,
      `printf '%s' "$phase_to_test" > "${file}"`,
    );
    expect(readFileSync(file, "utf8")).toBe(value);
  });

  it.each(["abc=", "=", "a==", ""])("a value ending as %j comes back whole", (value) => {
    const r = run(
      `writePhase(out, { outcome: "go", values: { seen: ${JSON.stringify(value)} } });`,
      `echo "[$phase_seen]"`,
    );
    expect(r.stdout).toContain(`[${value}]\n`);
  });

  it("a phase's values are gone when the next one starts, the causes it knows are not", () => {
    const r = run(
      `if (process.argv.includes("second")) writePhase(out, { outcome: "go" });
else writePhase(out, { outcome: "go", values: { step: "mark" } });`,
      `echo "[$phase_step]"; run_phase "${join(dir, "phase.mjs")}" second; echo "[$phase_step] $phase_outcome \${#phase_causes}"`,
    );
    expect(r.stdout, r.stderr).toMatch(/^\[mark\]\n\[\] go [1-9]\d+\n/);
  });

  it("run_phase knows each cause of the type", () => {
    const known = runGroup("bash", ["-c", `source "${join(HERE, "run-phase.sh")}"; echo $phase_causes`], {
      encoding: "utf8",
    });
    expect(known.stdout.trim().split(" ")).toEqual([...CAUSES]);
  });
});

describe("what isn't an answer is a refusal", () => {
  it.each([
    ["no file, though the program ended well", ""],
    ["no file, the program failing", "process.exit(3);"],
    ["an unknown cause", `writeFileSync(out, "outcome=refuse\\ncause=weather\\nwhy=x\\nexit=1\\n");`],
    ["an unknown outcome", `writeFileSync(out, "outcome=maybe\\n");`],
    ["a refusal that would exit 0", `writeFileSync(out, "outcome=refuse\\ncause=gh\\nwhy=x\\nexit=0\\n");`],
    ["a go from a program that then failed", `writePhase(out, { outcome: "go" }); process.exit(2);`],
  ])("%s", (_, body) => {
    const r = run(body, SAY);
    expect(r.stdout).toMatch(/^refuse\|.*\|\|1\|\nphase\.mjs ended \(exit \d+\) with no answer/);
    expect(left()).toEqual([]);
  });

  it("a program killed while it writes leaves no answer", () => {
    const r = run(
      `writeFileSync(out + ".part", "outcome=go\\n"); process.kill(process.pid, "SIGKILL");`,
      SAY,
    );
    expect(r.stdout).toMatch(/^refuse\|/);
  });

  it("a write that fails leaves neither file, and a value can't take an answer's name", () => {
    expect(() => writePhase(join(dir, "none", "result"), { outcome: "go" })).toThrow();
    expect(() => phaseText({ outcome: "go", values: { cause: "gh" } })).toThrow("can't name a value cause");
    expect(() => phaseText({ outcome: "go", values: { causes: "gh" } })).toThrow("can't name a value causes");
    expect(existsSync(join(dir, "none"))).toBe(false);
  });
});

it("a phase ended by TERM gives 143 and leaves no child", () => {
  const pid = join(dir, "pid");
  const r = run(
    `writeFileSync(${JSON.stringify(pid)}, String(process.pid));
process.kill(process.ppid, "SIGTERM");
setInterval(() => {}, 1000);`,
    "echo went on",
  );
  expect(r.status).toBe(143);
  expect(r.stdout).toBe("ended 143\n");
  expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow("ESRCH");
  expect(left()).toEqual([]);
});

it("a phase ended by TERM while a step of it runs ends that step too, and what it started", () => {
  const pids = join(dir, "pids");
  const r = run(
    `import { spawnSync } from "node:child_process";
spawnSync("bash", ["-c", 'sleep 60 & echo "$$ $!" > "$1"; kill -TERM "$2"; wait', "step", ${JSON.stringify(pids)}, String(process.ppid)]);`,
    "echo went on",
  );
  expect(r.status, r.stderr).toBe(143);
  const under = readFileSync(pids, "utf8").trim().split(" ").map(Number);
  expect(under).toHaveLength(2);
  for (const pid of under) expect(() => process.kill(pid, 0)).toThrow("ESRCH");
  expect(left()).toEqual([]);
});
