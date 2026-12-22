// The orchestrator's start digest (RISA-2214): one read in place of the plan, the
// preferences, the job list and the anchors run an orchestrator makes at start. It
// prints this wave's part of each and writes nothing. Of the plan's slice sections it prints
// only those not yet merged (`mergedSlices` on the plan's and history's tables), whole, and
// counts the merged ones it leaves out (RISA-4041).
//
//   digestLines({ topic, checkout, planText, historyText, merged, planPath, jobs, anchors, prefsText })   the lines (pure)
//   startDigest({ topic, cwd, env, plans, trunk })               gathers the four, then digestLines
//   node start-digest.ts <topic> --plans <dir> --base <ref>
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { prefsText as readPrefs } from "../../backlog/prefs-home.ts";
import { anchorsRun } from "../checks/anchors.ts";
import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { isFieldsLine, mergedSlices, sliceSections } from "../prompts/slice-fields.ts";
import { ageOf, inCheckout, jobState, jobsDir, readRecords, runnerAlive } from "../jobs/door.ts";
import { mainCheckout } from "../shared/checkout.ts";
import type { JobRecord } from "../jobs/door.ts";

/** The anchors run as the digest prints it. */
export type DigestAnchors = { summary?: string; misses: string[]; warnings: string[] };

/** A `## <title>` section whole (heading to the next `## `), as lines; null when absent. A fenced line is no heading. */
function section(lines: string[], title: string): string[] | null {
  let fence = false;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i]!)) fence = !fence;
    if (fence) continue;
    if (start < 0) {
      if (new RegExp(`^##\\s+${title}\\s*$`, "i").test(lines[i]!)) start = i;
    } else if (/^##\s/.test(lines[i]!)) {
      return trimEnd(lines.slice(start, i));
    }
  }
  return start < 0 ? null : trimEnd(lines.slice(start));
}

const trimEnd = (lines: string[]) => {
  const out = [...lines];
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
};

/**
 * LINES without the slice sections whose heading is in HEADS: each from its heading to the
 * next heading of its level or above (as sliceSections reads it); a fenced line is no heading.
 */
