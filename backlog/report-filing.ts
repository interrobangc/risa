// A report filed as an item, in exactly one place: noted on the one it is, reopening that one when
// it was finished, or added; or nothing filed, what looks like it given back. The reporter says what
// the report is, what names it and where it goes; reading it, and telling anyone, are the
// reporter's. Each write is one of the command's own, so on the hub it goes through the filing
// queue, and a filing whose caller died after it is found by its marker and only finished.
import { listedItems, reopen } from "./command-items.ts";
import { lookAlikes } from "./inbox/filing.ts";
import { BacklogError } from "./items.ts";
import { failureOf, opening } from "./opening.ts";
import { isFinished } from "./questions.ts";
import { lacksFixTopic } from "./topic-facts.ts";
import { fileWaiting, runSix } from "./storage/drain.ts";
import { current } from "./storage/homes.ts";
import type { Notice } from "./notices.ts";
import type { BacklogRun, LoadedConfig, RunOpts } from "./run.ts";

export interface Report {
  /** What is wrong: a new item's title, and what the others are compared with. */
  title: string;
  /** The whole of it, as the item's note. */
  note: string;
  /** Words of the note that no other report's has: an item holding them already has it. */
  marker?: string;
  /** The item it is, or "new": it is none. Not given: the backlog looks. */
  item?: string;
  /** The topic a new item goes to, and a finished one it reopens. */
  topic?: string;
  /** A project that hears when it is fixed. */
  notify?: string;
  /**
   * Whether the fix at COMMIT of a finished item has reached the reporter: only then does the report
   * reopen it. Else `unreached` ends its note. Not given: it has.
   */
  reached?: (commit: string) => boolean;
  unreached?: string;
}

/** An item the report may be, or is. */
export interface Match {
  id: string;
  status: string;
  title: string;
  commit: string;
  archived?: boolean;
  /** The same title or signal tag; null: it only looks like it. */
  exact?: "title" | "signal" | null;
}

/** Where the report ended. */
export type Filed =
  /** An item has it from an earlier filing. */
  | { end: "had"; item: string }
  | { end: "noted"; item: Match }
  /** Reopened or added, or queued to be: the command's own lines. */
  | { end: "reopened" | "added"; lines: string[] }
  /** Nothing filed: it may be one of these. */
  | { end: "alike"; matches: Match[] }
  /** Nothing filed: ITEM names none, or a new item has no topic. */
  | { end: "no-item"; item: string }
  | { end: "no-topic" };

/** The one match the report surely is, or null. An open one wins; two finished ones are nobody's to pick
 * here, and a `dropped` one was somebody's decision, so only its name reopens it. */
export function sureMatch(matches: Match[]): Match | null {
  const sure = matches.filter((m) => m.exact);
  const open = sure.find((m) => !isFinished(m));
  if (open) return open;
  const done = sure.filter((m) => isFinished(m) && m.status !== "dropped");
  return done.length === 1 ? done[0]! : null;
}

