#!/usr/bin/env node
// skeptic | prompt skeptic: the skeptic's command line (the store, the
// checker are skeptics.ts, the brief skeptic-briefs.ts).
//
//   record --kind ask|land|plan|stall|hard|code --verdict <v> --why "<one line>"
//          [--option <the decided option>]                  decide
//          [--question <text> [--offer <a>]… --defaults|--waits]   ask, hard: what it judged
//          [--trigger charters|running|sent-back]           hard (Fable's HARD call)
//          [--tip <full sha> --action force|no-review|"decline <thread>"]   land
//          [--slice <n> --defaults|--waits]                 stall (--waits: a never-list step, only ask)
//          [--pass 1|2]                                     plan (1 by default; 2 only after a
//                                                          pass-1 redesign since the draft began)
//          [--tip <full sha> --round 1|2|3 --findings <file>] code (go, blockers: --findings, the
//                                                          skeptic's answer, every finding line kept;
//                                                          override: --tip, its why naming the urgent
//                                                          item's backlog id; each blocker names its
//                                                          slice when the brief listed slices, and a
//                                                          blockers record prints each one's slice and
//                                                          model, then a --redo line per Sonnet slice)
//                                                          a goal line for each goal the brief listed
//          [--topic <t>] [--session <s>]                    prints the id
//   [list] [--topic <t>] [--json]                           the verdicts, oldest first
//   brief ask|land|plan|stall|hard --evidence <file>              (prompt skeptic …)
//   brief plan --topic <t> --evidence <file>               adds the PRD's card (the worktree's
//                                                          PRD, else plans show's)
//   brief code --topic <t> --tip <sha> --round 1|2|3 --evidence <file> [--earlier <file>]
//                                                          a topic wave's code review: the card, the
//                                                          merged slices' sections whole (else all), git diff --stat <trunk>...<tip>
//                                                          (<last go's tip>...<tip> past an unlanded go,
//                                                          the merged slices then only those since it);
//                                                          a plan in parts: the parts this landing brings,
//                                                          and, with no PRD (a fix topic's builder), the
//                                                          backlog items they name in the card's place;
//                                                          on a hotfix's branch (its topic hotfix-<name>):
//                                                          one piece with no plan, its items' text, else its
//                                                          commit messages, in the card's place;
//                                                          a plan in parts whose PRD has a card: the
//                                                          card's goals, one answer line asked for each,
//                                                          and the last review's answers past one
//   goals --topic <t> --tip <sha>                          those goals, as a JSON list
//   brief plan … --earlier <file>                          pass 2: pass 1's redesign and its answer
//   brief … --parts                                        the brief's parts as JSON (briefParts: each
//                                                          part's name and what it chose, no text)
//   checklist plan [--builder]                             the plan skeptic's checklist (the brief's
//                                                          What to look for), for the planner's prompt;
//                                                          --builder: a builder topic's, whose plan has parts
//   run --brief <file> [--out <file>]                      run the brief as the skeptic role's
//                                                          one-shot (skeptic-run.ts) and print
//                                                          its answer
//   move                                                   once per machine, on a hub-backed project:
//                                                          this machine's old folder to the hub
//                                                          (skeptic-move.ts), each renumbered id and
//                                                          the count printed
//   gate <topic>                                           exit 0: the design review is retired, so
//                                                          nothing waits on it (`risa start`'s call stays)
//
// The design kind is retired: `record --kind design` and `brief design` refuse, naming the
// plan pass (DESIGN_RETIRED); old design records stay, unread.
// A code record's and brief's --round must be the tip's (codeRound: 2 for a tip past blockers
// since the topic's last landing, else 1 (a tip past a go is a new round 1, or a fix's round 2), 3 for one descending
// from a round-2 blockers tip since, never 4: the user's call); a round-2 brief after two
// round-2 blockers is refused, naming the override or a replan.
// The directory is RISA_SKEPTIC_DIR (`risa skeptic` and `risa prompt` set the main checkout's
// .loops/.skeptic). The topic and session default to what `risa skeptic record` passes as
// --here-topic and --here-session.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutRoot, loadConfig, toolCmd } from "../config/config.ts";
import { DocError, roleDoc } from "../roles/door.ts";
import { hotfixOf, hotfixRecord } from "../landing/land-target.ts";
import { isMain } from "../shared/is-main.mjs";
import { runningTopics } from "./card-gate.ts";
import { cardGoals, parseGoals } from "./card-goals.ts";
import { lastAnswer } from "./last-answer.ts";
import { readCard } from "./card-section.ts";
import { fixDiff, gitOut, trunkRef } from "./code-diff.ts";
import {
  DESIGN_RETIRED,
  SkepticError,
  codeBriefBase,
  codeBriefRefusal,
  codeReviewedBelow,
  codeRoundRefusal,
  blockerLines,
  formatRecords,
  hubProject,
  listRecords,
  parseFindings,
  readRules,
  recordVerdict,
} from "./skeptics.ts";
import { briefParts, codeParts, codeSlices, idsIn, joinParts, planChecklist } from "./skeptic-briefs.ts";
import { formatMove, moveSkeptics } from "./skeptic-move.ts";
import { runSkeptic } from "./skeptic-run.ts";
import type { ItemText } from "./skeptic-briefs.ts";
import type { Finding } from "./skeptics.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const fail: (msg: string) => never = ((msg: string) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(1);
}) as (msg: string) => never;

