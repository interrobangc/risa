// ./lib.sh's load_gate_wait trend rule (RISA_LOAD_TREND, RISA-3314): a wait ends once a
// trend window shows the load isn't falling, and keeps waiting while it falls. The load
// comes from RISA_LOAD_FILE (load-gate.mjs's stand-in), rewritten on each poll by the
// wait's own tick; `date` and `sleep` are shell functions on a fake clock, so a 600 s
// wait takes no wall time. A fresh TMPDIR per case: lib.sh caches its config dump there.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const LIB = new URL("./lib.sh", import.meta.url).pathname;

/** Run load_gate_wait with the 5-minute load NEXT(i) on poll i (1-minute: ONE(i)). */
function wait(next, one) {
  const dir = testTempDir("load-trend");
  const file = join(dir, "load");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const script = `
    source "${LIB}"
    clock=1000 i=0
    date() { echo "$clock"; }
    sleep() { clock=$((clock + $1)); }
    load() { echo "$(( ${one("$i")} )) $(( ${next("$i")} )) 1" > "$RISA_LOAD_FILE"; }
    tick() { i=$((i + 1)); load; }
    load
    load_wait_tick=tick load_gate_wait "the check's tests"
    echo "waited=$load_waited gated=$load_gated"
  `;
  const r = runGroup("bash", ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: { ...env, TMPDIR: dir, RISA_LOAD_FILE: file, RISA_LOAD_BUSY: "30" },
  });
  expect(r.status).toBe(0);
  const [, waited, gated] = r.stdout.match(/waited=(\d+) gated=(\S*)/) ?? [];
  return { out: r.stdout, waited: Number(waited), gated };
}

describe("load_gate_wait's trend rule", () => {
  it("ends a wait on a rising load after the trend window, not at RISA_LOAD_WAIT", () => {
    // 5-minute load 48, 58, 68, …; the 1-minute load above it.
    const r = wait(
      (i) => `48 + 10 * ${i}`,
      (i) => `53 + 10 * ${i}`,
    );
    expect(r.gated).toBe("trend");
    expect(r.waited).toBe(150);
    expect(r.out).toContain("isn't falling");
  });

  it("keeps waiting while the load falls", () => {
    // 5-minute load 200, 197, …: still over 30 at 600 s; the 1-minute load under it.
    const r = wait(
      (i) => `200 - 3 * ${i}`,
      (i) => `190 - 3 * ${i}`,
    );
    expect(r.gated).toBe("");
    expect(r.waited).toBe(600);
    expect(r.out).not.toContain("isn't falling");
  });
});
