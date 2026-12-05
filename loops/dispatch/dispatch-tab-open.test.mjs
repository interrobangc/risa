// A hung tab host (RISA-2142): tab opens that time out on consecutive ticks mark the host hung
// and tell the user once (tick-steps.ts tabHold); a rotation's opener runs under the
// dispatcher's limit (run.ts --tab, rotate.sh); a waiting fix topic holds back no row
// (passOverFixes). On temp paths and a stub opener only.
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pick } from "../dispatch-pick.mjs";
import { listNotices } from "../notices.mjs";
import { testTempDir, runGroup } from "../test-temp.mjs";
import { TAB_PROBE_EVERY_MS, passOverFixes, tabHold } from "./tick-steps.ts";

const HERE = new URL(".", import.meta.url).pathname;
const NOW = Date.parse("2026-12-04T09:00:00Z");
const TIMED_OUT = { ok: false, code: null, out: "", err: "timed out after 120s (killed)", timedOut: true };
const OPENED = { ok: true, code: 0, out: "Opened a tab", err: "", timedOut: false };

const pathsIn = (dir) => ({
  state: join(dir, ".dispatch.json"),
  tabsHung: join(dir, ".tabs-hung"),
  notices: join(dir, ".notices"),
});

/** One tick: each open it tries runs (gets RESULT) unless the hold holds it; returns how many ran. */
const tickOpens = (p, now, tries, result) => {
  const tabs = tabHold(p, { now });
  let ran = 0;
  for (let i = 0; i < tries; i++) {
    if (tabs.held()) continue;
    ran++;
    tabs.saw(result);
  }
  tabs.finish(() => {});
  return ran;
};

describe("tabHold", () => {
  it("marks the host hung after two ticks of timed-out opens, tells once, holds opens, and a probe clears it", () => {
    const p = pathsIn(testTempDir("tab-hold-"));
    expect(tickOpens(p, NOW, 1, TIMED_OUT)).toBe(1);
    expect(existsSync(p.tabsHung)).toBe(false);
    // Another session's open on the next tick: the streak spans sessions.
    expect(tickOpens(p, NOW + 60_000, 1, TIMED_OUT)).toBe(1);
    expect(existsSync(p.tabsHung)).toBe(true);
    expect(listNotices(p.notices, { now: NOW + 60_000 })).toHaveLength(1);
    // The third tick: nothing opens, no second notice.
    expect(tickOpens(p, NOW + 120_000, 3, TIMED_OUT)).toBe(0);
    expect(listNotices(p.notices, { now: NOW + 120_000 })).toHaveLength(1);
    // The probe, once due: one open runs; it opens a tab and the mark goes.
    expect(tickOpens(p, NOW + 60_000 + TAB_PROBE_EVERY_MS, 3, OPENED)).toBe(1);
    expect(existsSync(p.tabsHung)).toBe(false);
    expect(tickOpens(p, NOW + 120_000 + TAB_PROBE_EVERY_MS, 2, OPENED)).toBe(2);
  });

  it("counts no streak across a tick whose open succeeded", () => {
    const p = pathsIn(testTempDir("tab-hold-"));
    tickOpens(p, NOW, 1, TIMED_OUT);
    tickOpens(p, NOW + 60_000, 1, OPENED);
    tickOpens(p, NOW + 120_000, 1, TIMED_OUT);
    expect(existsSync(p.tabsHung)).toBe(false);
  });
});

describe("run.ts --tab (the rotation's opener)", () => {
  it("gives up on an opener hung past the dispatcher's limit, with a line saying so", () => {
    const dir = testTempDir("tab-cli-");
    const opener = join(dir, "open-session.sh");
    writeFileSync(opener, "#!/usr/bin/env bash\nsleep 60\n");
    chmodSync(opener, 0o755);
    const started = Date.now();
    const r = runGroup(process.execPath, [join(HERE, "run.ts"), "--tab", "--", opener, "--background"], {
      encoding: "utf8",
      env: { ...process.env, RISA_DISPATCH_RUN_SECS: "1" },
      limit: 40,
    });
    expect(r.status).toBe(124);
    expect(String(r.stderr).trim()).not.toBe("");
    expect(Date.now() - started).toBeLessThan(30_000);
  });
});

describe("passOverFixes", () => {
  const row = (topic, extra = {}) => ({
    topic,
    flags: [],
    after: [],
    hot: [],
    state: "planned",
    waiting: 1,
    ...extra,
  });
  const facts = {
    now: NOW,
    rows: [row("fixes-nit", { flags: ["standing"], waiting: 4 }), row("ddd-router")],
    worktrees: [],
    sessions: [],
  };

  it("with the host hung, a fix topic waiting on a tab doesn't stop the next startable row", () => {
    const first = pick(facts);
    expect(first).toMatchObject({ action: "start", topic: "fixes-nit" });
    const c = passOverFixes(first, facts, { pick, needsTab: () => true, why: "hung" });
    expect(c).toMatchObject({ action: "start", topic: "ddd-router" });
    // A fix topic that would start headless needs no tab: it keeps its turn.
    expect(passOverFixes(first, facts, { pick, needsTab: () => false, why: "hung" }).topic).toBe("fixes-nit");
  });
});
