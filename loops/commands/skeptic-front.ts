#!/usr/bin/env node
// skeptic | prompt skeptic: the skeptic's command line. Review (review/door.ts) records, lists, briefs and
// runs; what it is told of a topic is review-facts.ts's to gather.
//
//   record --kind ask|land|plan|stall|hard|code --verdict <v> --why "<one line>"
//          [--option <the decided option>]                  decide
//          [--question <text> [--offer <a>]… --defaults|--waits]   ask, hard: what it judged
//          [--trigger charters|running|sent-back]           hard (Fable's HARD call)
//          [--tip <full sha> --action force|no-review|"decline <thread>"]   land
//          [--tip <full sha> --action past-rounds --as coordinator]   land: a yes (go) or a no to
//                                                          landing that tip past its used-up code review
//                                                          rounds, from the coordinator's own session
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
//          [--model <m>]                                    the model its run says gave the answer
//          [--topic <t>] [--session <s>]                    prints the id
//   [list] [--topic <t>] [--json]                           the verdicts, oldest first
//   brief ask|land|plan|stall|hard --evidence <file>              (prompt skeptic …)
//   brief plan --topic <t> --evidence <file>               adds the PRD's card (the worktree's
//                                                          PRD, else plans show's)
//   brief code --topic <t> --tip <sha> --round 1|2|3 --evidence <file> [--earlier <file>] [--refused <file>]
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
//   order <p-id> [--standing] [--project <name>]           whether that entry of the ledger of the user's words
//                                                          is an order for landings past the review rounds
//                                                          (--standing: any order of theirs) that holds for
//                                                          this project (or that one) now: exit 0, else 1 and why
//   brief plan … --earlier <file>                          pass 2: pass 1's redesign and its answer
//   brief … --parts                                        the brief's parts as JSON (briefParts: each
//                                                          part's name and what it chose, no text)
//   run --kind <ask|land|plan|stall|hard|code> --brief <file> [--topic <t>] [--model <m>]
//       [--out <file>] [--minutes <n>]                     run the brief as a skeptic of its own
//                                                          (skeptic-run.ts): the kind picks its role
//                                                          and agent definition, the topic its row's
//                                                          flags; its model is another program's than
//                                                          the author's unless one is set
//                                                          (skeptic-model.ts), and the next reviewer's
//                                                          where that program is out, said on stderr; its
//                                                          answer on stdout. It ends with no answer
//                                                          after --minutes (RISA_SKEPTIC_MIN, else 30)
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
import { existsSync, readFileSync } from "node:fs";
import {
  DESIGN_RETIRED,
  ANSWER_REFUSED,
  ANSWER_REFUSED_EXIT,
  FULL_SHA,
  PAST_ROUNDS,
  PAST_ROUNDS_MODEL,
  PAST_ROUNDS_SKEPTIC,
  SkepticError,
  briefParts,
  checkReader,
  formatMove,
  formatRecords,
  hubProject,
  joinParts,
  landAnswer,
  listRecords,
  moveSkeptics,
  pastRoundsQuestion,
  planChecklist,
  readRules,
  recordAnswer,
  recordVerdict,
  runSkeptic,
} from "../review/door.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { fixRules } from "../planning/door.ts";
import { isMain } from "../shared/is-main.mjs";
import {
  codeInput,
  commandments,
  goalsAt,
  isBuilder,
  isHotfix,
  listedSlices,
  orderRefusal,
  orderRefused,
  planOf,
  prdOf,
  recordsDir,
  repoHere,
  shortReviews,
  speaker,
  standingRefusal,
} from "./review-facts.ts";
import { behindTrunk } from "./plan-behind.ts";
import { reviewFlags, reviewerLaunch } from "./reviewer-launch.ts";

const fail: (msg: string) => never = ((msg: string) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(1);
}) as (msg: string) => never;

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
  | "earlier"
  | "refused"
  | "model"
  | "minutes"
  | "as"
  | "past-rounds"
  | "project";
