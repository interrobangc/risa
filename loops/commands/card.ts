// The card (card-gate): a topic's card is the question filed `risa ask --card` (the ask's
// `card: true`; `unwaited: true` for one no plan waits on, a `no-card-wait` row), and the
// PRD carries it as a `## Card` section this command writes, in planning's words. What a card is judged
// by is planning's gate (loops/planning/card-gate.ts), over the asks card-facts.ts hands it.
//
// Command (`risa card`; refusals exit 1 naming what to run next, usage 2):
//   card <topic>              attach the topic's card to `<plans>/<topic>-prd.md` in the
//                             worktree it runs in: answered with a go, or, on a row flagged
//                             `no-card-wait` (`prd list --json`), filed unwaited and unanswered
//   card <topic> --ask <id>   attach question ID, which the user answered with a go (archived
//                             or not): a follow-on released at its checkpoint, a topic planned
//                             before the card mark. `<project>/<id>`: one another project's store on the hub
//                             holds; its answer is read there, never taken from the caller, and a copy
//                             of it is filed here for the gate, once (RISA-6232). Either is refused where
//                             a card of the topic here was answered, or put to the user, after it
//   card <topic> --show       print the PRD's `## Card` section; exit 1 with none
//   card <topic> --answered "<words>" --text-file <file>
//                             a card the user answered in a tab (RISA-2183): file FILE's text as
//                             the topic's card answered WORDS (which must be a go), then attach it
//   … --go "<words>"          the answer is in the user's own words, which you read as a go: WORDS is that
//                             answer whole, and the section says how it was read (RISA-6111)
//   … --row <topic>           file the later parts in that row, not the one the card names (RISA-3280)
// Save --answered's own card, it writes nothing to any ask. An attached card's "Later, if you want it" parts are filed
// as items in its held follow-on row once it is attached (planning's fileLater, RISA-2333), one
// line each; a part it couldn't file exits 1 naming it (the card stays attached; run it
// again once fixed: what is filed already is left).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { unfiledEntries } from "../../backlog/door.ts";
import { answerAsk, changeAsk, createAsk, getAsk } from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { backlogIds, checkoutRoot, loadConfig, toolCmd } from "../config/config.ts";
import "../config/config-or-exit.ts";
import {
  NO_CARD_WAIT,
  cardIn,
  cardSection,
  fileLater,
  findCard,
  isUnread,
  ownWords,
  laterOf,
  oneLine,
  planFile,
  whyNoGo,
  withCard,
  withCopies,
} from "../planning/door.ts";
import type { AskPort, CardAsk } from "../planning/door.ts";
import { factsPaths } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { AwayRefusal, awayMarks } from "./away-answer.ts";
import type { AwayMarks } from "./away-answer.ts";
import { askPort, askWaitCommand, asksDir, prdRows } from "./card-facts.ts";

const BACKLOG = join(import.meta.dirname, "backlog-front.ts");

/**
 * The argv of each unfiled entry in the backlog's filing queue, in the main checkout (the
 * first entry of `git worktree list`, as the backlog finds it); [] with no queue folder.
 * An unreadable entry has no argv: it is left out, and WARN gets one line naming its file,
 * since a rerun can't see it and may file its part twice (RISA-2347, RISA-2387).
 */
const queuedArgv = (repo: string, warn: (s: string) => void): string[][] => {
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: repo, encoding: "utf8" });
  const main = r.status === 0 ? r.stdout.split("\n")[0].replace(/^worktree /, "") : "";
  if (!main) return [];
  return unfiledEntries(main).flatMap((e) => {
    if (e.argv) return [e.argv];
    warn(
      `card: skipped the filing-queue entry ${e.file}: it can't be read (${e.unreadable ?? "no argv"}); a rerun may file its part twice`,
    );
    return [];
  });
};

const USAGE =
  'usage: risa card <topic> [--ask <id>|<project>/<id> | --show | --answered "<the user\'s words>" --text-file <file>] [--go "<their words>"] [--row <topic>]';

/** A refusal: the command's exit 1 with its reason. */
class Refusal extends Error {}

