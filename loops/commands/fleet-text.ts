// The text of `risa fleet`: formatFleet renders one block per project in name order, a digest
// older than 45 minutes marked stale, each project's ranks and budget line beside its rows, each
// answer not yet applied or refused, a **Decided for you** section, the unreadable files, and one
// closing line for the repos outside the fleet; formatMachines the machine records, one past its 60
// minutes marked stale. Pure.
import { placeOf, ranksFor } from "../../backlog/door.ts";
import type { MarkedRank, Rank } from "../../backlog/door.ts";
import type { Answers } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { MACHINE_STALE_MS, askTextOf } from "../fleet/door.ts";
import type { Digest, MachineRecord } from "../fleet/door.ts";
import {
  DIGEST_STALE_MS,
  budgetHead,
  closedIn,
  decidedForYou,
  modelBudgets,
  parseLedger,
  sharesOf,
  sharesText,
} from "../scheduling/door.ts";
import { span } from "../shared/span.ts";
import { byText } from "../shared/written-by.ts";
import type { Fleet } from "./fleet-view.ts";

/** A digest older than this is marked stale (and left out of the queue). */
export const STALE_MS = DIGEST_STALE_MS;

export const ago = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? now - t : null;
};

/** A time ahead, as "in 20m", or "due" once passed. */
const ahead = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  return t > now ? `in ${span(t - now)}` : "due";
};

const pct = (n: number | null | undefined) => (typeof n === "number" ? `${n}%` : "?");

/** One project's block. Pure. */
function block(
  name: string,
  d: Digest,
  now: number,
  full = false,
  answers: Answers | undefined = undefined,
  ranks: MarkedRank[] = [],
  budget: string | null = null,
) {
  const age = ago(d.at, now);
  const head = [
    d.machine || "?",
    `account ${d.account || "default"}`,
    `release ${d.release ?? "unknown"}`,
    age === null ? "digest of unknown age" : `digest ${span(age)} old`,
  ];
  const lines = [`${name}  (${head.join(", ")})`];
  if (age === null || age > STALE_MS)
    lines.push(
      `  stale: no digest for ${age === null ? "an unknown time" : span(age)} (its dispatcher may be down)`,
    );
  const running = d.lanes?.running ?? [];
  const cap = d.lanes?.cap;
  lines.push(
    `  lanes: ${running.length}${typeof cap === "number" ? ` of ${cap}` : ""}${running.length ? ` (${running.join(", ")})` : ""}`,
  );
  if (budget) lines.push(`  budget: ${budget}`);
  const u = d.usage;
  const reset = u ? ahead(u.resetsAt, now) : null;
  const state = [
    `drain ${d.dispatcher?.drain ?? "unknown"}`,
    ...(d.dispatcher?.paused ? ["dispatcher paused"] : []),
  ];
  lines.push(
    `  usage: ${u ? `five-hour ${pct(u.fiveHour)}, seven-day ${pct(u.sevenDay)}${reset ? `, resets ${reset}` : ""}` : "unknown"}; ${state.join(", ")}`,
  );
  const rows = d.rows ?? [];
  if (rows.length) {
    lines.push("  rows:");
    for (const r of rows) {
      const parts = [r.topic, r.state];
      if (r.flags?.length) parts.push(`[${r.flags.join(", ")}]`);
      if (r.after?.length) parts.push(`after ${r.after.join(", ")}`);
      if (r.waiting) parts.push(`waiting ${r.waiting}`);
      if (r.held) parts.push(`(held ${r.held.date ?? "?"}${r.held.why ? `: ${r.held.why}` : ""})`);
      lines.push(`    ${parts.join("  ")}`);
    }
  } else lines.push("  rows: none open");
  if (ranks.length) {
    lines.push("  ranks:");
    for (const r of ranks) lines.push(`    ${rankLine(r, false)}`);
  }
  const n = d.next;
  lines.push(
    `  next: ${n ? `${n.action}${n.topic ? ` ${n.topic}` : ""}${n.why ? ` (${n.why})` : ""}` : "none"}`,
  );
  const waiting = (d.asks ?? []).filter((a) => !a.answer);
  if (waiting.length) {
    lines.push("  asks waiting on you:");
    for (const a of waiting) {
      const extra = [];
      if (a.options?.length)
        extra.push(`options: ${a.options.map((o: string, i: number) => `${i + 1} ${o}`).join(", ")}`);
      if (a.recommended) extra.push(`recommended: ${a.recommended}`);
      const def = ahead(a.defaultAt, now);
      if (def) extra.push(`default ${def}`);
      const where = [a.kind, a.topic].filter(Boolean).join(", ");
      lines.push(
        `    ${a.id}${where ? ` (${where})` : ""}: ${askTextOf(a, d.machine)}${extra.length ? ` [${extra.join("; ")}]` : ""}`,
      );
    }
  } else lines.push("  asks waiting on you: none");
  for (const e of answers?.answers ?? []) {
    if (e.applied?.ok) continue;
    const what = e.kind === "done" ? `dismiss of ${e.id}` : `answer to ${e.id} ("${e.reply}")`;
    const when = ago(e.at, now);
    const who = `${byText(e.by)}${when === null ? "" : ` ${span(when)} ago`}`;
    lines.push(
      e.applied
        ? `  refused: ${what} from ${who}: ${e.applied.line}`
        : `  not yet applied: ${what} from ${who}`,
    );
  }
  const counts = Object.entries(d.items?.counts ?? {});
  lines.push(`  items: ${counts.length ? counts.map(([s, c]) => `${c} ${s}`).join(", ") : "none open"}`);
  lines.push(`  charter: ${d.charter ? `yes${d.charter.cut ? " (cut)" : ""}` : "none"}`);
  if (full) {
    if (d.charter) {
      lines.push("  charter text:");
      for (const l of d.charter.text.replace(/\n+$/, "").split("\n")) lines.push(`    ${l}`);
    }
    const list = d.items?.list ?? [];
    if (list.length) {
      lines.push("  item list:");
      for (const i of list) {
        // A blocked item names what it waits on (RISA-1268).
        const head =
          i.status === "blocked" && i.waits
            ? [`${i.id} blocked, waits on ${i.waits}`, i.type]
            : [i.id, i.type, i.status];
        lines.push(`    ${[...head, i.topic].filter(Boolean).join("  ")}${i.title ? `  ${i.title}` : ""}`);
      }
    }
    if (d.cut?.length) lines.push(`  cut to fit: ${d.cut.join(", ")}`);
  }
  return lines;
}

