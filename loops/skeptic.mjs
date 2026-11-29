#!/usr/bin/env node
// skeptic | prompt skeptic: the skeptic's command line (the store, the
// checker and the brief are skeptics.mjs).
//
//   record --kind ask|land|plan|stall|hard --verdict <v> --why "<one line>"
//          [--option <the decided option>]                  decide
//          [--question <text> [--offer <a>]… --defaults|--waits]   ask, hard: what it judged
//          [--trigger charters|running|sent-back]           hard (Fable's HARD call)
//          [--tip <full sha> --action force|no-review|"decline <thread>"]   land
//          [--slice <n> --defaults|--waits]                 stall (--waits: a never-list step, only ask)
//          [--topic <t>] [--session <s>]                    prints the id
//   [list] [--topic <t>] [--json]                           the verdicts, oldest first
//   brief ask|land|plan|stall|hard --evidence <file>              (prompt skeptic …)
//
// The directory is RISA_SKEPTIC_DIR (prd.sh sets the main checkout's
// .loops/.skeptic). The topic and session default to what prd.sh passes as
// --here-topic and --here-session.
import { loadConfig, toolCmd } from "./config.mjs";
import { readFileSync } from "node:fs";
import {
  SkepticError,
  formatRecords,
  listRecords,
  readRules,
  recordVerdict,
  skepticBrief,
} from "./skeptics.mjs";

const fail = (msg) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(1);
};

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
  console.log(r.id);
}

function list(argv) {
  const { opts, rest } = parse(argv, ["topic"], ["json"]);
  if (rest.length) fail(`skeptic: unexpected ${rest.join(" ")}`);
  const records = listRecords(dirOf(), { topic: opts.topic });
  console.log(opts.json ? JSON.stringify(records, null, 2) : formatRecords(records));
}

function brief(argv) {
  const { opts, rest } = parse(argv, ["evidence"]);
  if (rest.length !== 1)
    fail(`usage: ${toolCmd.prd} prompt skeptic ask|land|plan|stall|hard --evidence <file>`);
  if (!opts.evidence) fail("the skeptic's brief needs --evidence <file>");
  let evidence;
  try {
    evidence = readFileSync(opts.evidence, "utf8");
  } catch {
    fail(`can't read the evidence file ${opts.evidence}`);
  }
  // The configured project's rules (RISA_CONFIG, else the repo's risa.json).
  const { config, root } = loadConfig();
  process.stdout.write(skepticBrief(rest[0], { evidence, rules: readRules(root, config) }));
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