const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

/** Run the backlog command where this runs; its stdout, or null (with orNull) on a failure. */
const backlog = (args: string[], { orNull = false } = {}) => {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 0) return r.stdout;
  if (orNull) return null;
  fail(`${toolCmd.backlog} ${args.join(" ")}: ${(r.stderr || r.error?.message || "failed").trim()}`);
};

/**
 * A topic's plan or PRD text as `plans show` prints it (its home: the store, else the main
 * checkout at REF, HEAD by default), or null.
 */
const planOf = (topic: string, kind: string, ref?: string) =>
  backlog(["plans", "show", topic, kind, ...(ref ? ["--ref", ref] : [])], { orNull: true });

const dirOf = () =>
  process.env.RISA_SKEPTIC_DIR || fail(`RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);

type Valued =
  | "kind"
  | "verdict"
  | "why"
  | "option"
  | "question"
  | "tip"
  | "action"
  | "slice"
  | "trigger"
  | "topic"
  | "session"
  | "here-topic"
  | "here-session"
  | "round"
  | "pass"
  | "findings"
  | "brief"
  | "out"
  | "evidence"
  | "earlier";
type Flag = "defaults" | "waits" | "json" | "parts" | "builder";
type Opts = { offer: string[] } & Partial<Record<Valued, string>> & Partial<Record<Flag, boolean>>;

function parse(argv: string[], valued: string[], flags: string[] = []) {
  const opts: Opts = { offer: [] };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      if (name === "offer") opts.offer.push(v);
      else (opts as Record<string, unknown>)[name] = v;
    } else if (name && flags.includes(name)) (opts as Record<string, unknown>)[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

function record(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    [
      "kind",
      "verdict",
      "why",
      "option",
      "question",
      "offer",
      "tip",
      "action",
      "slice",
      "trigger",
      "topic",
      "session",
      "here-topic",
      "here-session",
      "round",
      "pass",
      "findings",
    ],
    ["defaults", "waits"],
  );
  if (rest.length) fail(`skeptic record: unexpected ${rest.join(" ")} (quote the text)`);
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  const topic = opts.topic || opts["here-topic"];
  if (opts.kind === "design") fail(`${DESIGN_RETIRED}; nothing recorded`);
  if (opts.round != null && opts.kind !== "code") fail("--round is a code verdict's");
  if (opts.pass != null && opts.kind !== "plan") fail("--pass is a plan verdict's");
  if (opts.pass != null && opts.pass !== "1" && opts.pass !== "2")
    fail("a plan verdict's --pass is 1 or 2: there is no third pass");
  if (opts.kind === "code" && topic && opts.round != null && /^[0-9a-f]{40}$/.test(opts.tip ?? "")) {
    const refused = codeRoundRefusal(dirOf(), topic, opts.tip as string, repoHere(), opts.round);
    if (refused) fail(`${refused.message}; nothing recorded`);
  }
  const round = opts.kind === "code" && opts.round != null ? Number(opts.round) : null;
  if (opts.findings != null && opts.kind !== "code") fail("--findings is a code verdict's");
  if (opts.kind === "code" && (opts.verdict === "go" || opts.verdict === "blockers") && opts.findings == null)
    fail("a code go or blockers records the skeptic's whole answer: --findings <its file>; nothing recorded");
  // Of an answer given twice, the last (RISA-4789).
  const answer = opts.findings == null ? null : lastAnswer(readAnswer(opts.findings));
  const findings = answer === null ? null : parseFindings(answer);
  // The slices the code brief listed, each with its model: a blocker names one (RISA-2117).
  const { shown: listed, parts } =
    findings && topic && opts.tip ? briefSlices(topic, opts.tip) : { shown: [], parts: false };
  const goals =
    answer !== null && topic && opts.tip
      ? parseGoals(answer, goalsAt(topic, opts.tip), opts.verdict as string)
      : [];
  const r = recordVerdict(dirOf(), {
    kind: opts.kind as string,
    verdict: opts.verdict as string,
    why: opts.why as string,
    topic:
      opts.topic || opts["here-topic"] || fail("skeptic record needs --topic <topic> outside a worktree"),
    session: opts.session || process.env.RISA_SESSION || opts["here-session"] || null,
    option: opts.option ?? null,
    tip: opts.tip ?? null,
    action: opts.action ?? null,
    question: opts.question ?? null,
    offers: opts.offer,
    askerClass: opts.defaults ? "defaults" : opts.waits ? "waits" : null,
    slice: opts.slice ?? null,
    trigger: opts.trigger ?? null,
    round,
    pass: opts.pass != null ? Number(opts.pass) : null,
    findings,
    goals,
    slices: listed.length ? listed.map((sl) => sl.n) : null,
    repo: opts.kind === "code" && opts.verdict === "override" ? repoHere() : null,
  });
  console.log(r.id);
  if (r.kind === "code" && r.verdict === "blockers")
    for (const line of blockerLines(r.findings as Finding[], parts ? null : listed, r.topic))
      console.log(line);
}

/** The skeptic's answer file, or a failure naming it. */
const readAnswer = (file: string) => {
  if (!existsSync(file)) fail(`--findings ${file}: no such file; nothing recorded`);
  return readFileSync(file, "utf8");
};

function list(argv: string[]) {
  const { opts, rest } = parse(argv, ["topic"], ["json"]);
  if (rest.length) fail(`skeptic: unexpected ${rest.join(" ")}`);
  const records = listRecords(dirOf(), { topic: opts.topic });
  console.log(opts.json ? JSON.stringify(records, null, 2) : formatRecords(records));
}

async function run(argv: string[]) {
  const { opts, rest } = parse(argv, ["brief", "out"]);
  if (rest.length || !opts.brief) fail(`usage: ${toolCmd.prd} skeptic run --brief <file> [--out <file>]`);
  const answer = await runSkeptic({ brief: opts.brief, out: opts.out, cwd: process.cwd() });
  process.stdout.write(`${answer.trimEnd()}\n`);
}

/** This machine's old records to the project's hub (skeptic-move.ts). */
function move(argv: string[]) {
  const { rest } = parse(argv, []);
  if (rest.length) fail(`usage: ${toolCmd.prd} skeptic move`);
  const dir = dirOf();
  const project = hubProject({ dir });
  if (!project) fail(`this project's skeptic records aren't on the hub: they stay in ${dir}; nothing moved`);
  console.log(formatMove(moveSkeptics({ dir, project })));
}

/** The design review is retired: every topic may start by it (`risa start` still calls this). */
function gate(argv: string[]) {
  const { rest } = parse(argv, []);
  if (rest.length !== 1) fail(`usage: ${toolCmd.prd} skeptic gate <topic>`);
}

/**
 * TOPIC's PRD in the worktree this runs in (a repo topic's PRD is only there and on its
 * plan branch, card-gate), or null when it has none there.
 */
const prdHere = (topic: string, config: Record<string, any>) => {
  const file = join(checkoutRoot(process.cwd()) ?? process.cwd(), config.paths.plans, `${topic}-prd.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

/** TOPIC's PRD: the worktree's copy, else its home's; null with none. */
const prdOf = (topic: string, config: Record<string, any>) => prdHere(topic, config) ?? planOf(topic, "prd");

/** The goals a code review answers: those of the card in PRD, for a PLAN in parts alone. */
const codeGoals = (plan: string | null, prd: string | null): string[] =>
  codeParts(plan) && prd ? cardGoals(readCard(prd)?.text ?? "") : [];

/** The goals TOPIC's code brief at TIP lists. */
const goalsAt = (topic: string, tip: string): string[] => {
  const { config } = loadConfig();
  if (isHotfix(topic, config)) return [];
  const plan = planOf(topic, "plan", tip);
  return codeParts(plan) ? codeGoals(plan, prdOf(topic, config)) : [];
};

function goals(argv: string[]) {
  const { opts, rest } = parse(argv, ["topic", "tip"]);
  if (rest.length || !opts.topic || !opts.tip)
    fail(`usage: ${toolCmd.prd} skeptic goals --topic <t> --tip <sha>`);
  // No plan reads as no goals, which would hide a failed read.
  if (planOf(opts.topic, "plan", opts.tip) === null)
    fail(`can't read ${opts.topic}'s plan at ${opts.tip.slice(0, 7)}, so nor its card's goals`);
  console.log(JSON.stringify(goalsAt(opts.topic, opts.tip)));
}

const BUILDER = join(import.meta.dirname, "../sessions/builder-topic.ts");

/** Whether TOPIC is a builder's: builder-topic.ts, a child, so `gate` and the rest load no backlog module. */
const isBuilder = (topic: string) => {
  const r = spawnSync(process.execPath, [BUILDER, topic, mainOf(repoHere(), topic)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (r.status !== 0) fail(`builder-topic.ts ${topic}: ${r.error?.message || `exit ${r.status}`}`);
  return r.stdout.trim() === "true";
};

/** The checkout this runs in: where a code record's tip is read. */
const repoHere = () => checkoutRoot(process.cwd()) ?? process.cwd();

/**
 * The merges' subjects in base..tip, which pick the slices a code brief inlines (RISA-2808);
 * null when git can't read them, and the brief says so.
 */
const mergeSubjectsOf = (repo: string, base: string | null | undefined, tip: string) => {
  const merges = base == null ? null : gitOut(repo, "log", "--merges", "--format=%s", `${base}..${tip}`);
  return merges == null ? null : merges.split("\n").filter(Boolean);
};

/** REPO's main checkout. */
const mainOf = (repo: string, topic: string) =>
  (gitOut(repo, "worktree", "list", "--porcelain") ?? "").match(/^worktree (.+)$/m)?.[1] ??
  fail(`can't find the main checkout of ${repo} for ${topic}`);

const REDO = join(import.meta.dirname, "../sessions/slice-redo.ts");

/**
 * TOPIC's slice rerun model (slice-redo.ts's `model` CLI, a child),
 * read from REPO's main checkout: opus once rerun, else null. A failure fails the command.
 */
const rerunOf = (repo: string, topic: string): ((n: number) => string | null) => {
  const main = mainOf(repo, topic);
  return (n: number) => {
    const r = spawnSync(process.execPath, [REDO, "model", main, topic, String(n)], { encoding: "utf8" });
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status !== 0)
      fail(`slice-redo.ts model ${topic} ${n}: ${(r.error?.message || `exit ${r.status}`).trim()}`);
    return r.stdout.trim() || null;
  };
};

/**
 * Where TOPIC's code brief at TIP starts, which its diff and its merge list both read: the
 * latest go's tip past a go (`from`, codeBriefBase, RISA-3089), else the trunk's ref (`base`).
 * Record's slice check reads the same start, so a blocker names a slice the brief showed (RISA-3136).
 */
const codeBriefStart = (repo: string, topic: string, tip: string, trunk: string) => {
  const base = trunkRef(repo, trunk);
  const from = codeBriefBase(dirOf(), topic, tip, repo, base);
  return { base, from, start: from ?? base };
};

/** Whether TOPIC is the hotfix whose branch is checked out here: its review has no plan. */
const isHotfix = (topic: string, config: Record<string, any>) =>
  hotfixOf(gitOut(repoHere(), "branch", "--show-current")?.trim(), config)?.topic === topic;

/** The slices TOPIC's code brief at TIP lists, each with its model (codeSlices). */
const briefSlices = (topic: string, tip: string) => {
  const repo = repoHere();
  const { config } = loadConfig();
  if (isHotfix(topic, config)) return { shown: [], parts: true };
  const { start } = codeBriefStart(repo, topic, tip, config.branches.trunk);
  const plan = planOf(topic, "plan", tip);
  if (plan == null)
    console.error(
      `${toolCmd.prd}: can't read ${topic}'s plan at ${tip.slice(0, 7)}: no slices listed, so no blocker's slice is checked`,
    );
  // A plan in parts lists no slices: its one builder fixes every blocker (RISA-4686).
  if (codeParts(plan)) return { shown: [], parts: true };
  return {
    ...codeSlices(plan, topic, mergeSubjectsOf(repo, start, tip), rerunOf(repo, topic)),
    parts: false,
  };
};

/**
 * The backlog items the parts PLAN's landing brings name in their headings (codeParts), each as
 * `backlog show` prints it now, or why it can't be read: what a builder's fixes are judged
 * against where there is no PRD (RISA-4689). None for a plan of slices.
 */
async function partItems(plan: string | null): Promise<ItemText[]> {
  const parts = codeParts(plan);
  if (!parts) return [];
  return itemTexts(await idsIn(...parts.shown.map((p) => p.heading)));
}

/**
 * What hotfix TOPIC at TIP set out to fix: its items (its session record's, and those its own
 * commit subjects name) and its commits' messages since the trunk.
 */
async function hotfixAim(topic: string, tip: string, trunk: string) {
  const repo = repoHere();
  const base = trunkRef(repo, trunk);
  const own = (format: string) =>
    (base && gitOut(repo, "log", "--reverse", "--no-merges", `--format=${format}`, `${base}..${tip}`)) ??
    fail(`can't read the commits ${trunk}..${tip.slice(0, 7)} in ${repo}`);
  const { item } = hotfixRecord(topic, mainOf(repo, topic));
  return {
    items: itemTexts(await idsIn(item, own("%s"))),
    messages: own("%B").trim(),
  };
}

/** Each of IDS once, as `backlog show` prints it now, or why it can't be read. */
function itemTexts(ids: string[]): ItemText[] {
  return [...new Set(ids)].map((id) => {
    const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "show", id], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status === 0 && r.stdout.trim()) return { id, text: r.stdout };
    const why = (r.stderr || r.error?.message || `exit ${r.status}`).trim().split("\n")[0]!;
    console.error(`${toolCmd.prd}: the brief goes without ${id}'s text: ${why}`);
    return { id, why };
  });
}

