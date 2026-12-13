// What rotation and `rm` decide from a plan and the registry. Pure;
// rotate-into.sh and commands/rm.sh hand it the facts.
//
//   - slicesLeft and doneFlags: landing/landed.mjs's, re-exported.
//   - clearsHot(rows, topic): whether removing TOPIC's worktree clears its row's
//     hot files: a standing topic (a fixes topic's wave sets them) that has some.
//   - contextHold({ planText, slices, record, hard }): the slices a mid-wave
//     rotation for context would cut off at work (a worktree whose _Status_ row
//     isn't handed off or finished; no row or no table: at work), or [] once the
//     session's size record is past the hard limit. Each one cut off comes back
//     as a --continue agent that reloads its base and reruns its check (B-877:
//     a 166k mid-wave rotation ended five slices waiting on their hand-off checks).
//     A slice in `slices` may be `{ slice, headless: true }`: one whose
//     slice-<topic>-<n> record is live and headless runs as its own session, so
//     the rotation never cuts it off and it is never held (RISA-912).
//   - heldSlices(planText): the slices whose _Status_ row reads `held`: handed off
//     and merged later on purpose (a plan may hold one for another slice's choice).
//     rotate.sh lets a plain rotate past such a worktree's unmerged commits and
//     names it as held; any other State with unmerged commits still refuses
//     (RISA-1711).
//   - standingClose(facts, topic): why a standing topic's hand-over closes it
//     (`rm`) instead of opening a fresh session, or null to rotate as now
//     (RISA-952: fixes-ui idled 4 h holding the one lane with only an item that
//     waited on another topic). Decided by the dispatcher's own pick
//     (dispatch/dispatch-pick.mjs) on the facts as they'd be with the topic closed:
//     nothing waiting; or the pick wouldn't start it even with a lane free (an
//     After not done, a hot file a running topic shares, `hold`); or, with the
//     real caps, fixes-urgent waits and would take the lane it frees, or the
//     other fixes topics already hold the fixes share (rule 5: the lane cap - 1);
//     or, not fixes-urgent, it has fewer than caps.fixesMin waiting (the wave
//     minimum, dispatch/wave-min.mjs, RISA-1658) and no go (facts.waveGo; the CLI spends
//     the go it rotates on: handOverGo); or, fixes-urgent, it has exactly one item
//     waiting (dispatch/urgent-hotfix.mjs urgentWaiting) and no go: the next tick routes that
//     item to a hotfix (RISA-1659). The urgent topic waiting counts whether its pick
//     is a start or a lone item's hotfix (RISA-1740). A non-standing topic: null. Both
//     picks take the facts' `landed` (RISA-1003), so a landed-but-planned row
//     counts as it does in the dispatcher's. A row flagged `replan` is to be
//     planned again, so the pick on the closed facts sees it as it sees a
//     `to-write` one.
//   - replanClose(rows, topic): whether TOPIC's hand-over after a landing
//     closes it for a replan (RISA-998): its row is flagged `replan` and is
//     neither `done` nor `hold`. rotate.sh then checks the trunk and the merge
//     and runs commands/rm.sh --replan; commands/new.sh's refusal of a slice reads the same rows.
//   - handoffOutcome({ record, pid, refusal }): whether `rotate --self`'s
//     hand-off started (RISA-1082: the opener's "Opened … tab" only says a tab
//     opened). Started: the record is marked rotating (rotate-into.sh's first
//     step) or replaced (another pid: a fresh session already took it).
//     Refused: rotate-into.sh left its refusal (refusalFile: "<pid>\t<reason>",
//     for this pid). Else still waiting.
//
// CLI:
//   node rotate.ts  clears-hot <topic>        stdin: the registry's `list
//                                             --json`; exit 0 when
//                                             commands/rm.sh clears the row's hot files
//   node rotate.ts  run-through <plan file>   exit 0 when _Status_ records the
//                                             run-through landing mode
//   node rotate.ts  brief-check <file>        exit 0 when the file can lead a new
//                                             prompt; else prints why (exit 1)
//   node rotate.ts  held <plan file>          prints the held slices' numbers, one
//                                             per line (none: nothing)
//   node rotate.ts  context-hold <plan file> <session name> <pid> <n>...
//                                             prints the slices at work and exits
//                                             1 when a context rotation waits
//   node rotate.ts  standing-close <topic> <main checkout>
//                                             stdin: the registry's `list --json`;
//                                             exit 0 and prints why when the
//                                             hand-over closes the topic; exit 1
//                                             to rotate; exit 2 when the facts
//                                             can't be read (rotate as now)
//   node rotate.ts  replan-close <topic>      stdin: the registry's `list --json`;
//                                             exit 0 when the hand-over closes
//                                             the topic for a replan; exit 3 not;
//                                             any other code: the check failed
//   node rotate.ts  handoff-wait <name> <pid> <secs>
//                                             waits up to SECS for the hand-off to
//                                             start: exit 0 started; exit 1 refused,
//                                             printing rotate-into's reason (the
//                                             file is removed once read); exit 2
//                                             no sign of it in time
//   node rotate.ts  closes <topic> <main> <trunk> <prd branch>
//                                             stdin: the registry's `list --json`;
//                                             replan-close, its waits, then
//                                             standing-close in one start: exit 4
//                                             to replan now; else standing-close's
//                                             codes, its why on a `why` line, and a
//                                             replan that waits on a `waits` line
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds } from "../config/config.mjs";
import { contextDirOf, limitsFor, sizeRecord } from "./context.mjs";
import { runThrough } from "./open-session.ts";
import { defaultDir, readRecord } from "./sessions.mjs";
import { heldSlices } from "./rotate-facts.ts";
import { sliceStates } from "../landing/landed.mjs";
import { DEFAULT_CAPS, SHARE_WHY, URGENT_TOPIC, pick, worktreeKind } from "../dispatch/dispatch-pick.mjs";
import { urgentWaiting } from "../dispatch/urgent-hotfix.mjs";
import { goText, spendGo } from "../dispatch/wave-min.mjs";
import type { Pick, PickFacts, PickRow } from "../dispatch/dispatch-pick.mjs";
import type { WaveGo } from "../dispatch/wave-min.mjs";
import type { SessionRecord } from "./sessions.mjs";

