// The card (card-gate): a topic's card is the question filed `risa ask --card` (the ask's
// `card: true`; `unwaited: true` for one no plan waits on, a `no-card-wait` row), and the
// PRD carries it as a `## Card` section this module writes. Everything about a card after it
// is filed lives here, behind a small interface:
//
//   - asksDir(env, cwd): the asks folder every asks reader uses: RISA_ASKS_DIR first (as
//     ask.mjs reads it), else the main checkout's `.loops/.asks` (the first entry of
//     `git worktree list`, as plan-finish.mjs finds its skeptic folder).
//   - findCard(dir, topic, { id }): the topic's card, the newest by `askedAt` of the asks
//     marked `card` on that topic, archived ones included; with ID, that ask (any question,
//     archived or not). Null when there is none.
//   - isGo(ask): the user's go: a question answered, not defaulted, its answer not starting
//     _Steer_, _Don't build it_ or _Stop here_. Whether words of the user's own are a go stays
//     the planner's and the plan skeptic's call.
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
// It writes nothing to any ask.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { awaitsAnswer, getAsk, listAsks } from "./asks.mjs";
import { checkoutRoot, loadConfig, toolCmd } from "./config.mjs";
import { isMain } from "./is-main.mjs";

const BACKLOG = join(import.meta.dirname, "../backlog/backlog.mjs");

const USAGE = "usage: risa card <topic> [--ask <id> | --show]";

/** The section's heading. */
export const HEADING = "## Card";

/** The row flag that lets a topic's card be asked without the plan waiting on it. */
export const NO_CARD_WAIT = "no-card-wait";

/** The answers that are no go: the card's own options for a steer or a stop. */
const NO_GO = [/^steer\b/i, /^don['’]t build it\b/i, /^stop here\b/i];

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

/** The asks folder: RISA_ASKS_DIR, else the main checkout's `.loops/.asks`. */
export function asksDir(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): string {
  if (env.RISA_ASKS_DIR) return env.RISA_ASKS_DIR;
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
  return join(out.split("\n")[0].replace(/^worktree /, ""), ".loops", ".asks");
}

/** The topic's card (newest marked ask of TOPIC, archived ones too), or ask ID; null for none. */
export function findCard(dir: string, topic: string, { id }: { id?: string | null } = {}): Ask | null {
  if (id) return getAsk(dir, id);
  const cards = (listAsks(dir, { all: true }) as Ask[]).filter(
    (a) => a.card === true && a.topic === topic && a.kind === "question",
  );
  const num = (a: Ask) => Number(a.id.slice(1));
  return cards.sort((x, y) => Date.parse(y.askedAt) - Date.parse(x.askedAt) || num(y) - num(x))[0] ?? null;
}

/** Whether ASK carries the user's go (see the header). */
export function isGo(ask: Ask): boolean {
  return (
    ask.kind === "question" &&
    Boolean(ask.answeredAt) &&
    ask.defaulted !== true &&
    typeof ask.answer === "string" &&
    !NO_GO.some((re) => re.test(ask.answer!.trim()))
  );
}

/** One line: the answer with its white space collapsed, as the state line carries it. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The `## Card` section for ASK, ending in a newline. */
export function cardSection(ask: Ask, { unwaited = false }: { unwaited?: boolean } = {}): string {
  const state = unwaited
    ? `Ask ${ask.id} · not waited (${NO_CARD_WAIT})`
    : `Ask ${ask.id} · answered: "${oneLine(ask.answer ?? "")}"`;
  const quote = ask.text
    .replace(/\s+$/, "")
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  return `${HEADING}\n\n${state}\n\n${quote}\n`;
}

/** Whether LINE is a level-2 heading (the end of a section). */
const isH2 = (line: string) => /^## /.test(line);

/** Where the `## Card` section is in LINES: [start, end) (end at the next `## ` or the end), or null. */
function sectionAt(lines: string[]): [number, number] | null {
  let fence = false;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence) continue;
    if (start < 0 && lines[i].trimEnd() === HEADING) start = i;
    else if (start >= 0 && isH2(lines[i])) return [start, i];
  }
  return start < 0 ? null : [start, lines.length];
}

/** The raw `## Card` section of PRD, without its trailing blank lines; null with none. */
export function sectionOf(prd: string): string | null {
  const lines = prd.split("\n");
  const at = sectionAt(lines);
  return at ? lines.slice(at[0], at[1]).join("\n").replace(/\s+$/, "") + "\n" : null;
}

/** The `## Card` section of PRD, read back; null with none or one not in the shape cardSection writes. */
export function readCard(prd: string): Card | null {
  const raw = sectionOf(prd);
  if (!raw) return null;
  const body = raw.split("\n").slice(1);
  const stateAt = body.findIndex((l) => l.trim() !== "");
  if (stateAt < 0) return null;
  const line = body[stateAt].trim();
  const answered = /^Ask (a\d+) · answered: "(.*)"$/.exec(line);
  const waitless = /^Ask (a\d+) · not waited \(no-card-wait\)$/.exec(line);
  if (!answered && !waitless) return null;
  const text = body
    .slice(stateAt + 1)
    .map((l) => l.replace(/^> ?/, ""))
    .join("\n")
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "");
  return answered
    ? { id: answered[1], state: "answered", answer: answered[2], text }
    : { id: waitless![1], state: "not waited", answer: null, text };
}

/** PRD with its `## Card` section replaced by SECTION, or SECTION appended; the rest byte for byte. */
export function withCard(prd: string, section: string): string {
  const lines = prd.split("\n");
  const at = sectionAt(lines);
  if (!at) return `${prd.replace(/\n*$/, "")}${prd.trim() ? "\n\n" : ""}${section}`;
  const [start, end] = at;
  const before = lines.slice(0, start).join("\n");
  const after = lines.slice(end).join("\n");
  const head = start > 0 ? `${before}\n` : "";
  return end < lines.length ? `${head}${section}\n${after}` : `${head}${section}`;
}

/** A refusal: the command's exit 1 with its reason. */
class Refusal extends Error {}

/** The registry's rows (`prd list --json`, run in REPO). */
const backlogRows = (repo: string): { topic: string; flags?: string[] }[] => {
  const r = spawnSync(process.execPath, [BACKLOG, "prd", "list", "--json"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Refusal(
      `${toolCmd.backlog} prd list --json: ${(r.stderr || r.error?.message || "failed").trim()}`,
    );
  return JSON.parse(r.stdout);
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
        `no ask ${id}: name a question the user answered (\`${p} asks\` lists the open ones)`,
      );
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
      `${topic} has no card: file one (\`${p} ask --card --topic ${topic} --waits …\`), or name the question the user already answered (\`${p} card ${topic} --ask <id>\`)`,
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
  out?: (s: string) => void;
  err?: (s: string) => void;
}

/** `risa card`; returns the exit code. */
export function cardCommand(args: string[], opts: CommandOpts = {}): number {
  const { env = process.env, cwd = process.cwd(), out = console.log, err = console.error } = opts;
  let topic: string | null = null;
  let id: string | null = null;
  let show = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--show") show = true;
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
    const { ask, unwaited } = chooseCard(asksDir(env, cwd), topic, id, rows);
    writeFileSync(file, withCard(prd, cardSection(ask, { unwaited })));
    out(`${topic}: card ${ask.id} attached to ${shown} (${unwaited ? "not waited" : "answered"})`);
    return 0;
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