/**
 * A code brief's own part: the round checked against the tip's, a third round-2 refused,
 * and the diff's --stat from the trunk (the local trunk branch, else its origin copy).
 * A PLAN in parts starts past the newest reviewed tip, one with blockers too, and its --stat
 * holds only the branch's own files (fixDiff, the diff file's rule: code-review.ts); so does a HOTFIX's.
 */
function codePart(opts: Opts, config: Record<string, any>, plan: string | null, hotfix: boolean) {
  if (!opts.topic) fail("a code brief names its topic: --topic <t>");
  if (!/^[0-9a-f]{40}$/.test(opts.tip ?? ""))
    fail("a code brief needs the full tip: --tip $(git rev-parse HEAD)");
  if (!/^[1-9][0-9]*$/.test(opts.round ?? "")) fail("a code brief names its round: --round 1, 2 or 3");
  const repo = repoHere();
  const refused = codeRoundRefusal(dirOf(), opts.topic, opts.tip!, repo, opts.round);
  if (refused) fail(refused.message);
  if (opts.round === "2") {
    const third = codeBriefRefusal(dirOf(), opts.topic);
    if (third) fail(third);
  }
  const trunk = config.branches.trunk;
  // A tip past a go reviews only the code since that go (RISA-3089).
  const whole = hotfix || codeParts(plan) !== null;
  const { base, ...sliced } = codeBriefStart(repo, opts.topic, opts.tip!, trunk);
  const reviewed = whole ? codeReviewedBelow(dirOf(), opts.topic, opts.tip!, repo, base) : null;
  const from = whole ? (reviewed?.tip ?? null) : sliced.from;
  const start = whole ? (from ?? base) : sliced.start;
  const diffStat =
    start == null
      ? null
      : whole
        ? fixDiff(repo, base ?? start, opts.tip!, from, { stat: true })
        : gitOut(repo, "diff", "--stat", `${start}...${opts.tip}`);
  if (diffStat == null)
    fail(`can't read git diff --stat ${from ?? trunk}...${opts.tip!.slice(0, 7)} in ${repo}`);
  // Its merge list starts there too: slices merged before the go already have it (RISA-3099).
  const mergeSubjects = mergeSubjectsOf(repo, start, opts.tip!);
  // The running topics' hot files, for the slice rules' code checks (RISA-2117).
  const hot = runningTopics(repo, opts.topic);
  const rerun = rerunOf(repo, opts.topic);
  return {
    tip: opts.tip as string,
    round: Number(opts.round) as 1 | 2 | 3,
    diffStat,
    from,
    fromBlockers: reviewed?.verdict === "blockers",
    earlierGoals: reviewed?.goals ?? [],
    mergeSubjects,
    hot,
    rerun,
  };
}

