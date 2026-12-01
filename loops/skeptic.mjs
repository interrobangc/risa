#!/usr/bin/env node
// skeptic | prompt skeptic: the skeptic's command line (the store, the
// checker and the brief are skeptics.mjs).
//
//   record --kind ask|land|plan|design|stall|hard --verdict <v> --why "<one line>"
//          [--option <the decided option>]                  decide
//          [--question <text> [--offer <a>]… --defaults|--waits]   ask, hard: what it judged
//          [--trigger charters|running|sent-back]           hard (Fable's HARD call)
//          [--tip <full sha> --action force|no-review|"decline <thread>"]   land
//          [--slice <n> --defaults|--waits]                 stall (--waits: a never-list step, only ask)
//          [--topic <t>] [--session <s>]                    prints the id
//   [list] [--topic <t>] [--json]                           the verdicts, oldest first
//   brief ask|land|plan|stall|hard --evidence <file>              (prompt skeptic …)
//   brief design --topic <t> --evidence <file>             a design topic's plan review
//
// A design record also writes onto the topic's registry row (backlog prd set): a go
// sets its review (the hash of the plan text `plans show` prints, the id, today),
// findings or conflict clear it.
// The directory is RISA_SKEPTIC_DIR (prd.sh sets the main checkout's
// .loops/.skeptic). The topic and session default to what prd.sh passes as
// --here-topic and --here-session.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, toolCmd } from "./config.mjs";
import {
  SkepticError,
  formatRecords,
  listRecords,
  planHash,
  readRules,
  recordVerdict,
  skepticBrief,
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
    ],
    ["defaults", "waits"],
  );
  if (rest.length) fail(`skeptic record: unexpected ${rest.join(" ")} (quote the text)`);
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  // A design go is bound to the plan's text as it is now: read it before recording.
  const topic = opts.topic || opts["here-topic"];
  const plan = opts.kind === "design" && opts.verdict === "go" && topic ? planOf(topic, "plan") : null;
  if (opts.kind === "design" && opts.verdict === "go" && topic && !plan?.trim())
    fail(`a design go needs ${topic}'s plan, and ${toolCmd.backlog} plans show finds none`);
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
  });
  if (r.kind === "design") {
    const row = JSON.parse(backlog(["prd", "show", r.topic, "--json"]));
    if (r.verdict === "go") backlog(["prd", "set", r.topic, `review=${planHash(plan)} ${r.id} ${today()}`]);
    else if (row.review) backlog(["prd", "set", r.topic, "review=—"]);
  }
  console.log(r.id);
}

function list(argv) {
  const { opts, rest } = parse(argv, ["topic"], ["json"]);
  if (rest.length) fail(`skeptic: unexpected ${rest.join(" ")}`);
  const records = listRecords(dirOf(), { topic: opts.topic });
  console.log(opts.json ? JSON.stringify(records, null, 2) : formatRecords(records));
}

function brief(argv) {
  const { opts, rest } = parse(argv, ["evidence", "topic"]);
  if (rest.length !== 1)
    fail(
      `usage: ${toolCmd.prd} prompt skeptic ask|land|plan|stall|hard --evidence <file> | design --topic <t> --evidence <file>`,
    );
  if (!opts.evidence) fail("the skeptic's brief needs --evidence <file>");
  let evidence;
  try {
    evidence = readFileSync(opts.evidence, "utf8");
  } catch {
    fail(`can't read the evidence file ${opts.evidence}`);
  }
  // The configured project's rules (RISA_CONFIG, else the repo's risa.json).
  const { config, root } = loadConfig();
  const plan =
    rest[0] === "design" && opts.topic
      ? {
          topic: opts.topic,
          text: planOf(opts.topic, "plan"),
          prd: planOf(opts.topic, "prd"),
        }
      : opts.topic
        ? { topic: opts.topic, text: null }
        : undefined;
  process.stdout.write(skepticBrief(rest[0], { evidence, rules: readRules(root, config), plan }));
}

const [cmd, ...argv] = process.argv.slice(2);
try {
  if (cmd === "record") record(argv);
  else if (cmd === "brief") brief(argv);
  else if (cmd === "list") list(argv);
  else list(process.argv.slice(2));
} catch (e) {
  if (e instanceof SkepticError) fail(e.message);
  throw e;
}
