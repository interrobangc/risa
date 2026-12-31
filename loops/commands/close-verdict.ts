// Whether a topic's hand-over goes on, closes it or closes it for a replan, and whether its removal clears
// its hot files (RISA-5020): scheduling's rules (close-rules.ts), asked here by rotate.sh and new.sh.
// It says, and acts on nothing but the go a rotation spends.
//
//   node close-verdict.ts closes <topic> <main> <trunk> <prd branch>
//       a rotation's verdict: exit 1, nothing said, unless prd/<topic> has nothing past its last landing
//       but docs, or no landing and no file changed (RISA-5580), and the registry reads; 4 to close for a
//       replan now (replanClose, a branch that landed, the main checkout on TRUNK, the branch merging
//       cleanly), a replan that waits said on a `waits\t<why>` line; else
//       standingClose's: 0 to close, 1 to rotate, 2 when the facts can't be read, with a `why\t<why>` line;
//       for a fix topic whose row isn't standing (a numbered one, RISA-6277) finishedRun's, the same codes,
//       which says why it rotates too, and on a close `next\t<what becomes of the topic>`
//   node close-verdict.ts replan-close <topic>
//       stdin: the registry's `list --json`; exit 0 when the hand-over closes the topic for a replan,
//       3 not; any other code: the check failed
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  claimedItems,
  goText,
  handOverGo,
  replanClose,
  spendGo,
  standingClose,
  waveFiles,
} from "../scheduling/door.ts";
import { isFixTopic } from "../shared/fix-topic.ts";
import { isMain } from "../shared/is-main.mjs";
import { backlogOn } from "./backlog-child.ts";

type Row = { topic: string; flags?: string[] };
type Verdict = { code: number; why?: string; next?: string };
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0];

/**
 * standingClose on the dispatcher's facts, read only for a standing topic with no item claimed: exit code
 * 0 (close, WHY says why), 1 (rotate) or 2 (the facts can't be read, WHY says what). A go is spent, and
 * logged with who and why, as handOverGo says.
 */
async function standingRun(rows: Row[], topic: string, main: string): Promise<Verdict> {
  try {
    if (!rows.find((r) => r.topic === topic)?.flags?.includes("standing")) return { code: 1 };
    const claimed = claimedItems(main, topic);
    if (claimed.length) return { code: 1 };
    // Loaded here: most topics are no standing one, and need neither.
    const { gatherHere, logHere, pathsOf } = await import("../dispatch/door.ts");
    const { sendNotices } = await import("./backlog-notices.ts");
    const { orderItems } = await import("./order-facts.ts");
    const { facts, paused } = gatherHere(main, { sendNotices, orderItems });
    const why = standingClose(facts, topic, { claimed, paused });
    const spend = handOverGo(facts, topic, why);
    if (spend && spendGo(waveFiles(pathsOf(main).loops).waveGo, topic))
      logHere(main, `${topic}: ${spend.what} on ${goText(spend.go)}; the go is spent`);
    return why ? { code: 0, why } : { code: 1 };
  } catch (e) {
    return { code: 2, why: firstLine(e) };
  }
}

/**
 * The verdict on a fix topic whose row isn't standing: closed (0) once it landed whole and only finished or
 * blocked items are left, whoever holds the rest (a hotfix's claim names no owner), since rm lands every
 * in-progress one. A held topic keeps its worktree until the hold is lifted (RISA-6159). No dispatcher facts:
 * the pick never starts a landed one again, so nothing else decides.
 */
async function finishedRun({ topic, flags = [] }: Row, main: string): Promise<Verdict> {
  const goesOn = (why: string) => ({ code: 1, why });
  if (flags.includes("hold")) return goesOn("it is on hold, which keeps its worktree");
  try {
    const { blockedOf, itemsLeft, itemsOf, landedTopics } = await import("../landing/door.ts");
    const items = itemsOf(main, topic);
    if (!items) return { code: 2, why: "its items couldn't be read" };
    const blocked = blockedOf(items);
    const open = itemsLeft(items).filter((id) => !blocked.includes(id));
    if (open.length) return goesOn(`items not finished: ${open.join(", ")}`);
    if (!landedTopics(main, [topic])[topic]) return goesOn("its plan isn't landed whole");
    return {
      code: 0,
      why: blocked.length ? `only blocked items are left (${blocked.join(", ")})` : "no items left",
      next: "its row isn't standing, so it doesn't start again: an item left there, once unblocked, needs another topic",
    };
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

/** What BRANCH leaves to land in TRUNK: nothing but docs past its last landing, no landing and no file changed, or work. */
async function leftOn(
  main: string,
  topic: string,
  trunk: string,
  branch: string,
): Promise<"landed" | "unchanged" | "work"> {
  if (git(main, "merge-base", "--is-ancestor", branch, trunk).status === 0) return "landed";
  const say = console.error; // Quiet below: landing's words on a tail it can't read aren't a rotation's.
  try {
    const { changesNothing, tailOf } = await import("../landing/door.ts");
    console.error = () => {};
    const { kind } = tailOf(main, branch, trunk, topic);
    if (["empty", "plan", "docs"].includes(kind)) return "landed";
    return kind === "unlanded" && changesNothing(main, branch, trunk) ? "unchanged" : "work";
  } catch {
    // fallback: a tail that can't be read is no landing: rotate as usual
    return "work";
  } finally {
    console.error = say;
  }
}

/** `closes`: the header's verdict, its lines printed; the exit code. */
async function closesRun(topic: string, main: string, trunk: string, branch: string): Promise<number> {
  const left = await leftOn(main, topic, trunk, branch);
  if (left === "work") return 1;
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
  // `rm --replan` takes no branch that never landed.
  if (left === "landed" && replanClose(rows, topic)) {
    const waits = replanWaits(main, trunk, branch);
    if (!waits) return 4;
    console.log(`waits\t${waits}`);
  }
  const row = rows.find((r) => r.topic === topic);
  const numbered = row && isFixTopic(topic) && !row.flags?.includes("standing");
  const verdict = numbered ? await finishedRun(row, main) : await standingRun(rows, topic, main);
  for (const k of ["why", "next"] as const)
    if (verdict[k]) console.log(`${k}\t${verdict[k].replace(/[\t\n]/g, " ")}`);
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
