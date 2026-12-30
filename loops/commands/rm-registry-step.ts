// The registry step of rm's checks (rm-checks.ts, the header's 3): it reads what build's rules ask (build/rm-registry.ts),
// in their order, and says what they answer: whether a finished PRD marks its topic done, its tail, the close-out
// sweep, --replan's tail, a held topic's way out and the refusals for work left.
import { rmRegistry } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { type Asked, git, merged, message, refuse } from "./rm-read.ts";

type Landed = typeof import("../landing/door.ts");
type Row = import("../landing/door.ts").RegistryRow;
type CloseOut = ReturnType<typeof import("../../backlog/door.ts").closeOut>;
type DoneSoFar = import("../build/door.ts").DoneSoFar;

const lastLine = (e: unknown) => message(e).trim().split("\n").at(-1) ?? "";

/** The plan's path in the repo, as a message names it. */
async function planName(topic: string): Promise<string> {
  const { planFile } = await import("../planning/door.ts");
  const { loadConfig } = await import("../config/config.ts");
  try {
    return planFile(loadConfig().config, topic, "plan");
  } catch (e) {
    console.error(`rm: the config doesn't load, so ${topic}'s plan is named in plans/: ${message(e)}`);
    return planFile({}, topic, "plan");
  }
}

/** Whether TOPIC, held in ROWS, has no commit, edit or live session of its own (RISA-2227). */
async function heldAlone(a: Asked, topic: string, rows: Row[] | null): Promise<boolean> {
  const { main = "", dir = "", branch = "", trunk = "", sessions = "" } = a;
  const held = !!rows?.find((r) => r.topic === topic)?.flags.includes("hold");
  // Loaded only for a held topic, as ever.
  const door = held ? await import("../sessions/door.ts") : null;
  return rmRegistry().heldAlone({
    held,
    ahead: () => git(main, "rev-list", "--count", `${trunk}..${branch}`),
    changes: () => git(dir, "status", "--porcelain"),
    live: () =>
      ["prd", "plan"].some(
        (k) => door?.liveState(door.readRecord(sessions, `${k}-${topic}`)).state === "live",
      ),
  });
}

/** The topic's rows and close-out, read once: `read` throws what the registry's reading threw. */
function registry(configFault: unknown) {
  const got = { rows: null as Row[] | null, close: null as CloseOut | null, tried: false };
  const read = async () => {
    got.tried = true;
    if (configFault) throw configFault;
    const { storeTopics } = await import("../planning/door.ts");
    const { areasIn } = await import("../context-map.ts");
    const { loadConfig } = await import("../config/config.ts");
    const { orderItems } = await import("./order-facts.ts");
    const handed = { env: process.env, planned: storeTopics, areas: areasIn, orderItems };
    got.close = (await import("../../backlog/door.ts")).closeOut(loadConfig(), process.cwd(), handed);
    got.rows = got.close.rows();
  };
  return { got, read };
}

/** The close-out (RISA-1293): the topic's in-progress items land first, then its items say whether it is done. */
function closeOutOf(landed: Landed, backlog: CloseOut, topic: string) {
  const rules = rmRegistry();
  let sweptOk = false;
  try {
    const said = rules.sweptLine(topic, backlog.sweep(topic));
    sweptOk = true;
    if (said) console.log(said);
  } catch (e) {
    console.log(rules.sweepFailedLine(topic, lastLine(e)));
  }
  let items: import("../landing/door.ts").Item[] | null = null;
  try {
    items = backlog.items(topic);
  } catch (e) {
    console.error(`rm: couldn't read ${topic}'s items: ${message(e)}`);
  }
  const read = items;
  const open = read && landed.itemsLeft(read);
  return rules.itemsVerdict({
    open: open || null,
    sweptOk,
    workOpen: () =>
      landed.workItemsLeft(
        open ?? [],
        landed.inProgressOf(read ?? []),
        [],
        landed.blockedOf(read ?? []),
        landed.triagedOf(read ?? []),
      ).length,
    parkedPhrase: () => landed.parkedPhrase(read ?? []),
  });
}

