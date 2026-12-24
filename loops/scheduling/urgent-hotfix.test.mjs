// Lone urgent routing (urgent-hotfix.ts, RISA-1659): loneUrgent on fixture facts; the pick's
// hotfix action, the urgent hotfixes' lanes and share, and a go's start; then through a tick on
// the dispatcher's throwaway repo (dispatch-fixture.mjs), its front door (commands/cli.ts) stubbed to send a hotfix
// to the stubbed opener, so no tab opens.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { SHARE_WHY } from "./pick-facts.ts";
import { pick } from "./pick.ts";
import {
  calls,
  git,
  env as fixtureEnv,
  logText,
  loops,
  main,
  ok,
  root,
  scripts,
  setRows,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { URGENT_TOPIC } from "./caps.ts";
import { hotfixLanes, loneUrgent, strandedClaims, urgentWaiting } from "./urgent-hotfix.ts";

useDispatchRepo();

const urgentRow = (extra = {}) => ({
  topic: URGENT_TOPIC,
  flags: ["standing"],
  state: "planned",
  waiting: 1,
  ...extra,
});
const triaged = (id) => ({ id, status: "triaged" });
const claimed = (id, hotfix) => ({
  id,
  status: "in-progress",
  notes: `- 2026-12-02 (agent): Hotfix hotfix-${hotfix} opened by agent`,
});
/** Done by the hotfix's checklist (`risa backlog done`) before `risa rm` removes its worktree. */
const doneClaimed = (id, hotfix) => ({ ...claimed(id, hotfix), status: "done" });
const hotfixTree = (name) => ({ name: `hotfix-${name}`, branch: `hotfix/${name}` });
const facts = (extra = {}) => ({ rows: [urgentRow()], urgentItems: [triaged("RISA-5")], ...extra });
const go = { by: "user", why: "a big one", at: "2026-12-02T00:00:00Z" };

describe("loneUrgent", () => {
  it("returns the one waiting urgent item and its hotfix's name", () => {
    expect(loneUrgent(facts())).toEqual({ item: "RISA-5", name: "urgent-5" });
  });

  it("returns null for two waiting, for none, and for an item in progress under a live hotfix", () => {
    expect(loneUrgent(facts({ urgentItems: [triaged("RISA-5"), triaged("RISA-6")] }))).toBeNull();
    expect(loneUrgent(facts({ urgentItems: [] }))).toBeNull();
    const live = facts({ urgentItems: [claimed("RISA-5", "urgent-5")], worktrees: [hotfixTree("urgent-5")] });
    expect(urgentWaiting(live)).toEqual([]);
    expect(loneUrgent(live)).toBeNull();
  });

  it("returns null with an urgent orchestrator running, and with a wave go", () => {
    expect(
      loneUrgent(facts({ worktrees: [{ name: URGENT_TOPIC, branch: `prd/${URGENT_TOPIC}` }] })),
    ).toBeNull();
    expect(loneUrgent(facts({ rows: [urgentRow({ state: "running" })] }))).toBeNull();
    expect(loneUrgent(facts({ waveGo: { [URGENT_TOPIC]: go } }))).toBeNull();
  });

  it("returns a stranded item: in progress, its hotfix's worktree gone", () => {
    expect(loneUrgent(facts({ urgentItems: [claimed("RISA-5", "urgent-5")] }))).toEqual({
      item: "RISA-5",
      name: "urgent-5",
    });
  });

  it("with one hotfix live, a new lone item gets its own", () => {
    const f = facts({
      urgentItems: [claimed("RISA-5", "urgent-5"), triaged("RISA-6")],
      worktrees: [hotfixTree("urgent-5"), hotfixTree("other")],
    });
    expect(loneUrgent(f)).toEqual({ item: "RISA-6", name: "urgent-6" });
    expect(hotfixLanes(f)).toEqual(["hotfix-urgent-5"]);
  });

  it("counts only a hotfix whose session opened: a failed open's worktree holds no lane (RISA-1739)", () => {
    // RISA-5's open failed after its worktree was made: unclaimed, it holds no lane.
    const failed = facts({ worktrees: [hotfixTree("urgent-5")] });
    expect(hotfixLanes(failed)).toEqual([]);
    expect(loneUrgent(failed)).toEqual({ item: "RISA-5", name: "urgent-5" });
    // With no items given, every hotfix-urgent-* worktree counts, as before.
    expect(hotfixLanes({ worktrees: [hotfixTree("urgent-5")] })).toEqual(["hotfix-urgent-5"]);
  });

  it("a done item's hotfix keeps its lane until its worktree goes, and never waits (RISA-1746)", () => {
    const done = facts({
      urgentItems: [doneClaimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    });
    expect(hotfixLanes(done)).toEqual(["hotfix-urgent-5"]);
    const unclaimed = { id: "RISA-5", status: "done", notes: "- 2026-12-02 (agent): fixed" };
    expect(hotfixLanes(facts({ urgentItems: [unclaimed], worktrees: [hotfixTree("urgent-5")] }))).toEqual([]);
    const gone = facts({ urgentItems: [doneClaimed("RISA-5", "urgent-5")] });
    expect(hotfixLanes(gone)).toEqual([]);
    for (const f of [done, gone]) {
      expect(urgentWaiting(f)).toEqual([]);
      expect(strandedClaims(f)).toEqual([]);
      expect(loneUrgent(f)).toBeNull();
    }
  });

  it("with no items given, reads the row's waiting ids", () => {
    expect(loneUrgent({ rows: [urgentRow({ waitingIds: ["RISA-7"] })] })).toEqual({
      item: "RISA-7",
      name: "urgent-7",
    });
  });
});

describe("the pick", () => {
  const fixesBug = (waiting) => ({ topic: "fixes-bug", flags: ["standing"], state: "planned", waiting });

  it("routes the lone urgent item to a hotfix, and no non-urgent fixes topic", () => {
    const p = pick(facts({ rows: [fixesBug(1), urgentRow()] }));
    expect(p).toMatchObject({ action: "hotfix", topic: URGENT_TOPIC, item: "RISA-5", name: "urgent-5" });
    expect(p.why).toContain(
      "one urgent item waiting (RISA-5): a hotfix, hotfix-urgent-5, not a one-item wave",
    );
    expect(p.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain("under the wave minimum of 3");
  });

  it("with a go, starts the urgent orchestrator as today", () => {
    const p = pick(facts({ waveGo: { [URGENT_TOPIC]: go } }));
    expect(p).toMatchObject({ action: "start", topic: URGENT_TOPIC });
    expect(p.why).toContain("a wave and not a hotfix on the user's go (a big one)");
  });

  it("an idle urgent row with a stranded claim gets its hotfix", () => {
    const p = pick(
      facts({
        rows: [urgentRow({ state: "idle", waiting: 0 })],
        urgentItems: [claimed("RISA-5", "urgent-5")],
      }),
    );
    expect(p).toMatchObject({ action: "hotfix", item: "RISA-5", name: "urgent-5" });
  });

  it("on the next tick (the item in progress, its hotfix live) starts nothing for the urgent topic", () => {
    const p = pick({
      rows: [urgentRow({ state: "idle", waiting: 0 })],
      urgentItems: [claimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    });
    expect(p.action).toBe("none");
  });

  it("counts a live urgent hotfix as a lane: at the cap, no other start", () => {
    const p = pick({
      rows: [
        { topic: "a", state: "running" },
        { topic: "b", state: "planned", waiting: 1 },
      ],
      worktrees: [hotfixTree("urgent-5")],
      caps: { prds: 2 },
    });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "b")?.why).toBe("no free slot (2 of 2 running)");
  });

  it("at the cap, a failed open's leftover worktree is retried, not counted as its lane (RISA-1739)", () => {
    const p = pick(
      facts({
        rows: [{ topic: "a", state: "running" }, urgentRow()],
        worktrees: [hotfixTree("urgent-5")],
        caps: { prds: 2 },
      }),
    );
    expect(p).toMatchObject({ action: "hotfix", item: "RISA-5", name: "urgent-5" });
  });

  it("an alone topic gives way to a live urgent hotfix (RISA-1741)", () => {
    const p = pick({
      rows: [{ topic: "big", flags: ["alone"], state: "planned", waiting: 1 }],
      worktrees: [hotfixTree("urgent-5")],
      caps: { prds: 4 },
    });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "big")?.why).toBe("runs alone, and hotfix-urgent-5 is running");
  });

  it("at the cap, an alone topic and another fixes topic give way to a done but unremoved hotfix (RISA-1746)", () => {
    const done = {
      urgentItems: [doneClaimed("RISA-5", "urgent-5")],
      worktrees: [hotfixTree("urgent-5")],
    };
    const idle = urgentRow({ state: "idle", waiting: 0 });
    const alone = pick({
      ...done,
      rows: [idle, { topic: "big", flags: ["alone"], state: "planned", waiting: 1 }],
      caps: { prds: 4 },
    });
    expect(alone.action).toBe("none");
    expect(alone.reasons.find((r) => r.topic === "big")?.why).toBe(
      "runs alone, and hotfix-urgent-5 is running",
    );
    const share = pick({ ...done, rows: [idle, fixesBug(5)], caps: { prds: 2 } });
    expect(share.action).toBe("none");
    expect(share.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain(`${SHARE_WHY} 1 of the 1 lane`);
    const full = pick({
      ...done,
      rows: [idle, { topic: "a", state: "running" }, { topic: "b", state: "planned", waiting: 1 }],
      caps: { prds: 2 },
    });
    expect(full.action).toBe("none");
    expect(full.reasons.find((r) => r.topic === "b")?.why).toBe("no free slot (2 of 2 running)");
  });

  it("with an urgent hotfix live, another fixes topic gives way, as to the urgent orchestrator", () => {
    const p = pick({ rows: [fixesBug(5)], worktrees: [hotfixTree("urgent-5")], caps: { prds: 2 } });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "fixes-bug")?.why).toContain(`${SHARE_WHY} 1 of the 1 lane`);
  });
});

