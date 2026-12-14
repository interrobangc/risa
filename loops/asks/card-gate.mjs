// The card gate (card-gate): what a plan's finish asks of a topic's card. Plain JavaScript,
// so landing/plan-finish.ts, which landing/land.sh starts with Node, reaches it without a .ts file; asks/card.ts,
// which owns the card, re-exports it.
//
//   - findCard(dir, topic, { id }): the topic's card, the newest by `askedAt` of the asks
//     marked `card` on that topic, archived ones included; with ID, that ask (any question,
//     archived or not). Null when there is none.
//   - prdRows(repo): the registry's rows (`prd list --json`, run in REPO); throws when that fails,
//     naming why (failReason: the stderr's error line, never a node crash's `node:internal` one).
//   - hotTopics(rows, own, landed), runningTopics(repo, own): the running topics' hot files, from those
//     rows: check-plan's rule on a draft naming one, and the code review's slice rules
//     (asks/skeptic.ts). A topic whose last wave has landed holds no files: its row reads
//     `running` until `risa rm` drops its worktree (landing/landed.mjs landedTopics, RISA-2502).
//     Here, not in check-plan.mjs, so asks/skeptic.ts reaches them with no ci/
//     module in its graph (RISA-2870).
//   - secondCard(dir, topic, { rows }): why `ask --card --topic TOPIC` files no second card, or
//     null: the topic's card still waiting or answered with a go refuses it, unless the row
//     (ROWS, read only then) is flagged `replan`; no card yet or a non-go answer (a _Steer_'s
//     redraft) allows it.
//   - asksDir(env, cwd): the asks folder every asks reader uses: RISA_ASKS_DIR first (as
//     asks/ask.ts reads it), else the main checkout's `.loops/.asks` (the first entry of
//     `git worktree list`, as landing/plan-finish.ts finds its skeptic folder).
//   - isGo(ask): the user's go: a question answered, not defaulted nor settled by a triager,
//     its answer not starting _Steer_, _Don't build it_ or _Stop here_. Whether words of the
//     user's own are a go stays the planner's and the plan skeptic's call.
//   - verifyCard(prdText, { dir, topic, unwaitedOk, format }): the PRD's `## Card` section against
//     the asks in DIR (archived ones too): { ok: true, ask } or { ok: false, reason }, the reason
//     naming what to run. It writes nothing. FORMAT (Markdown to Markdown, null when it can't
//     run: plan-copy.mjs's `formatted`, as the saved PRD was formatted) lets a quote or answer
//     match the ask's card as Prettier rewrites it (`land-*` saved as `land-_`, RISA-3160).
//   - stampCard(dir, ask, { topic, now }): after a verify passed: on an unanswered card,
//     `planned: { at }`, the ask re-read under its lock (answered meanwhile with anything but
//     exactly AS_CARDED is { ok: false, reason }); an answered one is left as it is. Either
//     way the late cards of TOPIC (isLateCard) listed before the stamp are
//     dismissed: the plan now finished accounts for them. A card answered after the stamp
//     stays a late card for the next reader (isListed shows it with its late answer).
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

import { AS_CARDED, awaitsAnswer, dismissAsk, getAsk, isLateCard, listAsks } from "./asks.mjs";
import { storeFor } from "./asks-store.mjs";
import { NO_CARD_WAIT, cardSection, oneLine, readCard, sectionOf } from "./card-section.mjs";
import { liveHot, toolCmd } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { landedTopics } from "../landing/landed.mjs";

const BACKLOG = join(import.meta.dirname, "../../backlog/backlog.mjs");

/** The answers that are no go: the card's own options for a steer or a stop. */
const NO_GO = [/^steer\b/i, /^don['’]t build it\b/i, /^stop here\b/i];

/**
 * The asks folder: RISA_ASKS_DIR, else the main checkout's `.loops/.asks`.
 * @param {Record<string, string | undefined>} [env] @param {string} [cwd] @returns {string}
 */
export function asksDir(env = process.env, cwd = process.cwd()) {
  if (env.RISA_ASKS_DIR) return env.RISA_ASKS_DIR;
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd, encoding: "utf8" });
  return join(out.split("\n")[0].replace(/^worktree /, ""), ".loops", ".asks");
}

