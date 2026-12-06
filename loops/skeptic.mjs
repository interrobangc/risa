#!/usr/bin/env node
// skeptic | prompt skeptic: the skeptic's command line (the store, the
// checker and the brief are skeptics.mjs).
//
//   record --kind ask|land|plan|design|stall|hard|code --verdict <v> --why "<one line>"
//          [--option <the decided option>]                  decide
//          [--question <text> [--offer <a>]… --defaults|--waits]   ask, hard: what it judged
//          [--trigger charters|running|sent-back]           hard (Fable's HARD call)
//          [--tip <full sha> --action force|no-review|"decline <thread>"]   land
//          [--slice <n> --defaults|--waits]                 stall (--waits: a never-list step, only ask)
//          [--tip <full sha> --round 1|2]                   code (go, blockers; override: --tip, its
//                                                          why naming the urgent item's backlog id)
//          [--topic <t>] [--session <s>]                    prints the id
//   [list] [--topic <t>] [--json]                           the verdicts, oldest first
//   brief ask|land|plan|stall|hard --evidence <file>              (prompt skeptic …)
//   brief plan --topic <t> --evidence <file>               adds the PRD's card (the worktree's
//                                                          PRD, else plans show's)
//   brief design --topic <t> --evidence <file>             a design topic's plan review
//   brief code --topic <t> --tip <sha> --round 1|2 --evidence <file> [--earlier <file>]
//                                                          a topic wave's code review: the card, the plan's
//                                                          slice headings, git diff --stat <trunk>...<tip>
//   brief plan|design … --earlier <file>                   a later round: the last one's findings and fixes
//   brief design … [--by-user]                             prints its round on stderr (RISA-1598); past
//                                                          the third, refused (exit 1) unless an ask on
//                                                          the topic was answered since the last findings,
//                                                          or --by-user
//   checklist plan                                         the plan skeptic's checklist (the brief's
//                                                          What to look for), for the planner's prompt
//   gate <topic>                                           exit 0 when the topic may start: not
//                                                          flagged design, or its row's go is for its
//                                                          plan as it is; else 1, the reason printed
//                                                          (prd.sh start, RISA-1412)
//
// A design record also writes onto the topic's registry row (backlog prd set): a go
// sets its review (the hash of the plan text `plans show` prints, the id, today),
// findings or conflict clear it. A design record takes --hash <h>, the hash its brief
// printed: a go whose hash isn't the current plan's is refused and records nothing. It
// keeps its round; a third findings in a row prints, on stderr, that they're the user's.
// A code record's and brief's --round must be the tip's (codeRound: 1 for the first review
// since the topic's last landing, 2 for a tip descending from one since); a round-2 brief
// after two round-2 blockers is refused, naming the override or a replan.
// The asks are RISA_ASKS_DIR's, else the .asks beside RISA_SKEPTIC_DIR.
// The directory is RISA_SKEPTIC_DIR (prd.sh sets the main checkout's
// .loops/.skeptic). The topic and session default to what prd.sh passes as
// --here-topic and --here-session.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkoutRoot, loadConfig, toolCmd } from "./config.mjs";
import { listAsks } from "./asks.mjs";
import { designBlock, designFindings } from "./dispatch-pick.mjs";
import {
  DESIGN_ROUNDS,
  SkepticError,
  codeBriefRefusal,
  codeRoundRefusal,
  designRound,
  designRoundCheck,
  formatRecords,
  listRecords,
  planChecklist,
  planHash,
  readRules,
  recordVerdict,
  skepticBrief,
  userFindingsLine,
} from "./skeptics.mjs";

const fail = (msg) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(1);
};

const BACKLOG = join(import.meta.dirname, "../backlog/backlog.mjs");