type Flag = "standing" | "checklist" | "defaults" | "waits" | "json" | "parts" | "builder";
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
      "model",
      "as",
    ],
    ["defaults", "waits"],
  );
  if (rest.length) fail(`skeptic record: unexpected ${rest.join(" ")} (quote the text)`);
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  const { record: r, lines } = recordAnswer(
    {
      kind: opts.kind as string,
      verdict: opts.verdict as string,
      why: opts.why as string,
      topic: opts.topic || opts["here-topic"] || null,
      session: opts.session || process.env.RISA_SESSION || opts["here-session"] || null,
      option: opts.option ?? null,
      tip: opts.tip ?? null,
      action: opts.action ?? null,
      question: opts.question ?? null,
      offers: opts.offer,
      askerClass: opts.defaults ? "defaults" : opts.waits ? "waits" : null,
      slice: opts.slice ?? null,
      trigger: opts.trigger ?? null,
      round: opts.round ?? null,
      pass: opts.pass ?? null,
      model: opts.model ?? null,
      reader: opts.as ?? null,
      answer: opts.findings == null ? null : () => readAnswer(opts.findings as string),
    },
    {
      records: recordsDir,
      repo: repoHere,
      listed: listedSlices,
      goals: goalsAt,
      short: shortReviews,
      speaker,
    },
  );
  console.log(r.id);
  for (const line of lines) console.log(line);
}

/** The skeptic's answer file, or a failure naming it. */
const readAnswer = (file: string) => {
  if (!existsSync(file)) fail(`--findings ${file}: no such file; nothing recorded`);
  return readFileSync(file, "utf8");
};

function list(argv: string[]) {
  const { opts, rest } = parse(argv, ["topic"], ["json"]);
  if (rest.length) fail(`skeptic: unexpected ${rest.join(" ")}`);
  const records = listRecords(recordsDir(), { topic: opts.topic });
  console.log(opts.json ? JSON.stringify(records, null, 2) : formatRecords(records));
}

/** The kinds of review a run may be, each with the agent definition its run is held to. */
const RUN_AGENTS = {
  ask: "risa-skeptic",
  land: "risa-skeptic",
  stall: "risa-skeptic",
  hard: "risa-skeptic",
  plan: "risa-plan-skeptic",
  code: "risa-code-skeptic",
} as const;

/** How long a run may take with no `--minutes`, in minutes; RISA_SKEPTIC_MIN sets another. */
const RUN_LIMIT_MIN = 30;

/**
 * One skeptic as a run of its own: the kind picks its role (`code`: the code review's; the rest: the
 * skeptic's) and the agent definition it is held to, the topic gives its row's flags, and review chooses
 * its model: another program's than the author's unless one is set, or that program is out. The choice goes to stderr before the
 * run, the answer to stdout.
 */
async function run(argv: string[]) {
  const { opts, rest } = parse(argv, ["kind", "brief", "out", "topic", "model", "minutes", "past-rounds"]);
  const usage = `usage: ${toolCmd.prd} skeptic run --kind <${Object.keys(RUN_AGENTS).join("|")}> --brief <file> [--topic <t>] [--model <m>] [--out <file>] [--minutes <n>] [--past-rounds <tip> (land)]`;
  const kind = opts.kind as keyof typeof RUN_AGENTS | undefined;
  if (rest.length || !opts.brief || !kind || !Object.hasOwn(RUN_AGENTS, kind)) fail(usage);
  const asked = opts.minutes ?? (process.env.RISA_SKEPTIC_MIN || undefined);
  const minutes = Number(asked ?? RUN_LIMIT_MIN);
  if (!(minutes > 0)) fail(`skeptic run: its limit is minutes above 0, not ${asked}; ${usage}`);
  const pastRounds = opts["past-rounds"] ? pastRoundsAsked(opts, usage) : null;
  const { answer, model } = await runSkeptic({
    brief: opts.brief,
    out: opts.out,
    cwd: process.cwd(),
    agent: RUN_AGENTS[kind as keyof typeof RUN_AGENTS],
    role: kind === "code" ? "review" : "skeptic",
    flags: reviewFlags(opts.topic),
    model: pastRounds?.model ?? opts.model,
    question: pastRounds ? pastRoundsQuestion(pastRounds.topic, pastRounds.tip) : undefined,
    timeLimit: minutes * 60_000,
    launch: () => reviewerLaunch({ kind, topic: opts.topic }),
    say: (line) => console.error(line),
  });
  process.stdout.write(`${answer.trimEnd()}\n`);
  if (!pastRounds)
    return console.error(`skeptic: ${model} gave this answer: record it with --model ${model}`);
  // Recorded here, by the run itself: no session stands between the skeptic and its yes or no (RISA-5627).
  const { topic, tip } = pastRounds;
  const session = process.env.RISA_SESSION || null;
  const reader = PAST_ROUNDS_SKEPTIC;
  const said = {
    ...landAnswer(answer),
    kind: "land",
    action: PAST_ROUNDS,
    topic,
    tip,
    session,
    reader,
    model,
  };
  console.error(`skeptic: ${model} gave this answer, recorded: ${recordVerdict(recordsDir(), said).id}`);
}