/** The registry's rows (card-facts.ts prdRows, run in REPO); its failure is a refusal. */
const backlogRows = (repo: string): { topic: string; flags?: string[] }[] => {
  try {
    return prdRows(repo);
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
};

/**
 * The user's own words on ASK, where they are read as a go: GO, what the planner gives as those words, is all of
 * them; null without GO. Other words, or an answer that isn't the user's own words, are a Refusal.
 */
function readWords(ask: CardAsk, go: string | null): string | null {
  if (go === null) return null;
  if (!isUnread(ask))
    throw new Refusal(`--go is for an answer to be read, and ${ask.id}'s isn't one: run it without`);
  const own = ownWords({ ...ask });
  if (oneLine(go) !== own)
    throw new Refusal(`--go "${oneLine(go)}" isn't the whole of what the user answered: "${own}"`);
  return own;
}

/** Said after why an answer is no go, where the user's own words may be one. */
const orRead = (ask: CardAsk) =>
  isUnread(ask) ? `: add --go "<their words>" if they approve it, whole; if not,` : ":";

/**
 * File a card the user answered in a tab (RISA-2183): TEXT as TOPIC's card question, answered
 * WORDS as the user's (answerAsk, never settled), or as the session's that accepts cards in away mode. Refuses,
 * filing nothing, words that are no go, and in away mode any other session's.
 */
function fileAnswered(
  dir: string,
  topic: string,
  text: string,
  words: string,
  go: string | null,
  env: NodeJS.ProcessEnv,
): CardAsk {
  const told: CardAsk = {
    id: "the card",
    kind: "question",
    topic,
    text,
    askedAt: "",
    answeredAt: "-",
    answer: words,
    card: true,
  };
  const why = readWords(told, go) === null ? whyNoGo(told) : null;
  if (why)
    throw new Refusal(
      `${why}${orRead(told)} attach only a card the user answered with a go; plan to their answer instead`,
    );
  let marks: AwayMarks;
  try {
    marks = awayMarks({
      main: factsPaths(dir, env).main,
      env,
      card: true,
      answer: words,
    });
  } catch (e) {
    if (e instanceof AwayRefusal) throw new Refusal(`${e.message}; nothing was filed`);
    throw e;
  }
  const filed = createAsk(dir, { kind: "question", topic, text, card: true });
  // The session that accepts cards in away mode gives its own words, not the user's.
  answerAsk(dir, filed.id, words, { ...marks, ...(marks.acceptedBy ? {} : { word: { said: words } }) });
  return getAsk(dir, filed.id) as CardAsk;
}

/** Refuses ASK, answered, where another card of TOPIC here was answered or put to the user after it: theirs is the newer word. */
function refuseOutdated(port: AskPort, topic: string, ask: CardAsk): void {
  if (!ask.answeredAt) return;
  const at = Date.parse(ask.answeredAt);
  const newer = port
    .list(topic)
    .find(
      (a) =>
        a.card === true &&
        a.id !== ask.id &&
        Date.parse((port.awaiting(a) ? a.askedAt : a.answeredAt) ?? "") > at,
    );
  if (!newer) return;
  const what = newer.answeredAt
    ? `was answered "${oneLine(newer.said || (newer.answer ?? ""))}"`
    : "was put to the user";
  throw new Refusal(
    `${ask.id}'s answer is out of date: ${topic}'s card ${newer.id} ${what} after it; go by that one (\`${toolCmd.prd} card ${topic}\`)`,
  );
}

/**
 * The question NAMED `<project>/<id>` in PROJECT's own store, copied into DIR as TOPIC's card; the copy's id. Its
 * answer, and whose it is, are what that store holds, so away mode has no say in it: the user has given it. Refuses,
 * filing nothing, one that is no go. Run again, it finds the copy filed before.
 */
function copyCard(dir: string, topic: string, named: string, go: string | null): string {
  const [project = "", id = ""] = named.split("/");
  const theirs = getAsk({ project }, id) as CardAsk | null;
  if (!theirs) throw new Refusal(`no ask ${named}: ${project} has no such question on the hub`);
  const seen = { ...theirs, id: named };
  refuseOutdated(askPort(dir), topic, seen);
  const why = readWords(seen, go) === null ? whyNoGo(seen) : null;
  if (why) throw new Refusal(`${why}${orRead(seen)} attach only a question the user answered with a go`);
  const { text, options = [], askedAt, answer, answeredAt, said, acceptedBy } = theirs;
  const copy = createAsk(dir, {
    kind: "question",
    topic,
    text,
    options,
    card: true,
    once: `card ${topic} ${named}`,
  });
  // Asked when theirs was, not now: the topic's newest card is told by it.
  const given = {
    askedAt,
    answer,
    answeredAt,
    ...(said ? { said } : {}),
    ...(acceptedBy ? { acceptedBy } : {}),
  };
  // One filed by a run cut off before this has no answer yet.
  if (!getAsk(dir, copy.id)?.answeredAt)
    changeAsk(dir, copy.id, (fresh) =>
      fresh.answeredAt ? null : ({ ...fresh, ...given, copyOf: named } as Ask),
    );
  return copy.id;
}

/** What `card` attaches for TOPIC: the ask and whether it goes in unwaited; throws a Refusal. */
function chooseCard(
  port: AskPort,
  topic: string,
  id: string | null,
  go: string | null,
  rows: () => { topic: string; flags?: string[] }[],
): { ask: CardAsk; unwaited: boolean; read?: string | null } {
  const p = toolCmd.prd;
  const refile = (ask: CardAsk) =>
    `file the redrafted card (\`${p} ask --card --topic ${topic} --waits …${ask.card && isUnread(ask) ? ` --replaces ${ask.id}` : ""}\`) and run \`${p} card ${topic}\` once it is answered`;
  if (id) {
    const ask = findCard(port, topic, { id });
    if (!ask)
      throw new Refusal(
        `no ask ${id}: name a question the user answered (\`${p} asks\` lists the open ones; another project's is <project>/${id}), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
      );
    // An unanswered --no-wait card on a no-card-wait row attaches as not waited (RISA-2453).
    if (
      port.awaiting(ask) &&
      ask.card === true &&
      ask.unwaited === true &&
      (rows().find((r) => r.topic === topic)?.flags ?? []).includes(NO_CARD_WAIT)
    )
      return { ask, unwaited: true };
    refuseOutdated(port, topic, ask);
    const read = readWords(ask, go);
    if (read !== null) return { ask, unwaited: false, read };
    const why = whyNoGo(ask);
    if (why)
      throw new Refusal(
        ask.kind === "question" && !ask.answeredAt && !ask.doneAt
          ? `${why}: wait for the user's answer (\`${askWaitCommand(ask)}\`), then run \`${p} card ${topic} --ask ${id}\` again`
          : `${why}${orRead(ask)} name a question the user answered with a go, or ${refile(ask)}`,
      );
    return { ask, unwaited: false };
  }
  const ask = findCard(port, topic);
  if (!ask)
    throw new Refusal(
      `${topic} has no card: file one (\`${p} ask --card --topic ${topic} --waits …\`), name the question the user already answered (\`${p} card ${topic} --ask <id>\`), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  if (port.awaiting(ask)) {
    const flags = rows().find((r) => r.topic === topic)?.flags ?? [];
    const wait = `wait for the user's answer (\`${askWaitCommand(ask)}\`), then run \`${p} card ${topic}\` again`;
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
  const read = readWords(ask, go);
  if (read !== null) return { ask, unwaited: false, read };
  const why = whyNoGo(ask);
  if (why) throw new Refusal(`${topic}'s card: ${why}${orRead(ask)} plan to the answer and ${refile(ask)}`);
  return { ask, unwaited: false };
}

interface CommandOpts {
  env?: Record<string, string | undefined>;
  cwd?: string;
  config?: Record<string, any>;
  rows?: () => { topic: string; flags?: string[] }[];
  /** The filing queue's unfiled argv; default: the main checkout's queue (queuedArgv). */
  queued?: () => string[][];
  /** The backlog command (args → its result); default: `risa backlog` run in the checkout. */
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
  let row: string | null = null;
  let go: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--show") show = true;
    else if (a === "--answered" && args[i + 1] !== undefined) words = args[++i];
    else if (a === "--text-file" && args[i + 1] !== undefined) textFile = args[++i];
    else if (a === "--go" && args[i + 1] !== undefined) go = args[++i];
    else if (a === "--row" && /^[a-z0-9][a-z0-9-]*$/.test(args[i + 1] ?? "")) row = args[++i];
    else if (a === "--ask" && /^([^-/\s][^/\s]*\/)?[^-/\s][^/\s]*$/.test(args[i + 1] ?? "")) id = args[++i];
    else if (!a.startsWith("-") && topic === null) topic = a;
    else {
      err(USAGE);
      return 2;
    }
  }
  if (!topic || (show && (id || row || go !== null))) {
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
    const file = join(root, planFile(config, topic, "prd"));
    const shown = relative(cwd, file) || file;
    if (!existsSync(file))
      throw new Refusal(
        `no PRD at ${shown}: write ${topic}'s PRD in this worktree first, then attach its card`,
      );
    const prd = readFileSync(file, "utf8");
    if (show) {
      const section = cardIn(prd);
      if (!section)
        throw new Refusal(`${shown} carries no card: \`${toolCmd.prd} card ${topic}\` attaches one`);
      out(section.replace(/\n$/, ""));
      return 0;
    }
    const rows = opts.rows ?? (() => backlogRows(root));
    let answered: CardAsk | null = null;
    if (words !== null && textFile !== null) {
      const said = words.trim();
      if (!said) throw new Refusal(`--answered needs the user's words: it was given none`);
      const path = resolve(cwd, textFile);
      if (!existsSync(path)) throw new Refusal(`--text-file: no file at ${textFile}`);
      const text = readFileSync(path, "utf8").trim();
      if (!text) throw new Refusal(`--text-file: ${textFile} is empty: it needs the card as the user saw it`);
      answered = fileAnswered(asksDir(env, cwd), topic, text, said, go, env as NodeJS.ProcessEnv);
    }
    if (id?.includes("/")) id = copyCard(asksDir(env, cwd), topic, id, go);
    const { ask, unwaited, read } = answered
      ? { ask: answered, unwaited: false, read: go }
      : chooseCard(askPort(asksDir(env, cwd)), topic, id, go, rows);
    withCopies(root, topic, () =>
      writeFileSync(file, withCard(readFileSync(file, "utf8"), cardSection(ask, { unwaited, read }))),
    );
    out(`${topic}: card ${ask.id} attached to ${shown} (${unwaited ? "not waited" : "answered"})`);
    // An unwaited card's parts too (RISA-3000): the row is held, so they wait for the user's pick all the same.
    const ids = backlogIds(config).lookupPattern;
    const later = laterOf(ask.text, ids);
    if (row) later.row = row;
    if (!later.parts.length) return 0;
    const run =
      opts.backlog ??
      ((a: string[]) => {
        const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, ...a], {
          cwd: root,
          encoding: "utf8",
        });
        return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
      });
    const queued = opts.queued ?? (() => queuedArgv(root, err));
    const {
      row: filed,
      lines,
      failed,
    } = fileLater({
      topic,
      askId: ask.id,
      later,
      rows: rows(),
      run,
      queued: queued(),
      id: ids,
    });
    for (const l of lines) out(`  later: ${l}`);
    if (!failed.length) return 0;
    err(
      `${topic}: card ${ask.id}'s later parts not all filed in ${filed}:\n${failed.map((f) => `  ${f}`).join("\n")}\nfile them by hand, or fix the cause (another row: --row <topic>) and run \`${toolCmd.prd} card ${topic}${id || answered ? ` --ask ${ask.id}` : ""}${read ? ` --go '${read.replaceAll("'", "'\\''")}'` : ""}${row ? ` --row ${row}` : ""}\` again`,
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
