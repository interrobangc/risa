// The card (card-gate): a topic's card is the question filed `risa ask --card` (the ask's
// `card: true`; `unwaited: true` for one no plan waits on, a `no-card-wait` row), and the
// PRD carries it as a `## Card` section this module writes. Everything about a card after it
// is filed lives here, behind a small interface:
//
//   - asksDir(env, cwd), isGo(ask), findCard(dir, topic, { id }), verifyCard and stampCard:
//     card-gate.mjs's (a plan's finish, which Node starts, and `ask --card`, plain Node, reach
//     them without a .ts file).
//   - cardSection(ask, { unwaited }): the section's text: a state line (`Ask a12 · answered:
//     "<answer>"`, or `Ask a12 · not waited (no-card-wait)` with UNWAITED), then the ask's
//     text word for word as a block quote.
//   - readCard(prdText): the `## Card` section's { id, state, answer, text }, or null.
//   - withCard(prdText, section): the PRD with its `## Card` section replaced by SECTION, or
//     SECTION appended at its end; the rest of the text byte for byte.
//
// Command (`risa card`; refusals exit 1 naming what to run next, usage 2):
//   card <topic>              attach the topic's card to `<plans>/<topic>-prd.md` in the
//                             worktree it runs in: answered with a go, or, on a row flagged
//                             `no-card-wait` (`prd list --json`), filed unwaited and unanswered
//   card <topic> --ask <id>   attach question ID, which the user answered with a go (archived
//                             or not): a follow-on released at its checkpoint, a topic planned
//                             before the card mark
//   card <topic> --show       print the PRD's `## Card` section; exit 1 with none
//   card <topic> --answered "<words>" --text-file <file>
//                             a card the user answered in a tab (RISA-2183): file FILE's text as
//                             the topic's card answered WORDS (which must be a go), then attach it
// Save --answered's own card, it writes nothing to any ask. An answered card's "Later, if you want it" parts are filed
// as items in its held follow-on row once it is attached (card-later.ts, RISA-2333), one
// line each; a part it couldn't file exits 1 naming it (the card stays attached; run it
// again once fixed: what is filed already is left).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { queueDir, unfiled } from "../../backlog/backlog-queue.mjs";

import { answerAsk, awaitsAnswer, createAsk, getAsk } from "./asks.mjs";
import { asksDir, findCard as findAsk, isGo, prdRows, stampCard, verifyCard } from "./card-gate.mjs";
import { checkoutRoot, loadConfig, toolCmd } from "../config/config.mjs";
import {
  HEADING,
  NO_CARD_WAIT,
  cardSection,
  oneLine,
  readCard,
  sectionOf,
  withCard,
} from "./card-section.mjs";
import { fileLater, laterOf } from "./card-later.ts";
import { isMain } from "../shared/is-main.mjs";

// The section's text is card-section.mjs's: plain JavaScript, so a script Node starts under
// node_modules (the skeptic's brief) reaches it without a .ts file.
export { HEADING, NO_CARD_WAIT, cardSection, readCard, sectionOf, withCard };
export { asksDir, isGo, stampCard, verifyCard };

/** The topic's card or ask ID (card-gate.mjs's findCard, which `ask --card` reads too). */
export const findCard = (dir: string, topic: string, opts: { id?: string | null } = {}): Ask | null =>
  findAsk(dir, topic, opts);

const BACKLOG = join(import.meta.dirname, "../../backlog/backlog.mjs");

/**
 * The argv of each unfiled entry in the backlog's filing queue, in the main checkout (the
 * first entry of `git worktree list`, as backlog.mjs finds it); [] with no queue folder.
 * An unreadable entry has no argv: it is left out, and WARN gets one line naming its file,
 * since a rerun can't see it and may file its part twice (RISA-2347, RISA-2387).
 */
const queuedArgv = (repo: string, warn: (s: string) => void): string[][] => {
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8" });
  const main = r.status === 0 ? r.stdout.split("\n")[0].replace(/^worktree /, "") : "";
  const dir = main && queueDir(main);
  if (!dir || !existsSync(dir)) return [];
  return unfiled(dir).flatMap((e: { n: number; argv?: unknown; unreadable?: string }) => {
    if (Array.isArray(e.argv)) return [e.argv as string[]];
    warn(
      `card: skipped the filing-queue entry ${join(dir, `f${e.n}.json`)}: it can't be read (${e.unreadable ?? "no argv"}); a rerun may file its part twice`,
    );
    return [];
  });
};

const USAGE =
  'usage: risa card <topic> [--ask <id> | --show | --answered "<the user\'s words>" --text-file <file>]';

