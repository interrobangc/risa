// What a slice agent reads of its plan and PRD, embedded in its prompt
// (roles/words/slice.md) so it never reads the whole files (B-595):
//
//   - the intro of the wave the slice sits under (a "Wave N" heading above it);
//   - the plan's _Architectural decisions_, which every slice follows, and any
//     section (any level) above the first slice headed "Rules…" or naming
//     "every slice" (RISA-2002);
//   - the slice's own section, from its heading to the next of its level;
//   - from the PRD, what the section cites: a heading or a bold-led bullet it
//     (or the architecture) names in italics (_The skeptic store_), and the
//     user stories it names (US 1, 2 to 4);
//   - the PRD's whole _Decisions_ table (RISA-1342); a long one gives the rows
//     whose bold lead the section names or whose Source names one of its
//     backlog items in full, and the rest by their leads;
//   - the PRD's `## Card` section, whole, under a rule line, cited or not.
//     Uncited PRD text stays out; the agent opens the PRD only for a question.
//
// A plan with no PRD (a fixes topic) gets only the plan's parts.
//
// How its commit subjects end goes with it (brief-items.ts, commit-tail.ts).
import { planFile } from "../planning/door.ts";
import { citations, citedParts, storyItems } from "./brief-citations.ts";
import { commitItems, notedItems, topicAll, topicRows } from "./brief-items.ts";
import type { Ids } from "./brief-items.ts";
import { commitTail } from "./commit-tail.ts";
import { sliceSection } from "./plan-sections.ts";

/** The blocks a slice's prompt embeds, or null when the plan has no such slice. */
export function sliceBrief({
  planText,
  prdText,
  n,
  topic,
  config = {},
  ids,
}: {
  planText: string;
  prdText: string;
  n: number | string;
  topic: string;
  /** The project's, whose plans folder the labels name. */
  config?: Record<string, any>;
  ids?: Ids;
}) {
  const s = sliceSection(planText, n);
  if (!s) return null;
  const plan = planFile(config, topic, "plan");
  const out: string[] = [];
  const add = (label: string, text: string) => out.push(`----- ${label}\n${text}`);
  if (s.wave) add(`${plan}: ${s.wave.name}, its intro`, s.wave.intro);
  if (s.architecture) add(`${plan}: _Architectural decisions_`, s.architecture);
  for (const r of s.rules) add(`${plan}: _${r.name}_`, r.text);
  add(`${plan}: slice ${n}'s section`, s.text);
  if (prdText) {
    // The section's citations, plus the names the architecture cites for every slice.
    const cites = citations(s.text, ids);
    for (const name of citations(s.architecture ?? "", ids).names) cites.names.add(name);
    for (const p of citedParts(prdText, cites)) add(`${planFile(config, topic, "prd")}: ${p.label}`, p.text);
  }
  out.push("----- end");
  return `${out.join("\n\n")}\n`;
}

/** The topic's items as `backlog list --prd <topic> --json --notes` prints them, or why they can't be read. */
export type ListedItems = { json: string } | { failed: string };

/**
 * What slice N's prompt carries of its plan and PRD: its brief, null when the plan has no such slice,
 * and how its commit subjects end. IDS: those of the project whose plan it is (RISA-3202). Items that
 * can't be read, or whose text isn't a list, are said in the ending, and by WARN.
 */
export function briefAndTail(
  {
    planText,
    prdText,
    n,
    topic,
    config,
  }: { planText: string; prdText: string; n: number; topic: string; config?: Record<string, any> },
  items: ListedItems,
  ids: Ids,
  warn: (line: string) => void = () => {},
): { brief: string | null; commitTail: string } {
  const json = "json" in items ? items.json : "";
  let failed = "failed" in items ? items.failed : "";
  const open = topicRows(json, (cause) => {
    warn(`no backlog items for the commit tail: ${cause}`);
    failed ||= `the list ${cause}`;
  });
  const section = sliceSection(planText, n)?.text ?? "";
  // A story may cite another topic's item: only this one's are taken, where its items could be read.
  const all = topicAll(json);
  const stories = storyItems(section, prdText, ids).filter((id) => failed || all.includes(id));
  const mine = commitItems(
    planText,
    n,
    ids,
    open.map((t) => t.id),
    notedItems(json, n),
    all,
    stories,
  );
  return {
    brief: sliceBrief({ planText, prdText, n, topic, config, ids }),
    commitTail: commitTail(n, mine, open, failed, section),
  };
}