// The plan and registry reads commands/rm.sh and landing/land.sh share live in landing/landed.mjs (B-431).
export { doneFlags, sliceStates, slicesLeft } from "../landing/landed.mjs";

/** The most a brief may be: it travels as one argument, and a failed start would come after the old session ended. */
export const BRIEF_MAX_BYTES = 64 * 1024;

/** Why this brief file can't lead a prompt, or null when it can. */
export function briefProblem(file: string) {
  let text;
  try {
    text = readFileSync(file);
  } catch {
    return `can't read the brief ${file}`;
  }
  if (text.length > BRIEF_MAX_BYTES) return `the brief ${file} is over ${BRIEF_MAX_BYTES / 1024} KB`;
  if (!text.toString("utf8").trim()) return `the brief ${file} is empty`;
  return null;
}

/**
 * @param rows the registry (`list --json`)
 */
export function clearsHot(rows: { topic: string; flags: string[]; hot?: string[] }[], topic: string) {
  const row = rows.find((r) => r.topic === topic);
  return Boolean(row?.flags.includes("standing") && row.hot?.length);
}

/** A State whose agent is done with it: handed off, or finished. */
const DONE_WITH = /^(handed off|held|merged|landed|done|dropped|moved|split out|cut|skipped)\b/i;

/**
 * The slices a mid-wave rotation for context would cut off at work, or [] past the hard limit.
 * @param input
 *   `slices`: the topic's slice worktrees' numbers, or `{ slice, headless }` (a headless one is never held);
 *   `record`: the session's size record (context.mjs), when live
 */
export function contextHold({
  planText,
  slices,
  record = null,
  hard = limitsFor("prd").hard ?? 225_000,
}: {
  planText: string;
  slices: (string | { slice: string; headless?: boolean })[];
  record?: { size?: number; hardOverAt?: string } | null;
  hard?: number;
}): string[] {
  if (record && (record.hardOverAt || (typeof record.size === "number" && record.size > hard))) return [];
  const states = new Map((sliceStates(planText) ?? []).map((r) => [r.slice, r.state]));
  return slices
    .filter((s) => typeof s === "string" || !s.headless)
    .map((s) => (typeof s === "string" ? s : s.slice))
    .filter((n) => !DONE_WITH.test(states.get(n) ?? ""));
}