/** Run the backlog command where this runs; its stdout, or null (with orNull) on a failure. */
const backlog = (args, { orNull = false } = {}) => {
  const r = spawnSync(process.execPath, [BACKLOG, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 0) return r.stdout;
  if (orNull) return null;
  fail(`${toolCmd.backlog} ${args.join(" ")}: ${(r.stderr || r.error?.message || "failed").trim()}`);
};

/** A topic's plan or PRD text as `plans show` prints it (its home: the store or the trunk), or null. */
const planOf = (topic, kind) => backlog(["plans", "show", topic, kind], { orNull: true });

const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const dirOf = () =>
  process.env.RISA_SKEPTIC_DIR || fail(`RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);

function parse(argv, valued, flags = []) {
  const opts = { offer: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      if (name === "offer") opts.offer.push(v);
      else opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

function record(argv) {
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
      "hash",
      "round",
    ],
    ["defaults", "waits"],
  );
  if (rest.length) fail(`skeptic record: unexpected ${rest.join(" ")} (quote the text)`);
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  // A design go is bound to the plan's text as it is now, and to the one its brief showed
  // (--hash): read it before recording, and refuse a go when the plan changed since.
  const topic = opts.topic || opts["here-topic"];
  if (opts.hash && opts.kind !== "design")
    fail("--hash is a design verdict's: the plan hash its brief printed");
  const design = opts.kind === "design" && topic;
  const plan = design ? planOf(topic, "plan") : null;
  const hash = plan?.trim() ? planHash(plan) : null;
  if (design && opts.verdict === "go") {
    if (!hash) fail(`a design go needs ${topic}'s plan, and ${toolCmd.backlog} plans show finds none`);
    if (!opts.hash)
      fail(`a design go takes --hash <h>: the plan hash its brief printed (${topic}'s is ${hash} now)`);
    if (opts.hash !== hash)
      fail(
        `${topic}'s plan changed since the brief (its hash ${opts.hash}, now ${hash}): nothing recorded; brief a fresh review (${toolCmd.prd} prompt skeptic design --topic ${topic})`,
      );
  }
  if (opts.round != null && opts.kind !== "code") fail("--round is a code verdict's");
  if (opts.kind === "code" && topic && opts.round != null && /^[0-9a-f]{40}$/.test(opts.tip ?? "")) {
    const refused = codeRoundRefusal(dirOf(), topic, opts.tip, repoHere(), opts.round);
    if (refused) fail(`${refused}; nothing recorded`);
  }
  const round =
    opts.kind === "design" && topic
      ? designRound(listRecords(dirOf(), { topic })).round
      : opts.kind === "code" && opts.round != null
        ? Number(opts.round)
        : null;
  const r = recordVerdict(dirOf(), {
    kind: opts.kind,
    verdict: opts.verdict,
    why: opts.why,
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
    planHash: design ? (opts.hash ?? hash) : null,
    round,
  });
  if (r.kind === "design") {
    const row = JSON.parse(backlog(["prd", "show", r.topic, "--json"]));
    if (r.verdict === "go") backlog(["prd", "set", r.topic, `review=${hash} ${r.id} ${today()}`]);
    else if (row.review) backlog(["prd", "set", r.topic, "review=—"]);
  }
  console.log(r.id);
  if (r.kind === "design" && r.verdict === "findings" && r.round >= DESIGN_ROUNDS)
    console.error(userFindingsLine(r.topic, r.id));
}

function list(argv) {
  const { opts, rest } = parse(argv, ["topic"], ["json"]);
  if (rest.length) fail(`skeptic: unexpected ${rest.join(" ")}`);
  const records = listRecords(dirOf(), { topic: opts.topic });
  console.log(opts.json ? JSON.stringify(records, null, 2) : formatRecords(records));
}