/** Whether ASK carries the user's go (see the header). @param {any} ask @returns {boolean} */
export function isGo(ask) {
  return (
    ask.kind === "question" &&
    Boolean(ask.answeredAt) &&
    ask.defaulted !== true &&
    ask.settled !== true &&
    typeof ask.answer === "string" &&
    !NO_GO.some((re) => re.test(ask.answer.trim()))
  );
}

/**
 * The topic's card (newest marked ask of TOPIC, archived ones too), or ask ID; null for none.
 * @param {string} dir @param {string} topic @param {{ id?: string | null }} [opts] @returns {any}
 */
export function findCard(dir, topic, { id } = {}) {
  if (id) return getAsk(dir, id);
  const cards = listAsks(dir, { all: true }).filter(
    (/** @type {any} */ a) => a.card === true && a.topic === topic && a.kind === "question",
  );
  const num = (/** @type {any} */ a) => Number(a.id.slice(1));
  return (
    cards.sort(
      (/** @type {any} */ x, /** @type {any} */ y) =>
        Date.parse(y.askedAt) - Date.parse(x.askedAt) || num(y) - num(x),
    )[0] ?? null
  );
}

/**
 * The registry's rows (`prd list --json`, run in REPO); throws naming the command when it fails.
 * @param {string} repo @returns {{ topic: string, flags?: string[] }[]}
 */
export function prdRows(repo) {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "prd", "list", "--json"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(`${toolCmd.backlog} prd list --json: ${failReason(r.stderr || r.error?.message || "")}`);
  return JSON.parse(r.stdout);
}

/**
 * Why a failed command failed, from its stderr: the first `Error:` or `<Name>Error:` line
 * with the rest of its message, up to the stack's first `at` line (a failed git command's
 * `fatal: …`), joined by `: ` (a node crash's own first line, `node:internal/…`, names no
 * reason, RISA-2853); else the first non-blank line not starting `node:`. Pure.
 * @param {string} stderr @returns {string}
 */
export function failReason(stderr) {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const at = lines.findIndex((l) => /^[A-Za-z]*Error(?: \[[^\]]*\])?:/.test(l));
  if (at < 0) return lines.find((l) => !l.startsWith("node:")) ?? "failed";
  const end = lines.findIndex((l, i) => i > at && /^at /.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join(": ");
}

/** @typedef {{ topic: string, state: string, hot: string[], after?: string[], flags?: string[] }} PrdRow a registry row, the fields hotTopics reads */
/** @typedef {{ ok: true, running: PrdRow[] } | { ok: false, error: string }} RunningHot */

/**
 * The rows whose hot files a topic `own` can clash with: running, with hot files, other
 * than `own` and the topics `own`'s row lists in `after` (it starts only once they are
 * done; no own row: none skipped), but never a `standing` one, which is never done
 * (RISA-1737). A non-standing topic named in LANDED (landedTopics': its last wave has landed)
 * holds no files: its row reads `running` until its worktree goes (RISA-2502). Pure.
 * @param {PrdRow[]} rows @param {string} own @param {Record<string, unknown>} [landed]
 * @returns {PrdRow[]}
 */
export function hotTopics(rows, own, landed = {}) {
  const after = new Set(rows.find((x) => x.topic === own)?.after ?? []);
  return rows.filter(
    (x) =>
      x.state === "running" &&
      x.topic !== own &&
      (!after.has(x.topic) || isStanding(x)) &&
      (isStanding(x) || !Object.hasOwn(landed, x.topic)) &&
      liveHot(x.hot).length,
  );
}

/** Whether a registry row is flagged `standing` (a topic that never closes). @param {{ flags?: string[] }} row */
export const isStanding = (row) => row.flags?.includes("standing") === true;

/**
 * The running topics `own` can clash with and their hot files (hotTopics), as prdRows
 * reads them in REPO, less those whose last wave has landed (landedTopics on the other
 * running non-standing rows; an unreadable repo skips none), or why they can't be read
 * (its error's first line, failReason's). ROWS stands in for prdRows (tests).
 * @param {string} repo @param {string} own
 * @param {{ rows?: (repo: string) => unknown[] }} [deps] @returns {RunningHot}
 */