/** The topic, the tip and the model of a run on a landing past its review rounds, refused before it costs anything. */
function pastRoundsAsked(opts: Opts, usage: string) {
  const { topic, "past-rounds": tip = "", model = PAST_ROUNDS_MODEL } = opts;
  if (opts.kind !== "land" || !topic)
    return fail(`--past-rounds is a land skeptic's, with --topic; ${usage}`);
  if (!FULL_SHA.test(tip)) return fail("--past-rounds needs the full tip it judges");
  checkReader({ action: PAST_ROUNDS, reader: PAST_ROUNDS_SKEPTIC, model });
  return { topic, tip, model };
}

/** This machine's old records to the project's hub (skeptic-move.ts). */
function move(argv: string[]) {
  const { rest } = parse(argv, []);
  if (rest.length) fail(`usage: ${toolCmd.prd} skeptic move`);
  const dir = recordsDir();
  const project = hubProject({ dir });
  if (!project) fail(`this project's skeptic records aren't on the hub: they stay in ${dir}; nothing moved`);
  console.log(formatMove(moveSkeptics({ dir, project })));
}

/** The design review is retired: every topic may start by it (`risa start` still calls this). */
function gate(argv: string[]) {
  const { rest } = parse(argv, []);
  if (rest.length !== 1) fail(`usage: ${toolCmd.prd} skeptic gate <topic>`);
}

async function order(argv: string[]) {
  const { opts, rest } = parse(argv, ["project"], ["standing"]);
  const [id, ...more] = rest;
  if (!id || more.length)
    return fail(`usage: ${toolCmd.prd} skeptic order <p-id> [--standing] [--project <name>]`);
  const rule = opts.standing ? standingRefusal : orderRefusal;
  const why = await orderRefused(id, { rule, project: opts.project });
  if (why) fail(why);
}

function goals(argv: string[]) {
  const { opts, rest } = parse(argv, ["topic", "tip"]);
  if (rest.length || !opts.topic || !opts.tip)
    fail(`usage: ${toolCmd.prd} skeptic goals --topic <t> --tip <sha>`);
  // No plan reads as no goals, which would hide a failed read.
  if (planOf(opts.topic, "plan", opts.tip) === null)
    fail(`can't read ${opts.topic}'s plan at ${opts.tip.slice(0, 7)}, so nor its card's goals`);
  console.log(JSON.stringify(goalsAt(opts.topic, opts.tip)));
}

/** The text of FILE, or a failure saying WHAT can't be read. */
const textOf = (file: string, what: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return fail(`can't read the ${what} ${file}`);
  }
};

/** The topic, tip and round a code brief names. */
function codeAsked({ topic, tip, round }: Opts) {
  if (!topic) fail("a code brief names its topic: --topic <t>");
  if (!/^[0-9a-f]{40}$/.test(tip ?? "")) fail("a code brief needs the full tip: --tip $(git rev-parse HEAD)");
  if (!/^[1-9][0-9]*$/.test(round ?? "")) fail("a code brief names its round: --round 1, 2 or 3");
  return { topic, tip: tip!, round: round! };
}