describe("through a tick", () => {
  // The front door's hotfix (scripts("commands/cli.ts"), as dispatch-fixture.mjs's pickup stub):
  // recorded, then sent to the stubbed opener (STUB_OPEN_FAIL fails it).
  const CLI_TS = `const { appendFileSync } = process.getBuiltinModule("node:fs");
const { spawnSync } = process.getBuiltinModule("node:child_process");
const { dirname, join } = process.getBuiltinModule("node:path");
const args = process.argv.slice(2);
appendFileSync(process.env.STUB_STATE + "/prd.calls", args.join(" ") + "\\n");
if (args[0] !== "hotfix") process.exit(0);
const open = join(dirname(process.argv[1]), "../sessions/open-session.sh");
const r = spawnSync("bash", [open, "--command", "hotfix " + args.join(" "), "--title", "hotfix-" + args[1]], { stdio: "inherit" });
if (r.status !== 0) {
  console.error("hotfix: hotfix-" + args[1] + "'s session didn't open");
  process.exit(1);
}
`;
  let items;
  const setItems = (list) =>
    writeFileSync(
      items,
      JSON.stringify(list.map((i) => ({ type: "bug", title: "x", prd: URGENT_TOPIC, ...i }))),
    );
  const urgent = () => setRows([urgentRow()]);

  beforeAll(() => {
    writeFileSync(scripts("commands/cli.ts"), CLI_TS);
    items = join(root, "items.json");
  });

  it("opens the lone item's hotfix; a failed open logs and leaves it waiting", () => {
    urgent();
    setItems([triaged("RISA-5")]);
    const extra = { STUB_ITEMS: items };
    expect(ok(undefined, { ...extra, STUB_OPEN_FAIL: "hotfix-urgent-5" })).toContain(
      "hotfix fixes-urgent: one urgent item waiting (RISA-5)",
    );
    expect(logText()).toContain("hotfix-urgent-5 for RISA-5: failed (exit 1)");
    expect(logText()).toContain("RISA-5 is left waiting, a later tick retries");
    ok(undefined, extra);
    expect(calls("prd").filter((c) => c.startsWith("hotfix"))).toEqual([
      "hotfix urgent-5 --item RISA-5 --by agent --open",
      "hotfix urgent-5 --item RISA-5 --by agent --open",
    ]);
    expect(logText()).toMatch(/hotfix-urgent-5 for RISA-5: Reopened in the background\.\n/);
    expect(calls("new")).toEqual([]);
  });

  it("a failed open tells the coordinator's mailbox once over two ticks (RISA-2257)", async () => {
    urgent();
    setItems([triaged("RISA-7")]);
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...fixtureEnv, STUB_ITEMS: items, STUB_OPEN_FAIL: "hotfix-urgent-7" };
    /** @type {string[]} */
    const told = [];
    const cwd = process.cwd();
    const saved = { ...process.env };
    Object.assign(process.env, env);
    process.chdir(main);
    try {
      for (let i = 0; i < 2; i++)
        await tick(pathsOf(main, env), {
          env,
          say: () => {},
          tell: (/** @type {string} */ t) => told.push(t),
        });
    } finally {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    expect(calls("prd").filter((c) => c.startsWith("hotfix urgent-7"))).toHaveLength(2);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("RISA-7");
  });

  it("a go turns the lone item into a start and is spent; the next lone item goes to a hotfix again", () => {
    urgent();
    setItems([triaged("RISA-5")]);
    const extra = { STUB_ITEMS: items };
    expect(ok(["--wave-go", URGENT_TOPIC, "--by", "user", "--why", "a big one"])).toContain(
      "fixes-urgent: one wave for a lone urgent item, not a hotfix, on the user's go (a big one)",
    );
    // commands/new.sh's stand-in makes the worktree the start launches in.
    expect(ok(undefined, { ...extra, STUB_NEW_MAKE: "1" })).toContain(
      "start fixes-urgent: 1 waiting fixes, urgent: goes first",
    );
    expect(calls("new")).toEqual([`prd ${URGENT_TOPIC}`]);
    expect(calls("session")).toHaveLength(1);
    expect(logText()).toContain(
      "fixes-urgent: one urgent item, a wave and not a hotfix on the user's go (a big one); the go is spent",
    );
    expect(existsSync(join(loops, ".wave-go", `${URGENT_TOPIC}.json`))).toBe(false);
    // The wave ends: its worktree and record go, so the next lone item finds no wave running.
    git(main, "worktree", "remove", "--force", join(loops, URGENT_TOPIC));
    rmSync(join(loops, ".sessions", `prd-${URGENT_TOPIC}.json`), { force: true });
    setItems([triaged("RISA-6")]);
    expect(ok(undefined, extra)).toContain("hotfix fixes-urgent: one urgent item waiting (RISA-6)");
    expect(calls("prd")).toContain("hotfix urgent-6 --item RISA-6 --by agent --open");
  });
});
