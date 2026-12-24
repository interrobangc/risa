// The registry step of rm's checks (rm-checks.ts, the header's 3): whether a finished PRD marks its topic done,
// its tail, the close-out sweep, --replan's tail, a held topic's way out and the refusals for work left.
import { toolCmd } from "../config/config.ts";
import { type Asked, git, merged, message, refuse } from "./rm-read.ts";

type Landed = typeof import("../landing/door.ts");
type Tail = ReturnType<Landed["tailOf"]>;
type Row = import("../landing/door.ts").RegistryRow;
type CloseOut = ReturnType<typeof import("../../backlog/door.ts").closeOut>;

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
  if (!rows?.find((r) => r.topic === topic)?.flags.includes("hold")) return false;
  if (git(main, "rev-list", "--count", `${trunk}..${branch}`) !== "0") return false;
  if (git(dir, "status", "--porcelain") !== "") return false;
  const { liveState, readRecord } = await import("../sessions/door.ts");
  return !["prd", "plan"].some((k) => liveState(readRecord(sessions, `${k}-${topic}`)).state === "live");
}
/** The registry step's facts for rm.sh (the header's 3). */
export async function registryStep(
  a: Asked,
  topic: string,
  plan: string | null,
  configFault: unknown,
): Promise<Record<string, string>> {
  const { main = "", dir = "", name = "", branch = "", trunk = "" } = a;
  const { force, replan, gone } = a;
  const own = a["own-session"];
  const landed: Landed = await import("../landing/door.ts");
  const facts: Record<string, string> = {};
  const undoneLine = (why: string) => console.log(`Not marking ${topic} done: ${why}`);
  const inTrunk = merged(main, branch, trunk);
  let read: Tail | null = null;
  const tailNow = (): Tail => (read ??= landed.tailOf(main, branch, trunk, topic));

  let done = "";
  let workLeft = "";
  let undone = "";
  let rows = null as Row[] | null;
  let rowsTried = false;
  let close = null as CloseOut | null;
  const readRows = async () => {
    rowsTried = true;
    if (configFault) throw configFault;
    const { storeTopics } = await import("../planning/door.ts");
    const { areasIn } = await import("../context-map.ts");
    const { loadConfig } = await import("../config/config.ts");
    const handed = { env: process.env, planned: storeTopics, areas: areasIn };
    close = (await import("../../backlog/door.ts")).closeOut(loadConfig(), process.cwd(), handed);
    return (rows = close.rows());
  };

  try {
    // A branch never landed says nothing: it is simply kept.
    const kind = inTrunk ? "merged" : tailNow().kind;
    if (kind === "code") {
      undone = `${branch} has ${tailNow().commits} commit(s) past its last landing in ${trunk} that aren't Markdown only`;
      undoneLine(undone);
    } else if (kind !== "unlanded") {
      const left = landed.planLeft(main, branch, trunk, plan ?? "");
      if (!left)
        undoneLine(
          `${await planName(topic)} has no _Status_ slice table to read, and no landing of ${branch} brought code`,
        );
      else {
        // The registry first, so a standing topic (or one done already) says so and is never refused.
        try {
          await readRows();
        } catch (e) {
          const why = message(e).trim().split("\n").at(-1) ?? "";
          undoneLine(why);
          workLeft = `the PRD registry couldn't be read (${why})`;
        }
        const flags = rows && landed.doneFlags(rows, topic);
        if (!flags) {
          // unread: said above
        } else if ("skip" in flags) undoneLine(flags.skip);
        else if (left.length) {
          undoneLine(`slices ${left.join(" ")} are still to run (${await planName(topic)})`);
          workLeft = `slices ${left.join(" ")} are still to run`;
        } else if (close) {
          // The close-out (RISA-1293): no slice left, so the topic's in-progress items land first;
          // inbox and triaged ones are still work left. A sweep that fails leaves them
          // in-progress, so left.
          const backlog = close;
          let sweptOk = false;
          try {
            const swept = backlog.sweep(topic);
            sweptOk = true;
            if (swept.length)
              console.log(
                `Close-out: no slice of ${topic} is left, so its in-progress items landed: ${swept.join(", ")}`,
              );
          } catch (e) {
            console.log(
              `The close-out sweep of ${topic} failed: ${message(e).trim().split("\n").at(-1) ?? ""}`,
            );
          }
          let items: import("../landing/door.ts").Item[] | null = null;
          try {
            items = backlog.items(topic);
          } catch (e) {
            console.error(`rm: couldn't read ${topic}'s items: ${message(e)}`);
          }
          const open = items && landed.itemsLeft(items);
          if (!items || !open) {
            undoneLine("its items (unreadable) aren't landed yet");
            workLeft = "its items couldn't be read"; // RISA-1976: never closed unread
          } else if (!open.length) {
            done = topic;
            facts.flags = flags.flags.join(",");
          } else if (
            // Only blocked or triaged items left (RISA-1268, RISA-2504): the topic closes, its
            // worktree freed, but isn't marked done; triaged follow-ups keep their prd= for the
            // backlog session to rehome. A failed sweep's in-progress items are still work left.
            sweptOk &&
            !landed.workItemsLeft(
              open,
              landed.inProgressOf(items),
              [],
              landed.blockedOf(items),
              landed.triagedOf(items),
            ).length
          ) {
            undoneLine(landed.parkedPhrase(items) || `${open.join(", ")} blocked`); // RISA-3930
            facts.parked = topic;
          } else {
            workLeft = `${open.join(", ")} aren't landed yet`;
            undoneLine(workLeft);
          }
        }
      }
    }

    // --replan: a topic not marked done lands its Markdown tail all the same (plan-only too: the
    // _Status_ after the landing is what the replanner reads on the trunk). Decided before anything
    // is removed, so a refusal leaves the worktree as it was.
    if (replan && !done && !inTrunk && tailNow().kind !== "merged") {
      const { kind: raw, commits: n } = tailNow();
      if (raw === "code")
        refuse(
          `rm --replan: ${branch} has ${n} commit(s) past its last landing in ${trunk} that aren't Markdown only: land them first; nothing was removed`,
        );
      if (raw === "unlanded") refuse(`rm --replan: ${branch} hasn't landed in ${trunk}; nothing was removed`);
      if (git(main, "symbolic-ref", "--quiet", "--short", "HEAD") !== trunk)
        refuse(
          `rm --replan: the main checkout isn't on ${trunk} to land ${branch}'s ${n} commit(s) past its last landing; nothing was removed`,
        );
      if (git(main, "merge-tree", "--write-tree", trunk, branch) === null)
        refuse(
          `rm --replan: ${branch}'s ${n} commit(s) past its last landing don't merge cleanly into ${trunk}; nothing was removed`,
        );
      facts.replan_tail = raw;
      facts.tail_n = String(n);
    }
    // The tail is landed or dropped only for a topic it now marks done.
    if (done) {
      facts.done = done;
      if (!inTrunk && tailNow().kind !== "merged") {
        facts.tail = tailNow().kind;
        facts.tail_n = String(tailNow().commits);
      }
    }
    // With no worktree, marking done is all rm is for: short of it, nothing changes.
    if (gone && !done)
      refuse(
        `rm: ${name} has no worktree at ${dir} and isn't done (above), so nothing was changed: from the main checkout, run \`cd ${main} && ${toolCmd.prd} start ${name}\` to put it back, finish and land what's left there, then \`${toolCmd.prd} rm ${name}\``,
      );
    // A held topic with nothing of its own (RISA-2227): its worktree is all that makes it run,
    // so it goes without --force, its hold kept and nothing marked done.
    if (workLeft && !force && !replan && !gone && (await heldAlone(a, topic, rows))) {
      workLeft = "";
      facts.held_free = topic;
    }
    // Work left (RISA-1248): a merged topic isn't a finished one, so nothing goes without --force.
    // From inside its own session --force is refused too (below), so that refusal names no
    // --force (RISA-2655).
    if (workLeft && !force && !replan)
      refuse(
        own
          ? `rm: ${topic} isn't done (${workLeft}), and this is its own session inside ${name}, so nothing was removed: finish or move what is left (its follow-ups to another topic, or \`${toolCmd.backlog} move\`), then \`${toolCmd.prd} rm ${name}\``
          : `rm: ${topic} isn't done (${workLeft}), so nothing was removed: finish it, or remove it anyway with \`${toolCmd.prd} rm ${name} --force\``,
      );
    // From inside, its own session ends with the worktree, the lines rm prints unread; a topic left
    // undone (work left under --force, or a code tail) then reads planned to the dispatcher, which
    // starts it again on its kept branch (RISA-2505). So from inside, a topic rm won't mark done
    // refuses, --force too, removing nothing.
    undone = workLeft || undone;
    if (own && undone && !replan)
      refuse(
        `rm: ${topic} isn't done (${undone}), and this is its own session inside ${name}: removing it would end the session with ${topic}'s row not done, for the dispatcher to start again; nothing was removed: finish or move what is left, then \`${toolCmd.prd} rm ${name}\``,
      );
    // A standing topic's wave set its row's hot files; with its worktree gone they go too. The
    // registry is read here only when the step above didn't get to it.
    if (!rowsTried)
      try {
        await readRows();
      } catch (e) {
        console.error(`rm: couldn't read the PRD registry for ${topic}'s hot files: ${message(e)}`);
      }
    const { clearsHot } = await import("../scheduling/door.ts");
    if (rows && clearsHot(rows, topic)) facts.clear_hot = topic;
    return facts;
  } finally {
    const notices = close?.notices() ?? [];
    if (notices.length) (await import("./backlog-notices.ts")).sendNotices(notices);
    close?.drop();
  }
}