/** A rank's settings: "order 1, hold, lanes 2". */
export const settingsOf = (r: Rank) =>
  [
    ...(typeof r.order === "number" ? [`order ${r.order}`] : []),
    ...(r.hold === true ? ["hold"] : r.hold === false ? ["no hold"] : []),
    ...(typeof r.lanes === "number" ? [`lanes ${r.lanes}`] : []),
  ].join(", ");

/** A rank's line: "r2 bakery-2: order 1 (opus): why [cites p1] (closed)". */
export function rankLine(r: MarkedRank, withProject = true) {
  const place = withProject ? placeOf(r) : (r.topic ?? "(project)");
  const cites = r.cites?.length ? ` [cites ${r.cites.join(", ")}]` : "";
  return `${r.id} ${place}: ${settingsOf(r)} (${r.source}): ${r.why}${cites}${r.closed ? " (closed)" : ""}`;
}

/** Each project's ranks, marked closed, in ranksFor's order. */
function ranksByProject(fleet: Fleet) {
  if (!fleet.ranks) return {};
  const marked = new Map(closedIn(fleet.ranks, fleet.projects).map((r) => [r.id, r]));
  const out: Record<string, MarkedRank[]> = {};
  for (const name of new Set(fleet.ranks.ranks.map((r) => r.project)))
    out[name] = ranksFor(fleet.ranks, name).map((r) => marked.get(r.id) as any);
  return out;
}

/** Each project's budget line, by project: its account's budget and the shares. Pure. */
function budgetByProject(fleet: Fleet) {
  const out: Record<string, string> = {};
  for (const b of fleet.budgets?.budgets ?? []) {
    const shares = sharesOf(b.account, fleet.projects, fleet.ranks);
    for (const s of shares) out[s.project] = `${budgetHead(b)}: ${b.why}; ${sharesText(shares)}`;
  }
  return out;
}

/** The **Decided for you** section's lines (no ranks or budgets file: none). Pure. */
function decidedLines(fleet: Fleet, now: number) {
  if (!fleet.ranks && !fleet.budgets) return [];
  const ledger = fleet.ledger ?? parseLedger(null);
  const rows = fleet.ranks ? decidedForYou(fleet.ranks, ledger, fleet.projects) : [];
  const budgets = fleet.budgets ? modelBudgets(fleet.budgets) : [];
  if (!rows.length && !budgets.length) return ["Decided for you: none"];
  const veto = `${toolCmd.prd} fleet rank drop <id> --source user`;
  const lines = [
    budgets.length
      ? `Decided for you (ranks and budgets a model set; veto one with ${veto}, or ${toolCmd.prd} fleet budget <account> --drop --source user):`
      : `Decided for you (ranks a model set; veto one with ${veto}):`,
  ];
  const entries: { at: string; lines: string[] }[] = [];
  for (const { rank, cites } of rows) {
    const when = ago(rank.at, now);
    entries.push({
      at: rank.at,
      lines: [
        `  ${rank.id} ${placeOf(rank)}: ${settingsOf(rank)} (${rank.source}, ${byText(rank.by)}${when === null ? "" : `, ${span(when)} ago`}): ${rank.why}`,
        ...cites.map((p) => `    cites ${p.id}: "${p.text}"`),
      ],
    });
  }
  for (const b of budgets) {
    const when = ago(b.at, now);
    entries.push({
      at: b.at,
      lines: [
        `  ${b.id} budget ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source}, ${byText(b.by)}${when === null ? "" : `, ${span(when)} ago`}): ${b.why}`,
      ],
    });
  }
  // Newest first; a sort is stable, so the ranks keep decidedForYou's order among equals.
  entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return [...lines, ...entries.flatMap((e) => e.lines)];
}