/** REPORT filed on RUN. */
function file(run: BacklogRun, report: Report): Filed {
  const { title, note, marker, item, topic, notify, reached = () => true, unreached = "" } = report;
  const six = (...argv: string[]) => runSix(run, argv, { landed: null });
  const toNotify = notify ? [`notify+=${notify}`] : [];
  const archived = (m: { archived?: boolean }) => (m.archived ? ["--archived"] : []);

  fileWaiting(run, { landed: null });
  const named = item !== undefined && item !== "new";
  // Read only when it is needed: a new item with no marker queues while the hub is down.
  const copy = marker === undefined && item === "new" ? null : current(run);
  const rows: (ReturnType<typeof listedItems>[number] & { archived?: boolean })[] =
    copy && (marker !== undefined || named) ? listedItems(run, { all: true }, copy) : [];

  const before = marker === undefined ? undefined : rows.find((r) => r.notes.includes(marker));
  if (before) {
    // The filing that wrote it died before its last steps.
    if (notify && !(before.notify ?? "").split(",").includes(notify))
      six("set", before.id, ...toNotify, ...archived(before));
    return { end: "had", item: before.id };
  }

  let on: Match | null = null;
  if (named) {
    const id = run.form.ids.normalize(item);
    on = rows.find((r) => r.id === id) ?? null;
    if (!on) return { end: "no-item", item: id };
  } else if (copy && item !== "new") {
    const matches: Match[] = lookAlikes(run, copy, title);
    // An item the title names is one it may be, however else it is worded (RISA-4757). By this project's
    // own prefix only: a former one's id is another project's item in a report forwarded from there.
    const named = title.match(new RegExp(`\\b${run.form.ids.pattern}\\b`, "gi")) ?? [];
    const ids = new Set(named.map((id) => run.form.ids.normalize(id)));
    for (const m of matches) ids.delete(m.id);
    if (ids.size) matches.push(...listedItems(run, { all: true }, copy).filter((r) => ids.has(r.id)));
    on = sureMatch(matches);
    if (!on && matches.length) return { end: "alike", matches };
  }

  if (!on) {
    if (!topic) return { end: "no-topic" };
    // One write, the project to tell in it: the backlog may queue it, to be filed later.
    const told = notify ? ["--notify", notify] : [];
    const add = (...where: string[]) =>
      six("add", "bug", title, ...where, "--note", note, "--anyway", ...told);
    try {
      return { end: "added", lines: add("--prd", topic, "--status", "triaged") };
    } catch (e) {
      // A project with no open fix topic still takes the report: its inbox, for triage (RISA-3180).
      if (!(e instanceof BacklogError) || !lacksFixTopic(run, topic)) throw e;
      const why = `${topic} isn't open here and no other fix topic is: in the inbox, for triage`;
      return { end: "added", lines: [...add("--status", "inbox"), why] };
    }
  }
  if (isFinished(on) && reached(on.commit)) {
    // One write: a topic that refuses it leaves the project to tell unwritten too (RISA-5308).
    const id = on.id;
    const again = (where: { prd?: string; "or-inbox"?: true }) =>
      reopen(run, [id], { why: note, notify, ...where });
    // With no topic given, its own topic takes it only while that takes work, else the inbox (RISA-5346).
    if (!topic) return { end: "reopened", lines: again({ "or-inbox": true }) };
    try {
      return { end: "reopened", lines: again({ prd: topic }) };
    } catch (e) {
      // With no open fix topic to name, it reopens in its own, or in the inbox when that takes no work.
      if (!(e instanceof BacklogError) || !lacksFixTopic(run, topic)) throw e;
      const why = `${topic} isn't open here and no other fix topic is`;
      return { end: "reopened", lines: [...again({ "or-inbox": true }), why] };
    }
  }
  const text = isFinished(on) ? `${note}${unreached}` : note;
  // One write for the note and the project to tell, so a crash leaves both or neither.
  if (toNotify.length) six("set", on.id, ...toNotify, "--note", text, ...archived(on));
  else six("note", on.id, text, ...archived(on));
  return { end: "noted", item: on };
}

/**
 * REPORT filed in the backlog of CONFIG, from the folder HERE, and the notices its caller must send.
 * The backlog's refusal, or its home out of reach, is a BacklogError with the command's own line.
 */
export function fileReport(
  config: LoadedConfig,
  here: string,
  report: Report,
  { env, orderItems }: Pick<RunOpts, "env" | "orderItems">,
): { filed: Filed; notices: Notice[] } {
  // What the backlog warns of goes to stderr, as its own command says it: why a reopened item went to the inbox
  // instead of its topic, a queue that couldn't be filed (RISA-5892).
  const open = opening(config, { env, here, orderItems });
  try {
    const run = open.run();
    return { filed: file(run, report), notices: run.notices };
  } catch (e) {
    const failure = failureOf(e, config);
    if (!failure) throw e;
    throw new BacklogError(failure.lines.join("\n"), { cause: e });
  } finally {
    open.close();
  }
}