/** The merged commandments (`risa doc principles`), or a one-line note naming what was missing. */
function commandments(config: Record<string, any>, root: string) {
  try {
    const text = roleDoc("principles", { config, root });
    if (text.trim()) return text;
    return "(the commandments doc, `principles`, is empty: judge without it, and say so in your why line)";
  } catch (e) {
    if (!(e instanceof DocError)) throw e;
    return `(the commandments doc is missing: ${e.message}; judge without it, and say so in your why line)`;
  }
}

async function brief(argv: string[]) {
  const { opts, rest } = parse(argv, ["evidence", "topic", "earlier", "tip", "round"], ["parts"]);
  if (rest.length !== 1)
    fail(
      `usage: ${toolCmd.prd} prompt skeptic ask|land|plan|stall|hard --evidence <file> | code --topic <t> --tip <sha> --round 1|2|3 --evidence <file>`,
    );
  if (rest[0] === "design") fail(DESIGN_RETIRED);
  if ((opts.tip || opts.round) && rest[0] !== "code") fail("--tip and --round are a code brief's");
  if (!opts.evidence) fail("the skeptic's brief needs --evidence <file>");
  let evidence;
  try {
    evidence = readFileSync(opts.evidence, "utf8");
  } catch {
    fail(`can't read the evidence file ${opts.evidence}`);
  }
  let earlier;
  if (opts.earlier) {
    try {
      earlier = readFileSync(opts.earlier, "utf8");
    } catch {
      fail(`can't read the earlier round's file ${opts.earlier}`);
    }
  }
  // The configured project's rules (RISA_CONFIG, else the repo's risa.json).
  const { config, root } = loadConfig();
  const hotfix = rest[0] === "code" && !!opts.topic && isHotfix(opts.topic, config);
  // A code review's slice or part sections are the reviewed tip's (a repo topic's plan amended on its branch).
  const planText = rest[0] === "code" && opts.topic && !hotfix ? planOf(opts.topic, "plan", opts.tip) : null;
  const prd =
    (rest[0] === "plan" || rest[0] === "code") && opts.topic && !hotfix ? prdOf(opts.topic, config) : null;
  const codeInput = async () => {
    const own = codePart(opts, config, planText, hotfix);
    if (!hotfix) {
      const items = prd === null ? await partItems(planText) : [];
      // A builder's landing with neither card nor item is judged against its plan alone: never in silence.
      const itemless = prd === null && !items.length && isBuilder(opts.topic!);
      if (itemless)
        console.error(
          `${toolCmd.prd}: no part of ${opts.topic}'s landing names a backlog item, and it has no PRD: the brief goes without either`,
        );
      return { ...own, items, itemless, goals: codeGoals(planText, prd) };
    }
    const { items, messages } = await hotfixAim(opts.topic!, own.tip, config.branches.trunk);
    return { ...own, items, hotfix: { messages } };
  };
  const code = rest[0] === "code" ? await codeInput() : undefined;
  const plan =
    (rest[0] === "plan" || rest[0] === "code") && opts.topic
      ? {
          topic: opts.topic,
          text: planText,
          prd,
          parts: rest[0] === "plan" && isBuilder(opts.topic),
        }
      : opts.topic
        ? { topic: opts.topic, text: null }
        : undefined;
  const principles = rest[0] === "plan" || rest[0] === "code" ? commandments(config, root) : undefined;
  const parts = briefParts(rest[0] as Parameters<typeof briefParts>[0], {
    evidence,
    rules: readRules(root, config),
    plan,
    earlier,
    code,
    principles,
  });
  process.stdout.write(
    opts.parts
      ? `${JSON.stringify(
          parts.map(({ text: _text, ...chose }) => chose),
          null,
          2,
        )}\n`
      : joinParts(parts),
  );
}

/** The plan skeptic's checklist, as its brief has it: no evidence (RISA-1661). */
function checklist(argv: string[]) {
  const { opts, rest } = parse(argv, [], ["builder"]);
  if (rest.length !== 1 || rest[0] !== "plan")
    fail(`usage: ${toolCmd.prd} skeptic checklist plan [--builder]`);
  const { config, root } = loadConfig();
  readRules(root, config);
  process.stdout.write(`${planChecklist(Boolean(opts.builder))}\n`);
}

/** The command on WORDS; a fault it knows is one line and exit 1. */
export async function skepticCommand(words: string[]): Promise<void> {
  const [cmd, ...argv] = words;
  try {
    if (cmd === "record") record(argv);
    else if (cmd === "brief") await brief(argv);
    else if (cmd === "run") await run(argv);
    else if (cmd === "list") list(argv);
    else if (cmd === "move") move(argv);
    else if (cmd === "gate") gate(argv);
    else if (cmd === "checklist") checklist(argv);
    else if (cmd === "goals") goals(argv);
    else list(words);
  } catch (e) {
    if (e instanceof SkepticError) fail(e.message);
    throw e;
  }
}

if (isMain(import.meta.url)) await skepticCommand(process.argv.slice(2));