/**
 * The fleet's text. Pure. With PROJECT, that project's block alone, with its charter's
 * text and its item list (the caller refuses a project with no digest).
 */
export function formatFleet(
  fleet: Fleet,
  { now = Date.now(), project = null }: { now?: number; project?: string | null } = {},
) {
  if (project) {
    const d = fleet.projects[project];
    return d
      ? block(
          project,
          d,
          now,
          true,
          fleet.answers?.[project],
          ranksByProject(fleet)[project],
          budgetByProject(fleet)[project],
        ).join("\n")
      : `no digest for ${project}`;
  }
  const names = Object.keys(fleet.projects).sort();
  const ranks = ranksByProject(fleet);
  const budgets = budgetByProject(fleet);
  const out = names.length
    ? names.map((n) =>
        block(n, fleet.projects[n], now, false, fleet.answers?.[n], ranks[n], budgets[n]).join("\n"),
      )
    : ["no project has written a digest to the inbox store yet"];
  const decided = decidedLines(fleet, now);
  if (decided.length) out.push(decided.join("\n"));
  const tail = [
    ...fleet.problems.map((p) => `unreadable: ${p}`),
    ...(fleet.outside.length ? [`not in the fleet (no inbox store): ${fleet.outside.join(", ")}`] : []),
  ];
  return [...out, ...(tail.length ? [tail.join("\n")] : [])].join("\n\n");
}

/** A machine record's file, read or with its problem. */
export type MachineFile = { file: string; record: MachineRecord | null; problem: string | null };

/**
 * The machines view: one block per record in name order, one written over 60 minutes ago
 * (machinesNow leaves it out) marked stale, then a line per file that doesn't read. Pure.
 */
export function formatMachines(files: MachineFile[], { now }: { now: number }) {
  const good = files.filter((f) => f.record).map((f) => f.record as any);
  if (!files.length) return "no machine records in the inbox store";
  const blocks: string[] = [];
  for (const r of [...good].sort((a, b) => String(a.machine).localeCompare(String(b.machine)))) {
    const age = ago(r.at, now);
    const when = age === null ? "no time" : `${span(age)} ago`;
    const old = age === null || age > MACHINE_STALE_MS;
    const lines = [`${r.machine}  (${old ? `stale: written ${when}` : when})`];
    const load = r.load ?? {};
    lines.push(
      `  load: ${load.five ?? "?"} on ${load.cores ?? "?"} core${load.cores === 1 ? "" : "s"}${load.busy ? " (busy)" : ""}`,
    );
    const lanes = r.lanes ?? {};
    lines.push(
      `  lanes: ${lanes.running ?? 0} running, ${lanes.cap === null || lanes.cap === undefined ? "no cap" : `cap ${lanes.cap}`}`,
    );
    const accounts = r.accounts ?? [];
    lines.push(
      `  accounts: ${
        accounts.length
          ? accounts
              .map(
                (a: any) =>
                  `${a.name} 5h ${pct(a.fiveHour)}, 7d ${pct(a.sevenDay)}${a.stalled ? ` (stalled${a.resetsAt ? `, resets ${ahead(a.resetsAt, now)}` : ""})` : ""}`,
              )
              .join("; ")
          : "none"
      }`,
    );
    lines.push(`  tags: ${(r.tags ?? []).length ? r.tags.join(", ") : "none"}`);
    const unready = (r.projects ?? []).filter((p: any) => !p.ready);
    if (!unready.length) lines.push(`  unready: none`);
    else {
      lines.push(`  unready:`);
      for (const p of unready)
        lines.push(`    ${p.project}: ${(p.why ?? []).join("; ") || "no reason given"}`);
    }
    blocks.push(lines.join("\n"));
  }
  const bad = files.filter((f) => f.problem).map((f) => `can't read ${f.problem}`);
  return [...blocks, ...(bad.length ? [bad.join("\n")] : [])].join("\n\n");
}
