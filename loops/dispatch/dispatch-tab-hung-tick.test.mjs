// A hung tab host at the tick (RISA-2142): dispatch.mjs on dispatch-fixture.mjs's throwaway
// repo, the hung marker (.loops/.tabs-hung) written directly, and an opener stub whose output a
// test sets. A due probe lets a standing fix topic start (its tab open the probe), and a dead
// headless record's reopen runs outside the tab hold. The hold's own steps are
// dispatch-tab-open.test.mjs's. Nothing opens a tab.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  T0,
  calls,
  deadRecord,
  loops,
  ok,
  openCalls,
  scripts,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { TAB_PROBE_EVERY_MS } from "./tick-steps.ts";

useDispatchRepo();

// The opener: records its arguments and prints STUB_OPEN_OUT (none: a tab opened).
const OPEN_SH = `#!/usr/bin/env bash
printf '%s\\x1f' "$@" >> "$STUB_STATE/open.calls"; echo >> "$STUB_STATE/open.calls"
echo "\${STUB_OPEN_OUT:-Opened in a new background iTerm2 tab.}"
`;
beforeAll(() => {
  writeFileSync(scripts("sessions/open-session.sh"), OPEN_SH);
  chmodSync(scripts("sessions/open-session.sh"), 0o755);
});

const NOW = T0 * 1000;
const hungFile = () => join(loops, ".tabs-hung");
/** The host marked hung AGO ms before the tick's clock. */
const markHung = (ago) => writeFileSync(hungFile(), `${JSON.stringify({ hungAt: NOW - ago })}\n`);
const marker = () => (existsSync(hungFile()) ? JSON.parse(readFileSync(hungFile(), "utf8")) : null);

describe("a standing fix topic while the host is hung", () => {
  const rows = () =>
    setRows([
      { topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 },
      { topic: "ddd-b", state: "planned" },
    ]);
  const tickEnv = { RISA_FIXES_MIN: "1", STUB_NEW_MAKE: "1" };

  it("with no probe due, starts headless (every kind runs headless); only a tab fallback waits", () => {
    rows();
    markHung(60_000);
    const out = ok(undefined, tickEnv);
    expect(out).toContain("start fixes-a");
    expect(out).not.toContain("fixes-a: waits: iTerm looks hung");
    expect(calls("new")).toContain("prd fixes-a");
    // The fixture has no prompt.sh: the headless launch fails, and its tab fallback waits.
    expect(out).toMatch(/prd-fixes-a: headless launch failed .*tab opens wait: iTerm looks hung/);
    expect(openCalls()).toEqual([]);
    expect(marker()).toMatchObject({ hungAt: NOW - 60_000 });
  });

  it("with a probe due, starts: its tab open is the probe, and the tab opening clears the mark", () => {
    rows();
    markHung(TAB_PROBE_EVERY_MS + 60_000);
    const out = ok(undefined, tickEnv);
    expect(out).toContain("start fixes-a");
    expect(out).not.toContain("fixes-a: waits");
    expect(calls("new")).toEqual(["prd fixes-a"]);
    expect(openCalls()).toHaveLength(1);
    expect(out).toContain("the hung mark is cleared");
    expect(marker()).toBeNull();
  });
});

describe("a dead session's reopen while the host is hung with no probe due", () => {
  const dying = (extra = {}) => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { kind: "prd", topic: "a", ...extra });
    setRows([{ topic: "a", state: "running" }]);
    markHung(60_000);
  };

  it("a tab session's reopen waits on the hold", () => {
    dying();
    const out = ok();
    expect(out).toContain("reopen prd-a");
    expect(openCalls()).toEqual([]);
    expect(marker()).toMatchObject({ hungAt: NOW - 60_000 });
  });

  it("a headless record's reopen runs; coming back headless leaves the mark", () => {
    dying({ headless: true });
    const out = ok(undefined, { STUB_OPEN_OUT: "Reopened prd-a headless (resuming its session)." });
    expect(out).toContain("reopen prd-a");
    expect(openCalls()).toEqual([["a", "--background"]]);
    expect(out).not.toContain("hung mark is cleared");
    expect(marker()).toEqual({ hungAt: NOW - 60_000 });
  });

  it("a headless record's reopen that fell back to a tab counts as the tab open: the mark goes", () => {
    dying({ headless: true });
    const out = ok(undefined, {
      STUB_OPEN_OUT: "headless reopen failed (Workspace not trusted); opened in a tab",
    });
    expect(openCalls()).toEqual([["a", "--background"]]);
    expect(out).toContain("the hung mark is cleared");
    expect(marker()).toBeNull();
  });
});
