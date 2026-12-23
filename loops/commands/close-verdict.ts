// Whether a topic's hand-over goes on, closes it or closes it for a replan, and whether its removal clears
// its hot files (RISA-5020): the dispatcher's rule, asked here by rotate.sh, new.sh and rm.sh and by the
// dispatcher's own steps until scheduling has a home for it. It says, and acts on nothing but the go a
// rotation spends.
//
//   node close-verdict.ts closes <topic> <main> <trunk> <prd branch>
//       a rotation's verdict: exit 1, nothing said, unless prd/<topic> has nothing past its last landing
//       but docs and the registry reads; 4 to close for a replan now (replanClose, the main checkout on
//       TRUNK, the branch merging cleanly), a replan that waits said on a `waits\t<why>` line; else
//       standingClose's: 0 to close, 1 to rotate, 2 when the facts can't be read, with a `why\t<why>` line
//   node close-verdict.ts replan-close <topic>
//       stdin: the registry's `list --json`; exit 0 when the hand-over closes the topic for a replan,
//       3 not; any other code: the check failed
//
// standingClose (RISA-952: fixes-ui idled 4 h holding the one lane with only an item that waited on another
// topic) is the dispatcher's own pick (dispatch/dispatch-pick.ts) on the facts as they'd be with the topic
// closed: nothing waiting; or no start even with a lane free (an After not done, a hot file a running topic
// shares, `hold`); or, with the real caps, fixes-urgent waits (a start, or a lone item's hotfix, RISA-1740)
// or the other fixes topics hold the fixes share (rule 5: the lane cap - 1); or fewer than caps.fixesMin
// waiting (dispatch/wave-min.ts, RISA-1658) and no go (facts.waveGo; the program spends the go it rotates
// on: handOverGo); or, fixes-urgent, one item waiting and no go: the next tick makes it a hotfix (RISA-1659).
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { DEFAULT_CAPS, SHARE_WHY, URGENT_TOPIC, pick, worktreeKind } from "../dispatch/dispatch-pick.ts";
import type { Pick, PickFacts, PickRow } from "../dispatch/dispatch-pick.ts";
import { urgentWaiting } from "../dispatch/urgent-hotfix.ts";
import { goText, spendGo } from "../dispatch/wave-min.ts";
import type { WaveGo } from "../dispatch/wave-min.ts";
import { isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { backlogOn } from "./backlog-child.ts";

/** Whether removing TOPIC's worktree clears its row's hot files: a standing topic that has some, by the registry's ROWS. */
export function clearsHot(rows: { topic: string; flags: string[]; hot?: string[] }[], topic: string) {
  const row = rows.find((r) => r.topic === topic);
  return Boolean(row?.flags.includes("standing") && row.hot?.length);
}

/**
 * Why a standing topic's hand-over closes it rather than opening a fresh session, or null to rotate.
 * Call it only after a landing: no slice in flight, not mid-wave, nothing but docs past the
 * branch's last landing (rotate.sh checks those).
 * @param facts the dispatcher's (dispatch.mjs's gather)
 * @param more `claimed`: the ids of its items in-progress under its prd/ branch;
 *   `paused`: the dispatcher's pause (its state's `paused`), when paused
 */
export function standingClose(
  facts: PickFacts,
  topic: string,
  { claimed = [], paused = null }: { claimed?: string[]; paused?: { why?: string } | null } = {},
): string | null {
  const rows = facts.rows ?? [];
  const row = rows.find((r) => r.topic === topic);
  if (!row?.flags?.includes("standing")) return null;
  // A wave's items are in-progress once claimed (not counted as waiting): until they land, it isn't idle.
  if (claimed.length) return null;
  // Paused, the dispatcher starts nothing: a fresh session would hold the lane idle (RISA-2859).
  if (paused) return `${PAUSED_WHY} (${paused.why || "by hand"})`;
  const waiting = row.waiting ?? 0;
  if (!waiting) return "no waiting items";
  // One urgent item left and no go: a hotfix takes it at the next tick, not a one-item wave.
  if (loneLeft(facts, topic) && !facts.waveGo?.[topic]) return LONE_URGENT_WHY;
  // The facts with this topic closed: its prd/ worktree gone, its row back to what the registry
  // says of a standing topic with no worktree. Sessions are left out (a reopen isn't a start), and
  // so is its own open question (a fresh session would carry it).
  const worktrees = (facts.worktrees ?? []).filter((w) => {
    const k = worktreeKind(w.branch);
    return !(k?.kind === "prd" && k.topic === topic);
  });
  const ours = { ...row, state: row.flags.includes("hold") ? "hold" : "planned" };
  const asks = (facts.asks ?? []).filter((a) => a.topic !== topic);
  const caps = facts.caps ?? {};
  // The landed guard's facts (rule 8; gather's landedTopics): a landed-but-planned row starts in
  // neither pick, as in the dispatcher's own (RISA-1003: left out, the topic closed and restarted).
  const landed = facts.landed ?? {};
  const whyOf = (p: Pick) => p.reasons.find((r) => r.topic === topic)?.why ?? p.why ?? "not started";
  // Alone, with a lane free: what keeps the pick from starting it, whatever else waits. The
  // fixes minimum is left out here (a running lane is no start): the test below weighs it.
  const solo = pick({
    rows: rows.map((r) =>
      r.topic === topic
        ? ours
        : r.state === "planned" || r.state === "to-write" || r.state === "replan"
          ? { ...r, state: "idle" }
          : r,
    ),
    worktrees,
    asks,
    landed,
    caps: { ...caps, prds: Infinity, fixesMin: 0 },
    // Only the urgent topic's own items: another's stranded claim would start first here.
    waveGo: facts.waveGo,
    urgentItems: topic === URGENT_TOPIC ? facts.urgentItems : undefined,
  });
  if (!(solo.action === "start" && solo.topic === topic)) return `nothing it could start: ${whyOf(solo)}`;
  // With the real caps: the urgent topic waiting takes the lane this one frees, and the fixes
  // share (rule 5) closes it when the other fixes topics already hold their lanes.
  const all = pick({
    rows: rows.map((r) => (r.topic === topic ? ours : r)),
    worktrees,
    asks,
    landed,
    caps,
    waveGo: facts.waveGo,
    urgentItems: facts.urgentItems,
  });
  // Its start, or a lone item's hotfix (RISA-1740): either takes the lane.
  if (topic !== URGENT_TOPIC && all.topic === URGENT_TOPIC && all.action === "start")
    return `${URGENT_TOPIC} waits for a lane: it takes this one`;
  if (topic !== URGENT_TOPIC && all.topic === URGENT_TOPIC && all.action === "hotfix")
    return `${URGENT_TOPIC}'s ${all.item} waits for a lane: its hotfix takes this one`;
  const why = whyOf(all);
  if (why.startsWith(SHARE_WHY)) return why;
  // Short of the wave minimum (RISA-1658): no wave below it without a go; the lane goes free.
  return belowWave(facts, topic) && !facts.waveGo?.[topic]
    ? `${cuttableOf(row)} waiting${cuttableOf(row) < waiting ? ` (${waiting - cuttableOf(row)} more a feature)` : ""}, under the wave minimum of ${caps.fixesMin ?? DEFAULT_CAPS.fixesMin}`
    : null;
}

/** standingClose's reason, before the pause's why, when the dispatcher is paused. */
export const PAUSED_WHY = "the dispatcher is paused";

/** standingClose's reason when the urgent topic has one item left. */
export const LONE_URGENT_WHY = "one urgent item left: it goes to a hotfix";

/** Whether TOPIC is the urgent topic with exactly one item waiting. */
export const loneLeft = (facts: PickFacts, topic: string) =>
  topic === URGENT_TOPIC && urgentWaiting(facts).length === 1;

/**
 * The go a hand-over that rotates (standingClose said WHY: null) spends, and the log's words for
 * it, or null: one below the wave minimum (RISA-1658), or the urgent topic's one item, a wave and
 * not a hotfix (RISA-1659).
 */
export function handOverGo(
  facts: PickFacts,
  topic: string,
  why: string | null,
): { go: WaveGo; what: string } | null {
  const go = facts.waveGo?.[topic];
  if (why || !go) return null;
  if (belowWave(facts, topic)) return { go, what: "a wave below the wave minimum" };
  if (loneLeft(facts, topic)) return { go, what: "one urgent item, a wave and not a hotfix" };
  return null;
}

/**
 * Whether TOPIC, a fixes topic other than fixes-urgent, has fewer than the wave minimum waiting.
 */
export function belowWave(facts: PickFacts, topic: string) {
  if (topic === URGENT_TOPIC) return false;
  const row = (facts.rows ?? []).find((r) => r.topic === topic);
  return cuttableOf(row) < (facts.caps?.fixesMin ?? DEFAULT_CAPS.fixesMin);
}

/**
 * A row's waiting items that count toward the wave minimum: less its features, no fix a slice
 * cuts (RISA-2285).
 */
const cuttableOf = (row: PickRow | undefined) =>
  // A redirected topic's waiting items are another's (RISA-4233): a go that starts it is its one wave, spent.
  row?.redirect ? 0 : (row?.waiting ?? 0) - (row?.featureIds?.length ?? 0);

/**
 * Whether TOPIC's hand-over after a landing closes it for a replan: flagged `replan`, not `done` or `hold`.
 * @param rows the registry (`list --json`)
 */
export function replanClose(rows: { topic: string; flags?: string[] }[], topic: string) {
  const flags = rows.find((r) => r.topic === topic)?.flags ?? [];
  return flags.includes("replan") && !flags.includes("done") && !flags.includes("hold");
}

/** The ids of TOPIC's items in-progress under its prd/ branch (`backlog list`); throws when unreadable. */
export function claimedItems(main: string, topic: string) {
  const out = execFileSync(
    "node",
    [
      ...TS_HOOK_ARGS,
      join(import.meta.dirname, "backlog-front.ts"),
      "list",
      "--all",
      "--prd",
      topic,
      "--json",
    ],
    { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const owner = branchKinds().branch("prd", topic);
  return JSON.parse(out)
    .filter((i: { status: string; owner?: string }) => i.status === "in-progress" && i.owner === owner)
    .map((i: { id: string }) => i.id);
}

type Row = { topic: string; flags?: string[] };
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0];

/**
 * standingClose on the dispatcher's facts, read only for a standing topic with no item claimed: exit code
 * 0 (close, WHY says why), 1 (rotate) or 2 (the facts can't be read, WHY says what). A go is spent, and
 * logged with who and why, as handOverGo says.
 */
async function standingRun(
  rows: Row[],
  topic: string,
  main: string,
): Promise<{ code: number; why?: string }> {
  try {
    if (!rows.find((r) => r.topic === topic)?.flags?.includes("standing")) return { code: 1 };
    const claimed = claimedItems(main, topic);
    if (claimed.length) return { code: 1 };
    // Loaded here: the dispatcher imports this module.
    const { gather, pathsOf } = await import("../dispatch.mjs");
    const p = pathsOf(main);
    const { facts } = gather(p);
    const { readState } = await import("../dispatch/state.ts");
    const why = standingClose(facts, topic, { claimed, paused: readState(p.state).paused });
    const spend = handOverGo(facts, topic, why);
    if (spend && spendGo(p.waveGo, topic))
      appendFileSync(
        p.log,
        `${new Date().toISOString().replace(/\.\d+Z$/, "Z")} ${topic}: ${spend.what} on ${goText(spend.go)}; the go is spent\n`,
      );
    return why ? { code: 0, why } : { code: 1 };
  } catch (e) {
    return { code: 2, why: firstLine(e) };
  }
}

const git = (main: string, ...a: string[]) =>
  spawnSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Why a replan close waits (the main checkout not on TRUNK, or BRANCH not merging cleanly), or "". */
function replanWaits(main: string, trunk: string, branch: string) {
  const head = git(main, "symbolic-ref", "--quiet", "--short", "HEAD");
  const on = head.status === 0 ? head.stdout.trim() : "";
  if (on !== trunk) return `the main checkout is on ${on || "a detached HEAD"}, not ${trunk}`;
  if (git(main, "merge-tree", "--write-tree", trunk, branch).status !== 0)
    return `${branch} doesn't merge cleanly into ${trunk}`;
  return "";
}

/** Whether BRANCH has nothing past its last landing in TRUNK but docs. */
async function landed(main: string, topic: string, trunk: string, branch: string) {
  if (git(main, "merge-base", "--is-ancestor", branch, trunk).status === 0) return true;
  const say = console.error; // Quiet below: landing's words on a tail it can't read aren't a rotation's.
  try {
    const { tailOf } = await import("../landing/door.ts");
    console.error = () => {};
    return ["empty", "plan", "docs"].includes(tailOf(main, branch, trunk, topic).kind);
  } catch {
    // fallback: a tail that can't be read is no landing: rotate as usual
    return false;
  } finally {
    console.error = say;
  }
}

/** `closes`: the header's verdict, its lines printed; the exit code. */
async function closesRun(topic: string, main: string, trunk: string, branch: string): Promise<number> {
  if (!(await landed(main, topic, trunk, branch))) return 1;
  // No registry: rotate as usual.
  const list = backlogOn(main, ["prd", "list", "--json"]);
  if (list?.status !== 0) return 1;
  let rows: Row[];
  try {
    rows = JSON.parse(list.stdout);
  } catch (e) {
    console.log(`why\tthe registry didn't read: ${firstLine(e)}`);
    return 2;
  }
  if (replanClose(rows, topic)) {
    const waits = replanWaits(main, trunk, branch);
    if (!waits) return 4;
    console.log(`waits\t${waits}`);
  }
  const verdict = await standingRun(rows, topic, main);
  if (verdict.why) console.log(`why\t${verdict.why.replace(/[\t\n]/g, " ")}`);
  return verdict.code;
}

if (isMain(import.meta.url)) {
  const [cmd, topic = "", main = "", trunk = "", branch = ""] = process.argv.slice(2);
  if (cmd === "closes" && branch) void closesRun(topic, main, trunk, branch).then(process.exit);
  else if (cmd === "replan-close" && topic) {
    let rows: unknown = [];
    try {
      rows = JSON.parse(readFileSync(0, "utf8"));
    } catch (e) {
      console.error(`close-verdict: the registry didn't read, so no close: ${firstLine(e)}`);
    }
    // 3, not 1, for "not": a crash exits 1, and new.sh refuses on it (RISA-3565).
    process.exit(Array.isArray(rows) && replanClose(rows, topic) ? 0 : 3);
  } else {
    console.error("usage: close-verdict.ts closes <topic> <main> <trunk> <branch> | replan-close <topic>");
    process.exit(2);
  }
}
