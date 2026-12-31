#!/usr/bin/env node
// A landing's report (the to-test body): what landed, what to try and what wasn't checked,
// from one evidence object. land.sh writes it before the merge, with LANDED_AS in place of
// the commit the merge makes; the step past the merge names the commit.
//
//   <the topic's items, JSON> | node landing/land-report.ts --out <file> --topic … --branch …
//       every other option is a field of Evidence; an empty one is as good as none.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { gitIn } from "./phase-run.ts";
import { hookLines, nextSteps, tryLines } from "./landing-hook.ts";

/** Where the body names the landed commit, until there is one. */
export const LANDED_AS = "@@LANDED_AS@@";
const FILES_SHOWN = 20;

export type Item = { id: string; title: string; status: string };
export type Evidence = {
  topic: string;
  branch: string;
  trunk: string;
  path: "pr" | "local";
  /** the landing's commit subject */
  subject: string;
  /** the first line of the topic's PRD, else its plan */
  heading: string;
  /** when, as the report says it */
  at: string;
  url: string;
  /** the topic's items, or null when the backlog couldn't be read */
  items: Item[] | null;
  /** the commits' lines, and the changed files */
  commits: string;
  changed: string[];
  /** what to try, a line each */
  tries: string[];
  /** the check that ran, or "none needed…" */
  check: string;
  /** the tier's line, when it was not the proposal */
  tier: string;
  /** what came of the project's own check of the landing (hooks.landCheck); "" where it has none */
  landCheck: string;
  forced: boolean;
  unreviewed: boolean;
  /** what else this landing went without or did on the way, each a line of its own */
  notes: string[];
  /** the skeptic's verdicts, as list lines */
  verdicts: string;
  /** what the main checkout needs next */
  next: string[];
};

/** What the landing didn't check, each line once. */
export function uncheckedLines(e: Evidence): string[] {
  const noCheck = e.check.startsWith("none needed");
  const ran = [
    e.check && !noCheck && `The check that ran: ${e.check}.`,
    e.landCheck && `The project's own check: ${e.landCheck}.`,
    e.tier && `The landing's ${e.tier}.`,
    e.forced && "the check was skipped (--force)",
    e.unreviewed && "merged without a clean Codex verdict (--no-review)",
    ...e.notes,
    noCheck && `no check ran: ${e.check}`,
    !e.landCheck && "browser checks: land can't see which ran; the landing report says",
  ];
  return [...new Set(ran.filter((l): l is string => Boolean(l)))];
}

const itemLines = (items: Item[] | null, statuses: string[], none: string) => {
  const lines = (items ?? []).filter((i) => statuses.includes(i.status)).map((i) => `- ${i.id} ${i.title}`);
  return lines.length ? lines : [none];
};

/** The report's text. */
export function reportBody(e: Evidence): string {
  const title = e.heading
    .replace(/^# /, "")
    .replace(/^PRD: /, "")
    .replace(/^Plan: /, "");
  const part = (heading: string, lines: string[]) => [`## ${heading}`, "", ...lines, ""];
  const list = (lines: string[]) => lines.map((l) => `- ${l}`);
  const verdicts = e.verdicts.replace(/\n$/, "");
  return [
    `# Landed: ${title || e.topic}`,
    "",
    `${e.subject} (topic \`${e.topic}\`)`,
    "",
    `- Branch: \`${e.branch}\`, landed in \`${e.trunk}\` as \`${LANDED_AS}\` on ${e.at}`,
    ...(e.url ? [`- Pull request: ${e.url}`] : []),
    "",
    ...part("What landed", itemLines(e.items, ["ready"], "- (none marked done)")),
    ...part("What changed", [e.commits || "- (none)"]),
    ...part("What to try, and where", [
      ...list(e.tries),
      "- Changed files, to find the screen or tool:",
      ...(e.changed.length ? e.changed : [""]).slice(0, FILES_SHOWN).map((f) => `  - ${f}`),
    ]),
    ...part("What wasn't checked", list(uncheckedLines(e))),
    ...(verdicts ? part("What the skeptic said", [verdicts]) : []),
    ...part("Follow-ups and still open", itemLines(e.items, ["in-progress", "triaged", "inbox"], "- (none)")),
    ...part("After landing", list(e.next)).slice(0, -1),
    "",
  ].join("\n");
}

/** Items from the backlog's JSON; null when it isn't a list. */
function itemsOf(text: string): Item[] | null {
  try {
    const items = JSON.parse(text);
    return Array.isArray(items) ? items : null;
  } catch {
    // fallback: the report says none, as for a topic with no items
    return null;
  }
}

/** REF's own commits since BASE, a line each and 30 at most, without its merges of TRUNK. */
export function commitLines(main: string, base: string, ref: string, trunk: string): string {
  const log = gitIn(main)("log", "--first-parent", "--format=- %s (`%h`)", `${base}..${ref}`) ?? "";
  const merge = new RegExp(`\\): merge (origin/)?${RegExp.escape(trunk)}( |$)`);
  const own = log.split("\n").filter((line) => !merge.test(line));
  return own.slice(0, 30).join("\n");
}

/** Now as the report says it, in this machine's time. */
function stamp(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
  return `${day} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const { values: v } = parseArgs({
    options: {
      out: text,
      topic: text,
      branch: text,
      // what git reads of the branch: a landing's own (landing-tree.ts), else the name
      ref: text,
      trunk: text,
      path: text,
      subject: text,
      heading: text,
      url: text,
      "commits-since": text,
      // from a land.sh of before --commits-since: goes with its last landing
      commits: text,
      changed: text,
      "docs-and-tooling": text,
      main: text,
      worktree: text,
      check: text,
      tier: text,
      "land-check": text,
      force: text,
      "no-review": text,
      note: { type: "string", multiple: true, default: [] },
      verdicts: text,
    },
  });
  const { config } = loadConfig();
  const changed = v.changed ? v.changed.split("\n") : [];
  const path = v.path === "local" ? "local" : "pr";
  const names = {
    prd: config.tool.prd,
    backlog: config.tool.backlog,
    tests: config.commands?.toolingTests ?? "",
  };
  const hook = (words: string[], input?: string) => hookLines(config.hooks?.landing, words, input);
  writeFileSync(
    v.out,
    reportBody({
      topic: v.topic,
      branch: v.branch,
      trunk: v.trunk,
      path,
      subject: v.subject,
      heading: v.heading,
      at: stamp(),
      url: v.url,
      items: itemsOf(readFileSync(0, "utf8")),
      commits: v["commits-since"]
        ? commitLines(v.main, v["commits-since"], v.ref || v.branch, v.trunk)
        : v.commits,
      changed,
      tries: tryLines(changed, v["docs-and-tooling"] !== "", v.main, names, () => hook(["try", v.main])),
      check: v.check,
      tier: v.tier,
      landCheck: v["land-check"],
      forced: v.force !== "",
      unreviewed: v["no-review"] !== "",
      notes: v.note.filter(Boolean),
      verdicts: v.verdicts,
      next: nextSteps(
        { path, prd: v.branch.startsWith(config.branches.prefixes.prd), worktree: v.worktree, localOnly: "" },
        { main: v.main, trunk: v.trunk, prdCommand: names.prd },
        () => hook(["notes"], `${v.changed}\n`),
      ),
    }),
  );
}