/** Said on stderr, as the brief goes to a file: a plan is judged against the trunk as it is now. */
const sayBehind = (config: Record<string, any>) => {
  for (const line of behindTrunk(process.cwd(), config.branches.trunk)) console.error(line);
};

/** What TOPIC's plan is judged by, for its planner to write to: nothing else, and no evidence is needed. */
function checklist(kind: string | undefined, { topic, evidence }: Opts) {
  if (kind !== "plan" || !topic || evidence)
    fail(`usage: ${toolCmd.prd} prompt skeptic plan --topic <t> --checklist`);
  const { config, root } = loadConfig();
  // The rules are read as the brief reads them, so a store that can't be read says so here too.
  if (config.paths.preferences) readRules(root, fixRules, config);
  sayBehind(config);
  console.log(planChecklist(isBuilder(topic)));
}

async function brief(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    ["evidence", "topic", "earlier", "refused", "tip", "round"],
    ["parts", "checklist"],
  );
  if (rest.length !== 1)
    fail(
      `usage: ${toolCmd.prd} prompt skeptic ask|land|plan|stall|hard --evidence <file> | code --topic <t> --tip <sha> --round 1|2|3 --evidence <file> | plan --topic <t> --checklist`,
    );
  if (opts.checklist) return checklist(rest[0], opts);
  if (rest[0] === "design") fail(DESIGN_RETIRED());
  if ((opts.tip || opts.round) && rest[0] !== "code") fail("--tip and --round are a code brief's");
  if (opts.refused && rest[0] !== "code") fail("--refused is a code brief's");
  if (!opts.evidence) fail("the skeptic's brief needs --evidence <file>");
  const evidence = textOf(opts.evidence, "evidence file");
  const earlier = opts.earlier ? textOf(opts.earlier, "earlier round's file") : undefined;
  const refused = opts.refused ? textOf(opts.refused, "refused answer's file") : undefined;
  // The configured project's rules (RISA_CONFIG, else the repo's risa.json).
  const { config, root } = loadConfig();
  if (rest[0] === "plan") sayBehind(config);
  const hotfix = rest[0] === "code" && !!opts.topic && isHotfix(opts.topic, config);
  // A code review's slice or part sections are the reviewed tip's (a repo topic's plan amended on its branch).
  const planText = rest[0] === "code" && opts.topic && !hotfix ? planOf(opts.topic, "plan", opts.tip) : null;
  const prd =
    (rest[0] === "plan" || rest[0] === "code") && opts.topic && !hotfix ? prdOf(opts.topic, config) : null;
  const code =
    rest[0] === "code"
      ? await codeInput(codeAsked(opts), config, { plan: planText, prd, hotfix })
      : undefined;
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
  const rules = readRules(root, fixRules, config);
  // On this call: it loads the backlog, which the gate every start runs does without.
  const { hotfixOpening, otherOrders } = await import("./order-facts.ts");
  if (code?.hotfix) code.hotfix.opening = hotfixOpening(opts.topic!);
  const others = principles === undefined ? undefined : otherOrders(config, rules.preferences);
  const parts = briefParts(rest[0] as Parameters<typeof briefParts>[0], {
    evidence,
    rules,
    orders: others,
    plan,
    earlier,
    refused,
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

/** The command on WORDS; a fault it knows is one line and exit 1, one of a reviewer's own answer ANSWER_REFUSED_EXIT. */
export async function skepticCommand(words: string[]): Promise<void> {
  const [cmd, ...argv] = words;
  try {
    if (cmd === "record") record(argv);
    else if (cmd === "brief") await brief(argv);
    else if (cmd === "run") await run(argv);
    else if (cmd === "list") list(argv);
    else if (cmd === "move") move(argv);
    else if (cmd === "gate") gate(argv);
    else if (cmd === "goals") goals(argv);
    else if (cmd === "order") await order(argv);
    else list(words);
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    if (e.code !== ANSWER_REFUSED) fail(e.message);
    console.error(`${toolCmd.prd}: ${e.message}`);
    process.exit(ANSWER_REFUSED_EXIT);
  }
}

if (isMain(import.meta.url)) await skepticCommand(process.argv.slice(2));