/** Whether the topic is marked done, and what is left of it: the done check, each line said as it is found. */
async function doneCheck(
  a: Asked,
  topic: string,
  plan: string | null,
  at: {
    landed: Landed;
    inTrunk: boolean;
    tail: import("../build/door.ts").Tail | null;
    reg: ReturnType<typeof registry>;
  },
) {
  const { main = "", branch = "", trunk = "" } = a;
  const { landed, reg } = at;
  const rules = rmRegistry();
  const found = { done: false, parked: false, flags: [] as string[], workLeft: "", undone: "" };
  const take = (so: DoneSoFar) => {
    for (const why of so.says) console.log(rules.undoneLine(topic, why));
    found.workLeft ||= so.workLeft;
    found.undone ||= so.undone;
  };
  const start = rules.doneStart({ inTrunk: at.inTrunk, tail: at.tail, branch, trunk });
  take(start);
  if (!start.readsPlan) return found;
  const left = landed.planLeft(main, branch, trunk, plan ?? "");
  if (!left) {
    take(rules.noTable(await planName(topic), branch));
    return found;
  }
  // The registry first, so a standing topic (or one done already) says so and is never refused.
  try {
    await reg.read();
  } catch (e) {
    take(rules.rowsUnread(lastLine(e)));
  }
  const flags = reg.got.rows && landed.doneFlags(reg.got.rows, topic);
  const name = flags && !("skip" in flags) && left.length ? await planName(topic) : "";
  const next = rules.afterRows({ flags: flags || null, left, planName: () => name });
  take(next);
  if (!next.closeOut || !reg.got.close || !flags || "skip" in flags) return found;
  const verdict = closeOutOf(landed, reg.got.close, topic);
  take(verdict);
  found.done = verdict.done;
  found.parked = verdict.parked;
  if (verdict.done) found.flags = flags.flags;
  return found;
}

/** The registry step's facts for rm.sh (the header's 3). */
export async function registryStep(
  a: Asked,
  topic: string,
  plan: string | null,
  configFault: unknown,
): Promise<Record<string, string>> {
  const { main = "", dir = "", name = "", branch = "", trunk = "" } = a;
  const landed: Landed = await import("../landing/door.ts");
  const rules = rmRegistry();
  const inTrunk = merged(main, branch, trunk);
  const reg = registry(configFault);
  try {
    // A branch in the trunk has no tail to read.
    const tail = inTrunk ? null : landed.tailOf(main, branch, trunk, topic);
    const found = await doneCheck(a, topic, plan, { landed, inTrunk, tail, reg });
    // --replan: decided before anything is removed, so a refusal leaves the worktree as it was.
    const replanTail = rules.replanTail({
      replan: !!a.replan,
      done: found.done,
      inTrunk,
      tail,
      branch,
      trunk,
      mainOn: () => git(main, "symbolic-ref", "--quiet", "--short", "HEAD"),
      mergesClean: () => git(main, "merge-tree", "--write-tree", trunk, branch) !== null,
    });
    if (replanTail && "refuse" in replanTail) refuse(replanTail.refuse);
    // Read before the rule, which asks it only for work left that nothing else lets through.
    const asksHeld = !!found.workLeft && !a.force && !a.replan && !a.gone;
    const alone = asksHeld ? await heldAlone(a, topic, reg.got.rows) : false;
    const end = rules.registryEnd({
      ...found,
      topic,
      name,
      dir,
      main,
      gone: !!a.gone,
      force: !!a.force,
      replan: !!a.replan,
      own: !!a["own-session"],
      heldAlone: () => alone,
      prdCmd: toolCmd.prd,
      backlogCmd: toolCmd.backlog,
    });
    if ("refuse" in end) refuse(end.refuse);
    const facts = rules.registryFacts({
      ...found,
      topic,
      replanTail: replanTail && !("refuse" in replanTail) ? replanTail : null,
      inTrunk,
      tail,
      heldFree: "heldFree" in end && end.heldFree,
    });
    // A standing topic's wave set its row's hot files; with its worktree gone they go too. The
    // registry is read here only when the step above didn't get to it.
    if (!reg.got.tried)
      try {
        await reg.read();
      } catch (e) {
        console.error(`rm: couldn't read the PRD registry for ${topic}'s hot files: ${message(e)}`);
      }
    const { clearsHot } = await import("../scheduling/door.ts");
    if (reg.got.rows && clearsHot(reg.got.rows, topic)) facts.clear_hot = topic;
    return facts;
  } finally {
    const notices = reg.got.close?.notices() ?? [];
    if (notices.length) (await import("./backlog-notices.ts")).sendNotices(notices);
    reg.got.close?.drop();
  }
}