/** The backlog's lines for a project with no registry: no backlog file, or no PRD table (backlog.prdsHeading). */
const NO_REGISTRY = [/ doesn't exist \(is .* checked out there\?\)$/m, /has no ".+" table$/m];

/** Exit 0 when TOPIC may start by its design review; else print why and exit 1 (RISA-1412). */
function gate(argv) {
  const { rest } = parse(argv, []);
  if (rest.length !== 1) fail(`usage: ${toolCmd.prd} skeptic gate <topic>`);
  const topic = rest[0];
  // No backlog, no registry table or no row for the topic: not a design topic, it starts as
  // before. A registry there but unreadable fails closed (--by-user starts it).
  const { config } = loadConfig();
  const main = process.env.RISA_MAIN;
  if (config.inbox?.planning !== true && main && !existsSync(join(main, config.paths.backlog))) return;
  const shown = spawnSync(process.execPath, [BACKLOG, "prd", "show", topic, "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (shown.status !== 0) {
    const err = (shown.stderr || shown.error?.message || "failed").trim();
    if (NO_REGISTRY.some((re) => re.test(err)) || err.includes(`no PRD row "${topic}"`)) return;
    fail(`${toolCmd.backlog} prd show ${topic} --json: ${err}`);
  }
  const row = JSON.parse(shown.stdout);
  if (!row.flags?.includes("design")) return;
  const plan = planOf(topic, "plan");
  const hash = plan?.trim() ? planHash(plan) : null;
  const findings = designFindings(listRecords(dirOf(), { topic }), hash);
  const why = designBlock(row, { hash, findings });
  if (why) {
    console.log(why);
    process.exit(1);
  }
}

/**
 * TOPIC's PRD in the worktree this runs in (a repo topic's PRD is only there and on its
 * plan branch, card-gate), or null when it has none there.
 */
const prdHere = (topic, config) => {
  const file = join(checkoutRoot(process.cwd()) ?? process.cwd(), config.paths.plans, `${topic}-prd.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

/** The checkout this runs in: where a code record's tip is read. */
const repoHere = () => checkoutRoot(process.cwd()) ?? process.cwd();

/** Git in REPO: its stdout, or null on a failure. */
const gitOut = (repo, ...args) => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};

/**
 * A code brief's own part: the round checked against the tip's, a third round-2 refused,
 * and the diff's --stat from the trunk (the local trunk branch, else its origin copy).
 */
function codePart(opts, config) {
  if (!opts.topic) fail("a code brief names its topic: --topic <t>");
  if (!/^[0-9a-f]{40}$/.test(opts.tip ?? ""))
    fail("a code brief needs the full tip: --tip $(git rev-parse HEAD)");
  if (opts.round !== "1" && opts.round !== "2") fail("a code brief names its round: --round 1 or 2");
  const repo = repoHere();
  const refused = codeRoundRefusal(dirOf(), opts.topic, opts.tip, repo, opts.round);
  if (refused) fail(refused);
  if (opts.round === "2") {
    const third = codeBriefRefusal(dirOf(), opts.topic);
    if (third) fail(third);
  }
  const trunk = config.branches.trunk;
  const base = [trunk, `origin/${trunk}`].find(
    (ref) => gitOut(repo, "rev-parse", "--verify", "-q", ref) != null,
  );
  const diffStat = base == null ? null : gitOut(repo, "diff", "--stat", `${base}...${opts.tip}`);
  if (diffStat == null) fail(`can't read git diff --stat ${trunk}...${opts.tip.slice(0, 7)} in ${repo}`);
  return { tip: opts.tip, round: Number(opts.round), diffStat };
}

function brief(argv) {
  const { opts, rest } = parse(argv, ["evidence", "topic", "earlier", "tip", "round"], ["by-user"]);
  if (rest.length !== 1)
    fail(
      `usage: ${toolCmd.prd} prompt skeptic ask|land|plan|stall|hard --evidence <file> | design --topic <t> --evidence <file> | code --topic <t> --tip <sha> --round 1|2 --evidence <file>`,
    );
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
  const code = rest[0] === "code" ? codePart(opts, config) : undefined;
  const plan =
    rest[0] === "design" && opts.topic
      ? {
          topic: opts.topic,
          text: planOf(opts.topic, "plan"),
          prd: planOf(opts.topic, "prd"),
        }
      : (rest[0] === "plan" || rest[0] === "code") && opts.topic
        ? {
            topic: opts.topic,
            text: rest[0] === "code" ? planOf(opts.topic, "plan") : null,
            prd: prdHere(opts.topic, config) ?? planOf(opts.topic, "prd"),
          }
        : opts.topic
          ? { topic: opts.topic, text: null }
          : undefined;
  if (rest[0] === "design" && opts.topic) rounds(opts.topic, opts["by-user"]);
  process.stdout.write(
    skepticBrief(rest[0], { evidence, rules: readRules(root, config), plan, earlier, code }),
  );
}

/** The plan skeptic's checklist, as its brief has it: no evidence (RISA-1661). */
function checklist(argv) {
  const { rest } = parse(argv, []);
  if (rest.length !== 1 || rest[0] !== "plan") fail(`usage: ${toolCmd.prd} skeptic checklist plan`);
  const { config, root } = loadConfig();
  process.stdout.write(`${planChecklist(readRules(root, config))}\n`);
}

/** A design brief's round on stderr; past the third, refused (RISA-1598). */
function rounds(topic, byUser) {
  const dir = dirOf();
  const records = listRecords(dir, { topic });
  const asks = () => {
    const asksDir = process.env.RISA_ASKS_DIR || join(dirname(dir), ".asks");
    return existsSync(asksDir) ? listAsks(asksDir, { all: true }) : [];
  };
  const past = designRound(records).round > DESIGN_ROUNDS && !byUser;
  const { lines, refuse } = designRoundCheck({ topic, records, asks: past ? asks() : [], byUser });
  for (const line of lines) console.error(line);
  if (refuse) fail(refuse);
}

const [cmd, ...argv] = process.argv.slice(2);
try {
  if (cmd === "record") record(argv);
  else if (cmd === "brief") brief(argv);
  else if (cmd === "list") list(argv);
  else if (cmd === "gate") gate(argv);
  else if (cmd === "checklist") checklist(argv);
  else list(process.argv.slice(2));
} catch (e) {
  if (e instanceof SkepticError) fail(e.message);
  throw e;
}
