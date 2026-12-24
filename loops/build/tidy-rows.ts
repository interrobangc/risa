// Tidy's findings about what is written down: the quarantine, the backlog and its registry, landed topics,
// planning files, sent asks and ended jobs.
import { branchKinds, toolCmd } from "../config/config.ts";
import { ARCHIVABLE, none } from "./tidy-facts.ts";
import type { Lists, TidyFacts } from "./tidy-facts.ts";

/** The topics with a prd/ worktree; null when the worktrees can't be read. */
const topicsRunning = (facts: TidyFacts) =>
  facts.prdWorktrees === null ? null : new Set(facts.prdWorktrees ?? []);

/** Quarantined tests whose item is done. */
export function quarantine(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const q of facts.quarantineDone ?? [])
    safe.push({
      kind: "quarantine",
      target: `${q.file}: ${q.name}`,
      why: `its item ${q.item} is done`,
      how: `${toolCmd.backlog} ci-file`,
    });
  return lists;
}

/** Ended jobs past the keep. */
export function jobs(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const j of facts.jobs ?? [])
    safe.push({
      kind: "job",
      target: j.id,
      why: `${j.state}, ended ${j.age} ago`,
      how: "delete its record, log and result",
      paths: j.paths,
    });
  return lists;
}

/** Finished items still in the backlog: held while their topic has a worktree. */
export function finishedItems(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const countOf = (ids: string[]) => `${ids.length} item${ids.length === 1 ? "" : "s"}`;
  const someOf = (ids: string[]) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}`;
  const running = topicsRunning(facts);
  const archive: string[] = [];
  const held: Map<string, string[]> = new Map();
  for (const i of facts.items ?? []) {
    if (!ARCHIVABLE.includes(i.status)) continue;
    const topic = i.prd ?? "";
    if (i.status !== "dropped" && topic && (running === null || running.has(topic)))
      held.set(topic, [...(held.get(topic) ?? []), i.id]);
    else archive.push(i.id);
  }
  if (archive.length)
    safe.push({
      kind: "archive",
      target: countOf(archive),
      why: `finished, still in the backlog (${someOf(archive)})`,
      how: `${toolCmd.backlog} archive`,
      ids: archive,
    });
  for (const [topic, ids] of held)
    kept.push({
      kind: "archive",
      target: `${topic}: ${countOf(ids)}`,
      why:
        running === null
          ? `finished, but the worktrees can't be read (${someOf(ids)})`
          : `finished, but ${branchKinds().branch("prd", topic)} still has a worktree (${someOf(ids)})`,
    });
  return lists;
}

// Done rows with no prd/ worktree: one `prd archive`, which moves every such row
// in one commit (and keeps archived topics in the others' stored After).
export function doneRows(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const running = topicsRunning(facts);
  const doneRows: string[] = [];
  for (const r of facts.registry ?? []) {
    if (!r.flags.includes("done")) continue;
    if (running && !running.has(r.topic)) doneRows.push(r.topic);
    else
      kept.push({
        kind: "registry-archive",
        target: r.topic,
        why:
          running === null
            ? "flagged done, but the worktrees can't be read"
            : `flagged done, but ${branchKinds().branch("prd", r.topic)} still has a worktree`,
      });
  }
  if (doneRows.length)
    safe.push({
      kind: "registry-archive",
      target: `${doneRows.length} done row${doneRows.length === 1 ? "" : "s"}`,
      why: `flagged done, still in the PRD registry (${doneRows.join(", ")})`,
      how: `${toolCmd.backlog} prd archive`,
      ids: doneRows,
    });
  return lists;
}

/** Registry rows that look done and aren't flagged so. */
export function rowsLookingDone(facts: TidyFacts): Lists {
  const lists = none();
  const { ask } = lists;
  for (const r of facts.registry ?? []) {
    // done is done; standing never finishes; hold waits on the user; running has a worktree.
    // draft is being planned: never finished-looking, whatever its notes say (RISA-1280).
    if (["done", "standing", "hold", "draft"].some((f) => r.flags.includes(f))) continue;
    if (r.state === "running" || r.state === "draft") continue;
    const saysDone = /\*\*done\b/i.test(r.notes ?? "");
    const allIn = r.state === "planned" && r.waiting === 0;
    if (!saysDone && !allIn) continue;
    ask.push({
      kind: "registry",
      target: r.topic,
      why: `${saysDone ? "its notes say done" : "planned, with no waiting items"}, but it isn't flagged done (${toolCmd.backlog} prd set ${r.topic} flags=${[...r.flags, "done"].join(",")})`,
    });
  }
  return lists;
}

/** Landed topics with something left, while no dispatcher finishes them. */
export function landed(facts: TidyFacts): Lists {
  const lists = none();
  const { ask } = lists;
  if (!facts.dispatcherRunning)
    for (const l of facts.landed ?? []) {
      if (l.standing) continue;
      const left = [
        ...(l.worktree ? [`its worktree ${l.worktree}`] : []),
        ...(l.rowDone === false ? ["its row not done"] : []),
      ];
      if (!left.length) continue;
      ask.push({
        kind: "landed",
        target: l.topic,
        why: `landed${l.code ? ", with code past its landing," : ""} with ${left.join(" and ")}, and no dispatcher is running (${toolCmd.prd} finish ${l.topic})`,
      });
    }
  return lists;
}

/** Branches that would leak planning files. */
export function planningLeaks(facts: TidyFacts): Lists {
  const lists = none();
  const { ask } = lists;
  // Never safe: deleting a branch, a remote one above all, is the user's call.
  if (facts.planning)
    for (const l of facts.planningLeaks ?? []) {
      const n = l.files.length;
      const name = l.remote ? l.ref.replace(/^origin\//, "") : l.ref;
      ask.push({
        kind: "planning-leak",
        target: l.ref,
        why: `its tree carries ${n} planning file${n === 1 ? "" : "s"} (${l.files.slice(0, 3).join(", ")}${n > 3 ? ", …" : ""}): pushing it leaks them`,
        how: l.remote ? `git push origin --delete ${name}` : `git branch -D ${name}`,
      });
    }
  return lists;
}

/** A moved asks folder's sent files. */
export function sentAsks(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, ask } = lists;
  const sent = facts.sentAsks;
  if (sent?.go.length)
    safe.push({
      kind: "asks",
      target: sent.dir,
      why: `${sent.go.length} ask file${sent.go.length === 1 ? "" : "s"} sent to the hub, moved ${sent.age} ago`,
      how: "delete them (archive/ stays)",
      kept: sent.kept,
    });
  for (const id of sent?.kept ?? [])
    ask.push({
      kind: "asks",
      target: `${sent?.dir}/${id}.json`,
      why: "written after it was sent",
      how: `look for it in ${toolCmd.prd} asks; if it is not there, file it again with ${toolCmd.prd} ask; then delete the file`,
    });
  return lists;
}