/** An ask as the store keeps it (the fields this module reads). */
export interface Ask {
  id: string;
  kind: string;
  topic: string;
  text: string;
  askedAt: string;
  answer?: string | null;
  answeredAt?: string | null;
  defaulted?: boolean;
  doneAt?: string | null;
  card?: boolean;
  unwaited?: boolean;
  /** Stamped by a plan's finish on an unanswered card (card-gate.mjs stampCard). */
  planned?: { at: string } | null;
  archived?: boolean;
}

/** A `## Card` section as read back. */
export interface Card {
  id: string;
  state: "answered" | "not waited";
  /** The answer the state line names; null for "not waited". */
  answer: string | null;
  /** The quoted text. */
  text: string;
}

/** A refusal: the command's exit 1 with its reason. */
class Refusal extends Error {}

/** The registry's rows (card-gate.mjs prdRows, run in REPO); its failure is a refusal. */
const backlogRows = (repo: string): { topic: string; flags?: string[] }[] => {
  try {
    return prdRows(repo);
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
};

/** Why ASK is no go, or null when it is one. */
function whyNoGo(ask: Ask): string | null {
  if (ask.kind !== "question") return `${ask.id} is a report, not a question`;
  if (ask.doneAt && !ask.answeredAt) return `${ask.id} was dismissed unanswered`;
  if (!ask.answeredAt) return `${ask.id} is unanswered`;
  if (ask.defaulted)
    return `${ask.id} was defaulted ("${oneLine(ask.answer ?? "")}"), not answered by the user`;
  if (!isGo(ask)) return `${ask.id} was answered "${oneLine(ask.answer ?? "")}", which is no go`;
  return null;
}

/**
 * File a card the user answered in a tab (RISA-2183): TEXT as TOPIC's card question, answered
 * WORDS as the user's (answerAsk, never settled). Refuses, filing nothing, words that are no go.
 */
function fileAnswered(dir: string, topic: string, text: string, words: string): Ask {
  const why = whyNoGo({
    id: "the card",
    kind: "question",
    topic,
    text,
    askedAt: "",
    answeredAt: "-",
    answer: words,
  });
  if (why)
    throw new Refusal(`${why}: attach only a card the user answered with a go; plan to their answer instead`);
  const filed = createAsk(dir, { kind: "question", topic, text, card: true });
  answerAsk(dir, filed.id, words);
  return getAsk(dir, filed.id) as Ask;
}

/** What `card` attaches for TOPIC: the ask and whether it goes in unwaited; throws a Refusal. */
function chooseCard(
  dir: string,
  topic: string,
  id: string | null,
  rows: () => { topic: string; flags?: string[] }[],
): { ask: Ask; unwaited: boolean } {
  const p = toolCmd.prd;
  const refile = `file the redrafted card (\`${p} ask --card --topic ${topic} --waits …\`) and run \`${p} card ${topic}\` once it is answered`;
  if (id) {
    const ask = findCard(dir, topic, { id });
    if (!ask)
      throw new Refusal(
        `no ask ${id}: name a question the user answered (\`${p} asks\` lists the open ones), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
      );
    // An unanswered --no-wait card on a no-card-wait row attaches as not waited (RISA-2453).
    if (
      awaitsAnswer(ask) &&
      ask.card === true &&
      ask.unwaited === true &&
      (rows().find((r) => r.topic === topic)?.flags ?? []).includes(NO_CARD_WAIT)
    )
      return { ask, unwaited: true };
    const why = whyNoGo(ask);
    if (why)
      throw new Refusal(
        ask.kind === "question" && !ask.answeredAt && !ask.doneAt
          ? `${why}: wait for the user's answer (\`${p} ask --wait ${id}\`), then run \`${p} card ${topic} --ask ${id}\` again`
          : `${why}: name a question the user answered with a go, or ${refile}`,
      );
    return { ask, unwaited: false };
  }
  const ask = findCard(dir, topic);
  if (!ask)
    throw new Refusal(
      `${topic} has no card: file one (\`${p} ask --card --topic ${topic} --waits …\`), name the question the user already answered (\`${p} card ${topic} --ask <id>\`), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  if (awaitsAnswer(ask)) {
    const flags = rows().find((r) => r.topic === topic)?.flags ?? [];
    const wait = `wait for the user's answer (\`${p} ask --wait ${ask.id}\`), then run \`${p} card ${topic}\` again`;
    if (!flags.includes(NO_CARD_WAIT))
      throw new Refusal(
        `${topic}'s card ${ask.id} is unanswered and its row isn't flagged ${NO_CARD_WAIT}: ${wait}`,
      );
    if (ask.unwaited !== true)
      throw new Refusal(
        `${topic}'s card ${ask.id} is unanswered and was filed to be waited on: ${wait}, or file it again with \`--no-wait\``,
      );
    return { ask, unwaited: true };
  }
  const why = whyNoGo(ask);
  if (why) throw new Refusal(`${topic}'s card: ${why}: plan to the answer and ${refile}`);
  return { ask, unwaited: false };
}

interface CommandOpts {
  env?: Record<string, string | undefined>;
  cwd?: string;
  config?: Record<string, any>;
  rows?: () => { topic: string; flags?: string[] }[];
  /** The filing queue's unfiled argv; default: the main checkout's queue (queuedArgv). */
  queued?: () => string[][];
  /** The backlog command (args → its result); default: backlog.mjs run in the checkout. */
  backlog?: (args: string[]) => { status: number | null; stdout: string; stderr: string };
  out?: (s: string) => void;
  err?: (s: string) => void;
}

/** `risa card`; returns the exit code. */
export function cardCommand(args: string[], opts: CommandOpts = {}): number {
  const { env = process.env, cwd = process.cwd(), out = console.log, err = console.error } = opts;
  let topic: string | null = null;
  let id: string | null = null;
  let show = false;
  let words: string | null = null;
  let textFile: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--show") show = true;
    else if (a === "--answered" && args[i + 1] !== undefined) words = args[++i];
    else if (a === "--text-file" && args[i + 1] !== undefined) textFile = args[++i];
    else if (a === "--ask" && args[i + 1] && !args[i + 1].startsWith("-")) id = args[++i];
    else if (!a.startsWith("-") && topic === null) topic = a;
    else {
      err(USAGE);
      return 2;
    }
  }
  if (!topic || (show && id)) {
    err(USAGE);
    return 2;
  }
  if (words !== null || textFile !== null) {
    const why =
      words === null
        ? "--text-file goes with --answered"
        : textFile === null
          ? "--answered needs --text-file <file>: the card as the user saw it"
          : id || show
            ? `--answered files its own card: it goes with neither --ask nor --show`
            : null;
    if (why) {
      err(`${why}\n${USAGE}`);
      return 2;
    }
  }
  try {
    const config = opts.config ?? loadConfig({ env }).config;
    const root = checkoutRoot(cwd) ?? cwd;
    const file = join(root, config.paths.plans, `${topic}-prd.md`);
    const shown = relative(cwd, file) || file;
    if (!existsSync(file))
      throw new Refusal(
        `no PRD at ${shown}: write ${topic}'s PRD in this worktree first, then attach its card`,
      );
    const prd = readFileSync(file, "utf8");
    if (show) {
      const section = sectionOf(prd);
      if (!section)
        throw new Refusal(`${shown} carries no card: \`${toolCmd.prd} card ${topic}\` attaches one`);
      out(section.replace(/\n$/, ""));
      return 0;
    }
    const rows = opts.rows ?? (() => backlogRows(root));
    let answered: Ask | null = null;
    if (words !== null && textFile !== null) {
      const said = words.trim();
      if (!said) throw new Refusal(`--answered needs the user's words: it was given none`);
      const path = resolve(cwd, textFile);
      if (!existsSync(path)) throw new Refusal(`--text-file: no file at ${textFile}`);
      const text = readFileSync(path, "utf8").trim();
      if (!text) throw new Refusal(`--text-file: ${textFile} is empty: it needs the card as the user saw it`);
      answered = fileAnswered(asksDir(env, cwd), topic, text, said);
    }
    const { ask, unwaited } = answered
      ? { ask: answered, unwaited: false }
      : chooseCard(asksDir(env, cwd), topic, id, rows);
    writeFileSync(file, withCard(prd, cardSection(ask, { unwaited })));
    out(`${topic}: card ${ask.id} attached to ${shown} (${unwaited ? "not waited" : "answered"})`);
    const later = laterOf(ask.text);
    if (unwaited || !later.parts.length) return 0;
    const run =
      opts.backlog ??
      ((a: string[]) => {
        const r = spawnSync(process.execPath, [BACKLOG, ...a], { cwd: root, encoding: "utf8" });
        return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
      });
    const queued = opts.queued ?? (() => queuedArgv(root, err));
    const { row, lines, failed } = fileLater({
      topic,
      askId: ask.id,
      later,
      rows: rows(),
      run,
      queued: queued(),
    });
    for (const l of lines) out(`  later: ${l}`);
    if (!failed.length) return 0;
    err(
      `${topic}: card ${ask.id}'s later parts not all filed in ${row}:\n${failed.map((f) => `  ${f}`).join("\n")}\nfile them by hand, or fix the cause and run \`${toolCmd.prd} card ${topic}${id || answered ? ` --ask ${ask.id}` : ""}\` again`,
    );
    return 1;
  } catch (e) {
    if (e instanceof Refusal) {
      err(e.message);
      return 1;
    }
    err(`card: ${e instanceof Error ? e.message : e}`);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = cardCommand(process.argv.slice(2));