function withoutSlices(lines: string[], heads: Set<string>) {
  const out: string[] = [];
  let fence = false;
  let skip = 0; // the level of the slice section being skipped, 0 for none
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const level = fence ? 0 : (/^(#{1,6})\s/.exec(line)?.[1]!.length ?? 0);
    if (level && skip && level <= skip) skip = 0;
    if (!skip && level && heads.has(line)) skip = level;
    if (!skip) out.push(line);
  }
  return out;
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/**
 * The Status section with its table cut to rows whose State isn't `landed`, and the
 * open slices as { n, wave } (the slice number is the Slice cell's leading digits).
 */
function readStatus(status: string[]) {
  const out: string[] = [];
  const open: { n: number; wave: number }[] = [];
  let cols: string[] | null = null;
  for (const line of status) {
    if (!/^\s*\|/.test(line)) {
      cols = null;
      out.push(line);
      continue;
    }
    const cells = cellsOf(line);
    if (!cols) {
      cols = cells.map((c) => c.toLowerCase());
      out.push(line);
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) {
      out.push(line);
      continue;
    }
    const cell = (name: string) => cells[cols!.indexOf(name)] ?? "";
    if (/^landed\b/i.test(cell("state"))) continue;
    out.push(line);
    const n = /^\d+/.exec(cell("slice"));
    const wave = /^\d+/.exec(cell("wave"));
    if (n && wave) open.push({ n: Number(n[0]), wave: Number(wave[0]) });
  }
  return { lines: out, open };
}

/**
 * Whether a job record is the topic's: its `topic`, its owner `prd-<topic>`, or started in
 * CHECKOUT, the topic's worktree (`inCheckout`: its checkout, else its cwd), RISA-4021.
 */
const isTopicJob = (r: JobRecord, topic: string, checkout: string | null) =>
  r.data?.topic === topic || r.owner === `prd-${topic}` || inCheckout(r, checkout);

/** The digest's lines, in the PRD's order. */
export function digestLines({
  topic,
  checkout = null,
  planText,
  historyText = "",
  merged = mergedSlices([planText, historyText]),
  planPath = `plans/${topic}-plan.md`,
  jobs,
  anchors,
  prefsText,
  now = Date.now(),
  alive = runnerAlive,
}: {
  topic: string;
  checkout?: string | null;
  planText: string;
  historyText?: string;
  /** The merged slice numbers; default the plan's and history's tables (the anchors run adds the trunk's subjects). */
  merged?: Set<number>;
  planPath?: string;
  jobs: JobRecord[];
  anchors: DigestAnchors;
  prefsText: string | null;
  now?: number;
  alive?: (r: JobRecord) => boolean;
}) {
  const plan = planText.split(/\r?\n/);
  const out: string[] = [];
  const part = (title: string, body: string[]) => out.push(`### ${title}`, ...body, "");

  const status = section(plan, "Status");
  const st = status ? readStatus(status) : { lines: [], open: [] };
  part("Status", status ? st.lines.slice(1) : ["no Status section"]);

  const sections = sliceSections(planText);
  const heads = new Set(sections.map((s) => s.heading));
  const how = section(plan, "How to run this plan");
  // The slice sections a plan nests under How to run this plan print below, the merged ones not at all;
  // its other subsections stay in place.
  const howBody = how ? trimEnd(withoutSlices(how, heads)).slice(1) : null;
  part("How to run this plan", howBody ?? ["no How to run this plan section"]);

  const toRun = sections.filter((s) => !merged.has(s.n));
  const left = sections.length - toRun.length;
  part("Slices to run", [
    ...(toRun.length ? toRun.flatMap((s) => [s.heading, ...trimEnd(s.body.split("\n")), ""]) : ["none", ""]),
    left
      ? `${left} merged slice section(s) left out: \`${planPath}\`, heading \`### Slice <n>\``
      : "no merged slice sections left out",
  ]);
  const wave = st.open.length ? Math.min(...st.open.map((o) => o.wave)) : null;
  const wanted = wave === null ? [] : st.open.filter((o) => o.wave === wave).map((o) => o.n);
  const waveLines = wanted.flatMap((n) => {
    const s = sections.find((x) => x.n === n);
    if (!s) return [];
    const fields = s.body.split("\n").find(isFieldsLine);
    return [s.heading, ...(fields ? [fields.trim()] : [])];
  });
  part(wave === null || !waveLines.length ? "The open wave" : `The open wave (wave ${wave})`, [
    ...(waveLines.length ? waveLines : ["no open wave"]),
  ]);

  const live = jobs
    .filter((r) => isTopicJob(r, topic, checkout))
    .filter((r) => ["waiting", "running"].includes(jobState(r, alive(r))))
    .map((r) => {
      const state = jobState(r, alive(r));
      const typed = r.shown ?? r.cmd;
      const cmd = Array.isArray(typed) ? typed.join(" ") : String(typed ?? r.command ?? "");
      return `${r.id} ${state} ${ageOf(now - Date.parse(r.started))} ${cmd}`;
    });
  part("Jobs", live.length ? live : ["none"]);

  const flagged = anchors.misses.length + anchors.warnings.length > 0;
  part(
    "Anchors",
    flagged
      ? [...(anchors.summary ? [anchors.summary] : []), ...anchors.misses, ...anchors.warnings]
      : ["clean"],
  );

  const bolds = (prefsText ?? "")
    .split(/\r?\n/)
    .map((l) => /^\s*-\s+\*\*(.+?)\*\*/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => `- ${m[1]!.replace(/[.:]$/, "")}`);
  part("Preferences", [
    ...(prefsText === null ? ["no preferences doc"] : bolds),
    "full text: `risa backlog prefs show`",
  ]);
  return trimEnd(out);
}

/** Gathers the plan, job records, anchors and preferences for TOPIC from the worktree at CWD. */
export function startDigest({
  topic,
  cwd,
  env,
  plans,
  trunk,
}: {
  topic: string;
  cwd: string;
  env: Record<string, string | undefined>;
  plans: string;
  trunk?: string;
}) {
  const top = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0 || !top.stdout.trim()) throw new Error(`start digest: ${cwd} is not in a git repo`);
  const repo = top.stdout.trim();
  const planFile = join(repo, plans, `${topic}-plan.md`);
  if (!existsSync(planFile)) throw new Error(`start digest: no plan at ${planFile}`);
  const run = anchorsRun({ topic, repo, ref: trunk, plans });
  const anchors: DigestAnchors = {
    summary: run.summary,
    misses: run.misses,
    warnings: [...run.stderr, ...run.errors],
  };
  const jobs = readRecords(jobsDir(env, cwd)) as JobRecord[];
  const main = mainCheckout(cwd);
  const worktree = main ? join(main, ".loops", topic) : null;
  const historyFile = join(repo, plans, `${topic}-history.md`);
  const { config, root } = loadConfig({ env });
  return digestLines({
    topic,
    checkout: worktree && existsSync(worktree) ? realpathSync(worktree) : worktree,
    planText: readFileSync(planFile, "utf8"),
    historyText: existsSync(historyFile) ? readFileSync(historyFile, "utf8") : "",
    merged: run.merged,
    planPath: join(plans, `${topic}-plan.md`),
    jobs,
    anchors,
    prefsText: readPrefs(config, root, { env }),
  });
}

/** `<topic> --plans <dir> --base <ref>`: prints the digest; 1 with the message on a missing plan. */
export function main(argv: string[]) {
  const usage = "usage: start-digest.ts <topic> [--plans <dir>] [--base <ref>]";
  const opts: Record<string, string> = { plans: "plans", base: "" };
  let topic = "";
  for (let i = 0; i < argv.length; i++) {
    const flag = /^--(plans|base)$/.exec(argv[i]!);
    if (flag) {
      const v = argv[++i];
      if (!v) return fail(usage, 2);
      opts[flag[1]!] = v;
    } else if (argv[i]!.startsWith("-") || topic) return fail(usage, 2);
    else topic = argv[i]!;
  }
  if (!topic) return fail(usage, 2);
  try {
    const lines = startDigest({
      topic,
      cwd: process.cwd(),
      env: process.env,
      plans: opts.plans!,
      trunk: opts.base,
    });
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  } catch (e) {
    return fail((e as Error).message, 1);
  }
}

function fail(msg: string, code: number) {
  process.stderr.write(`${msg}\n`);
  return code;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