// The slices whose _Status_ row reads `held` (RISA-1711): rotate-facts.ts's, where rotate.sh reads them.
export { heldSlices } from "./rotate-facts.ts";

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
const cuttableOf = (row: PickRow | undefined) => (row?.waiting ?? 0) - (row?.featureIds?.length ?? 0);

/**
 * Whether TOPIC's hand-over after a landing closes it for a replan: flagged `replan`, not `done` or `hold`.
 * @param rows the registry (`list --json`)
 */
export function replanClose(rows: { topic: string; flags?: string[] }[], topic: string) {
  const flags = rows.find((r) => r.topic === topic)?.flags ?? [];
  return flags.includes("replan") && !flags.includes("done") && !flags.includes("hold");
}

/** Where rotate-into.sh leaves why it refused NAME's hand-off, for `rotate --self` to read. */
export const refusalFile = (dir: string, name: string) => join(dir, `${name}.refused`);

/**
 * Whether the hand-off of the session at PID has started, been refused, or not shown yet.
 * @param facts
 *   `refusal`: refusalFile's text, when there is one
 */
export function handoffOutcome({
  record,
  pid,
  refusal = null,
}: {
  record: SessionRecord | null;
  pid: number;
  refusal?: string | null;
}): { state: "started" | "refused" | "waiting"; why?: string } {
  if (record?.rotating === true) return { state: "started", why: "marked rotating" };
  if (record?.pid && record.pid !== pid) return { state: "started", why: `replaced by pid ${record.pid}` };
  const m = /^(\d+)\t(.*)$/s.exec(refusal ?? "");
  if (m && Number(m[1]) === pid) return { state: "refused", why: m[2].trim() };
  return { state: "waiting" };
}

/** Polls the record and the refusal file every STEP ms for up to SECS: handoffOutcome's last answer. */
export async function waitHandoff(dir: string, name: string, pid: number, secs: number, step = 200) {
  const file = refusalFile(dir, name);
  const end = Date.now() + secs * 1000;
  for (;;) {
    let refusal = null;
    try {
      refusal = readFileSync(file, "utf8");
    } catch {
      // fallback: no refusal file is the usual case: none was left
    }
    const out = handoffOutcome({ record: readRecord(dir, name), pid, refusal });
    if (out.state === "refused") rmSync(file, { force: true });
    if (out.state !== "waiting" || Date.now() >= end) return out;
    await new Promise((r) => setTimeout(r, step));
  }
}