export function runningTopics(repo, own, { rows = prdRows } = {}) {
  try {
    const all = /** @type {PrdRow[]} */ (rows(repo));
    const topics = all
      .filter((x) => x.state === "running" && x.topic !== own && !isStanding(x))
      .map((x) => x.topic);
    return { ok: true, running: hotTopics(all, own, landedTopics(repo, topics)) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { ok: false, error: error.trim().split("\n")[0] || "prd list --json failed" };
  }
}

/**
 * Why a second card for TOPIC is refused, or null (see the header).
 * @param {string} dir
 * @param {string} topic
 * @param {{ rows: () => { topic: string, flags?: string[] }[] }} opts
 * @returns {string | null}
 */
export function secondCard(dir, topic, { rows }) {
  const p = toolCmd.prd;
  const card = findCard(dir, topic);
  if (!card) return null;
  const why = awaitsAnswer(card)
    ? `${topic}'s card ${card.id} is still waiting: wait on it (\`${p} ask --wait ${card.id}\`); nothing was filed`
    : isGo(card)
      ? `${topic}'s card ${card.id} was answered '${oneLine(card.answer ?? "")}': plan to it (\`${p} card ${topic}\`); nothing was filed`
      : null;
  if (!why) return null;
  return rows()
    .find((r) => r.topic === topic)
    ?.flags?.includes("replan")
    ? null
    : why;
}

/** Whether an answered ASK keeps a finished plan standing: exactly AS_CARDED. @param {any} ask */
const stands = (ask) => !!ask.answeredAt && String(ask.answer ?? "").trim() === AS_CARDED;

/**
 * Verify PRD's `## Card` section against the asks in DIR (see the header). UNWAITEDOK: whether
 * the row carries `no-card-wait`, a boolean or a function read only for a "not waited" line.
 * FORMAT: the saved PRD's formatter, read only when the quote or answer differs from the ask's.
 * @param {string | null} prd
 * @param {{ dir: string, topic: string, unwaitedOk?: boolean | (() => boolean), format?: (md: string) => string | null }} opts
 * @returns {{ ok: true, ask: any } | { ok: false, reason: string }}
 */
export function verifyCard(prd, { dir, topic, unwaitedOk = false, format }) {
  const p = toolCmd.prd;
  const attach = `\`${p} card ${topic}\``;
  const refile = `file the redrafted card (\`${p} ask --card --topic ${topic} --waits …\`) and run ${attach} once it is answered`;
  const no = (/** @type {string} */ reason) => ({ ok: /** @type {const} */ (false), reason });
  if (prd == null) return no(`${topic} has no saved PRD to read its card from: save it, then finish again`);
  if (!sectionOf(prd))
    return no(
      `${topic}'s PRD carries no card: file one (\`${p} ask --card --topic ${topic} --waits …\`) and attach it once answered (${attach}), name the question the user already answered (\`${p} card ${topic} --ask <id>\`), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  const card = readCard(prd);
  if (!card)
    return no(`${topic}'s PRD has a \`## Card\` section not in the shape ${attach} writes: run it again`);
  const again = card.state === "answered" ? `${attach} --ask ${card.id}` : attach;
  const ask = getAsk(dir, card.id);
  if (!ask)
    return no(
      `${topic}'s card names ask ${card.id}, which doesn't exist: run ${attach} again, or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  if (ask.kind !== "question")
    return no(`${topic}'s card names ${card.id}, a report, not a question: ${refile}`);
  /** @type {import("./card-section.mjs").Card | null | undefined} the ask's card as FORMAT writes it */
  let shaped;
  /** Whether FORMAT was given and couldn't run (Prettier missing or failing, RISA-3168). */
  let unformatted = false;
  const asSaved = () => {
    if (shaped === undefined) {
      const md = format?.(cardSection(ask, { unwaited: card.state === "not waited" }));
      unformatted = format != null && md == null;
      shaped = md ? readCard(md) : null;
    }
    return shaped;
  };
  const differs = (/** @type {string} */ what, /** @type {string} */ reason) =>
    no(
      unformatted
        ? `${topic}'s card differs from the ask's ${what}, and Prettier couldn't run to compare them (check it is installed in the repo): run ${again} again`
        : reason,
    );
  /** Whether PART of the quoted card is the ask's, raw or as FORMAT writes it. */
  const same = (/** @type {(c: any) => string} */ part) => {
    const quoted = oneLine(part(card));
    if (oneLine(part(ask)) === quoted) return true;
    const saved = asSaved();
    return saved != null && oneLine(part(saved)) === quoted;
  };
  const text = (/** @type {any} */ c) => c.text;
  const answer = (/** @type {any} */ c) => c.answer ?? "";
  if (!same(text))
    return differs(
      "text",
      `${topic}'s card quotes ${card.id} with text that isn't the ask's: run ${again} again`,
    );
  if (card.state === "answered") {
    if (!ask.answeredAt)
      return no(
        ask.doneAt
          ? `${topic}'s card ${card.id} was dismissed unanswered: ${refile}`
          : `${topic}'s card ${card.id} is unanswered: wait for the user's answer (\`${p} ask --wait ${card.id}\`), then run ${again}`,
      );
    if (!same(answer))
      return differs("answer", `${topic}'s card names an answer ${card.id} wasn't given: run ${again} again`);
    if (ask.defaulted)
      return no(`${topic}'s card ${card.id} was defaulted, not answered by the user: ${refile}`);
    if (!isGo(ask))
      return no(
        `${topic}'s card ${card.id} was answered "${oneLine(ask.answer ?? "")}", which is no go: plan to the answer and ${refile}`,
      );
    return { ok: true, ask };
  }
  const ok = typeof unwaitedOk === "function" ? unwaitedOk() : unwaitedOk;
  if (!ok)
    return no(
      `${topic}'s card ${card.id} is attached as not waited, and its row isn't flagged ${NO_CARD_WAIT}: wait for the user's answer, then run ${attach} again`,
    );
  if (ask.card !== true || ask.unwaited !== true)
    return no(
      `${topic}'s card ${card.id} wasn't filed as an unwaited card: file it with \`${p} ask --card --no-wait --topic ${topic} --waits …\` and run ${attach} again`,
    );
  if (awaitsAnswer(ask) || stands(ask)) return { ok: true, ask };
  if (ask.doneAt && !ask.answeredAt)
    return no(`${topic}'s card ${card.id} was dismissed unanswered: ${refile}`);
  return no(
    `${topic}'s card ${card.id} has since been answered "${oneLine(ask.answer ?? "")}": run ${attach} again and plan to the answer, or ${refile}`,
  );
}

/**
 * Stamp a verified card (see the header).
 * @param {string} dir @param {any} ask the ask verifyCard returned
 * @param {{ topic: string, now?: number }} opts
 * @returns {{ ok: true, stamped: boolean, dismissed: string[] } | { ok: false, reason: string }}
 */
export function stampCard(dir, ask, { topic, now = Date.now() }) {
  let stamped = false;
  // Listed before the stamp: a card the stamp itself turns late (answered in the gap) is not
  // the finished plan's to dismiss (RISA-2132).
  const late = listAsks(dir)
    .filter((a) => a.topic === topic && isLateCard(a))
    .map((a) => a.id);
  if (awaitsAnswer(ask)) {
    /** @type {string | null} */
    let why = null;
    storeFor(dir).change(ask.id, (/** @type {any} */ fresh) => {
      stamped = awaitsAnswer(fresh);
      if (stamped) return { ...fresh, planned: { at: new Date(now).toISOString() } };
      if (!stands(fresh))
        why = fresh.answeredAt
          ? `${topic}'s card ${ask.id} was answered "${oneLine(fresh.answer ?? "")}" while the plan was finishing: run \`${toolCmd.prd} card ${topic}\` again and plan to the answer`
          : `${topic}'s card ${ask.id} was dismissed while the plan was finishing: file the redrafted card and run \`${toolCmd.prd} card ${topic}\` once it is answered`;
      return null;
    });
    if (why) return { ok: false, reason: why };
  }
  const dismissed = [];
  for (const id of late) {
    dismissAsk(dir, id, { now });
    dismissed.push(id);
  }
  return { ok: true, stamped, dismissed };
}