/** The ids of TOPIC's items in-progress under its prd/ branch (`backlog list`); throws when unreadable. */
export function claimedItems(main: string, topic: string) {
  const out = execFileSync(
    "node",
    [
      join(dirname(fileURLToPath(import.meta.url)), "../../backlog/backlog.mjs"),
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

/**
 * standing-close's CLI on the registry's ROWS: exit code 0 (close, WHY says why), 1 (rotate) or 2
 * (the facts can't be read, WHY says what), a go spent as handOverGo says.
 */
async function standingCloseRun(
  rows: unknown,
  topic: string,
  main: string,
): Promise<{ code: number; why?: string }> {
  try {
    // A rotation of any other topic stays as cheap as before: no dispatcher facts.
    const row = (rows as { topic: string; flags?: string[] }[]).find((r) => r.topic === topic);
    if (!row?.flags?.includes("standing")) return { code: 1 };
    // The dispatcher's own facts. dispatch.mjs imports this module, so it loads once this one has
    // (a top-level await here would wait on itself).
    const claimed = claimedItems(main, topic);
    if (claimed.length) return { code: 1 };
    const { gather, pathsOf } = await import("../dispatch.mjs");
    const p = pathsOf(main);
    const { facts } = gather(p);
    const { readState } = await import("../dispatch/state.ts");
    const why = standingClose(facts, topic, { claimed, paused: readState(p.state).paused });
    // A rotation below the wave minimum, or on the urgent topic's one item, is its go's
    // one wave: spent, and logged with who and why.
    const spend = handOverGo(facts, topic, why);
    if (spend && spendGo(p.waveGo, topic))
      appendFileSync(
        p.log,
        `${new Date().toISOString().replace(/\.\d+Z$/, "Z")} ${topic}: ${spend.what} on ${goText(spend.go)}; the go is spent\n`,
      );
    return why ? { code: 0, why } : { code: 1 };
  } catch (e) {
    return { code: 2, why: String((e as Error)?.message ?? e).split("\n")[0] };
  }
}

/** Why TOPIC's replan close waits (rotate.sh's checks: the main checkout on TRUNK, BRANCH merging cleanly), or "". */
function replanWaits(main: string, trunk: string, branch: string) {
  const g = (...a: string[]) =>
    spawnSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const head = g("symbolic-ref", "--quiet", "--short", "HEAD");
  const on = head.status === 0 ? head.stdout.trim() : "";
  if (on !== trunk) return `the main checkout is on ${on || "a detached HEAD"}, not ${trunk}`;
  if (g("merge-tree", "--write-tree", trunk, branch).status !== 0)
    return `${branch} doesn't merge cleanly into ${trunk}`;
  return "";
}

if (isMain(import.meta.url)) {
  const [cmd, arg, ...more] = process.argv.slice(2);
  const read = (f: string) => {
    try {
      return readFileSync(f, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`rotate: ${f} didn't read: ${e instanceof Error ? e.message : String(e)}`);
      return "";
    }
  };
  switch (cmd) {
    case "clears-hot":
      process.exit(clearsHot(JSON.parse(readFileSync(0, "utf8")), arg ?? "") ? 0 : 1);
      break;
    case "run-through":
      process.exit(runThrough(read(arg ?? "")) ? 0 : 1);
      break;
    case "held":
      for (const n of heldSlices(read(arg ?? ""))) console.log(n);
      break;
    case "brief-check": {
      const why = briefProblem(arg ?? "");
      if (why) {
        console.log(why);
        process.exit(1);
      }
      break;
    }
    case "context-hold": {
      const [name, pid, ...slices] = more;
      let record = null;
      try {
        record = sizeRecord(contextDirOf(defaultDir()), name ?? "", Number(pid));
      } catch {
        // fallback: no record, so its size is unknown
      }
      const held = contextHold({ planText: read(arg ?? ""), slices, record });
      if (held.length) {
        console.log(held.join(" "));
        process.exit(1);
      }
      break;
    }
    case "standing-close": {
      let rows;
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.log(`the registry didn't read: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        process.exit(2);
      }
      standingCloseRun(rows, arg ?? "", more[0] ?? "").then(({ code, why }) => {
        if (why) console.log(why);
        process.exit(code);
      });
      break;
    }
    case "closes": {
      const [main = "", trunk = "", branch = ""] = more;
      let rows;
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.log(`why\tthe registry didn't read: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        process.exit(2);
      }
      if (Array.isArray(rows) && replanClose(rows, arg ?? "")) {
        const waits = replanWaits(main, trunk, branch);
        if (!waits) process.exit(4);
        console.log(`waits\t${waits}`);
      }
      standingCloseRun(rows, arg ?? "", main).then(({ code, why }) => {
        if (why) console.log(`why\t${why.replace(/[\t\n]/g, " ")}`);
        process.exit(code);
      });
      break;
    }
    case "replan-close": {
      let rows = [];
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.error(
          `rotate: the registry didn't read, so no close: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      // 3, not 1, for "not": a crash exits 1, and new.sh refuses on it (RISA-3565).
      process.exit(Array.isArray(rows) && replanClose(rows, arg ?? "") ? 0 : 3);
      break;
    }
    case "handoff-wait": {
      const [pid, secs] = more;
      waitHandoff(defaultDir(), arg ?? "", Number(pid), Number(secs) || 0).then((out) => {
        if (out.why) console.log(out.why);
        process.exit(out.state === "started" ? 0 : out.state === "refused" ? 1 : 2);
      });
      break;
    }
    default:
      console.error(
        "usage: rotate.ts clears-hot <topic> | run-through <plan> | held <plan> | brief-check <file> | context-hold <plan> <name> <pid> <n>... | standing-close <topic> <main> | replan-close <topic> | handoff-wait <name> <pid> <secs> | closes <topic> <main> <trunk> <branch>",
      );
      process.exit(2);
  }
}
