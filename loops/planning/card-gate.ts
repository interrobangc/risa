// The card gate: what a plan's finish asks of its topic's card, and which ask that card is. How an ask is
// kept, whether one still awaits its answer and which command waits on it are the caller's, handed in
// (AskPort, WaitLine).
//
//   - findCard(port, topic, { id }): the topic's card, the newest by `askedAt` of the asks marked `card`
//     on that topic, archived ones included; with ID, that ask (any question, archived or not). Null when
//     there is none.
//   - secondCard(port, topic, { rows, waitLine, replaces }): why no second card is filed for TOPIC, or null: the
//     topic's card still waiting or answered with a go refuses it, unless the row (ROWS, read only then)
//     is flagged `replan`, or REPLACES names it, waiting or answered in the user's own words, and a redraft takes its place; no card yet or a non-go answer (a _Steer_'s redraft) allows it.
//   - isGo(ask): the user's go: a question answered, not defaulted nor settled by a triager, its answer
//     not starting _Steer_, _Don't build it_ or _Stop here_. One the named session accepted in away mode
//     (`acceptedBy`) is a go; one a session answered then (`awayBy`), or on a standing order (`onOrder`), isn't. On a card
//     only its own options that build it are a go by themselves: words of the user's own (isUnread) are none until
//     the planner says it reads them as one, which the PRD's section then carries (`read`, RISA-6111).
//     whyNoGo(ask): the same as words, null for a go.
//   - verifyCard(prdText, { port, topic, waitLine, unwaitedOk, format }): the PRD's `## Card` section
//     against the asks (archived ones too): { ok: true, ask } or { ok: false, reason }, the reason naming
//     what to run. It writes nothing. FORMAT (Markdown to Markdown, null when it can't run: `formatted`,
//     as the saved PRD was formatted) lets a quote or answer match the ask's card as Prettier rewrites it
//     (`land-*` saved as `land-_`, RISA-3160).
//   - stampCard(port, ask, { topic, now }): after a verify passed: on an unanswered card,
//     `planned: { at }`, the ask re-read as it is written (answered meanwhile with anything but exactly
//     AS_CARDED is { ok: false, reason }); an answered one is left as it is. Either way the late cards of
//     TOPIC (isLateCard) listed before the stamp are dismissed: the plan now finished accounts for them.
//     A card answered after the stamp stays a late card for the next reader.
import { toolCmd } from "../config/config.ts";
import { AS_CARDED, CARD_BUILDS, isLateCard } from "./card-answer.ts";
import { NO_CARD_WAIT, cardIn, acceptorText, cardSection, oneLine, readCard } from "./card-text.ts";
import type { Acceptor, Card } from "./card-text.ts";

/** An ask, the fields a card is judged on. */
export interface CardAsk {
  id: string;
  kind: string;
  topic: string;
  text: string;
  askedAt: string;
  answer?: string | null;
  answeredAt?: string | null;
  defaulted?: boolean;
  settled?: boolean;
  /** The session that accepted it, a card, in the user's place while away mode was on: a go as the user's own. */
  acceptedBy?: Acceptor;
  /** The session that answered it, no card, while away mode was on: never the user's go. */
  awayBy?: Acceptor;
  /** The user's standing order a session answered it on: never the user's go. */
  onOrder?: string;
  doneAt?: string | null;
  card?: boolean;
  unwaited?: boolean;
  /** Stamped by a plan's finish on an unanswered card (stampCard). */
  planned?: { at: string } | null;
  archived?: boolean;
}

/** The asks as the gate needs them, kept by whoever hands this in. */
export interface AskPort {
  /** Ask ID, an archived one too, or null. */
  get: (id: string) => CardAsk | null;
  /** The asks of TOPIC, archived ones too. */
  list: (topic: string) => CardAsk[];
  /** Write what WRITE returns for ask ID as it is now; null writes nothing. */
  change: (id: string, write: (fresh: CardAsk) => CardAsk | null) => void;
  dismiss: (id: string, now: number) => void;
  /** Whether ASK still awaits its answer. */
  awaiting: (ask: CardAsk) => boolean;
}

/** The command that waits for an ask's answer, for whoever runs this. */
export type WaitLine = (ask: CardAsk) => string;

/** The answers that are no go: the card's own options for a steer or a stop. */
const NO_GO = [/^steer\b/i, /^don['’]t build it\b/i, /^stop here\b/i];

/** An answer's words without the number its option was listed under ("3. Steer: smaller", RISA-3263). */
const unnumbered = (answer: unknown) =>
  String(answer ?? "")
    .trim()
    .replace(/^\d+[.):]\s*/, "");

/** WORDS as one of the card's options is compared: no number, case or closing full stop. */
const plain = (words: unknown) => oneLine(unnumbered(words)).replace(/\.$/, "").toLowerCase();
const BUILDS = new Set(CARD_BUILDS.map(plain));

/** Whether ASK was answered by the user, or whom they named, with nothing that steers or stops it. */
function notStopped(ask: CardAsk): boolean {
  return (
    ask.kind === "question" &&
    Boolean(ask.answeredAt) &&
    ask.defaulted !== true &&
    ask.settled !== true &&
    !ask.awayBy &&
    !ask.onOrder &&
    typeof ask.answer === "string" &&
    !NO_GO.some((re) => re.test(unnumbered(ask.answer)))
  );
}

/** Whether ASK is a card answered in words of the user's own: "yes, but smaller" and "please don't" alike, so the planner's to read. */
export const isUnread = (ask: CardAsk): boolean =>
  ask.card === true && notStopped(ask) && !BUILDS.has(plain(ask.answer));

/** Whether ASK carries the user's go (see the header). */
export const isGo = (ask: CardAsk): boolean => notStopped(ask) && !isUnread(ask);

/** What to do with TOPIC's card ASK, answered in the user's own words. ID: named by its id. */
const readIt = (topic: string, ask: Pick<CardAsk, "id">, id = false) =>
  `if they approve it, say so with their words whole (\`${toolCmd.prd} card ${topic}${id ? ` --ask ${ask.id}` : ""} --go "<their words>"\`); any other wording is a steer: file a redraft in its place with --replaces ${ask.id}`;

/** Why ASK is no go, or null when it is one. */
export function whyNoGo(ask: CardAsk): string | null {
  if (ask.kind !== "question") return `${ask.id} is a report, not a question`;
  if (ask.doneAt && !ask.answeredAt) return `${ask.id} was dismissed unanswered`;
  if (!ask.answeredAt) return `${ask.id} is unanswered`;
  if (ask.defaulted)
    return `${ask.id} was defaulted ("${oneLine(ask.answer ?? "")}"), not answered by the user`;
  if (ask.awayBy)
    return `${ask.id} was answered by ${acceptorText(ask.awayBy)} while the user was away, not by the user`;
  if (ask.onOrder) return `${ask.id} was answered on the user's order ${ask.onOrder}, not by the user`;
  if (isUnread(ask))
    return `${ask.id} was answered in the user's own words, "${oneLine(ask.answer ?? "")}", which are no go by themselves`;
  if (!isGo(ask)) return `${ask.id} was answered "${oneLine(ask.answer ?? "")}", which is no go`;
  return null;
}

/**
 * The topic's card (newest marked ask of TOPIC, archived ones too), or ask ID; null for none.
 */
export function findCard(port: AskPort, topic: string, { id }: { id?: string | null } = {}): CardAsk | null {
  if (id) return port.get(id);
  const cards = port.list(topic).filter((a) => a.card === true && a.topic === topic && a.kind === "question");
  const num = (a: CardAsk) => Number(a.id.slice(1));
  return cards.sort((x, y) => Date.parse(y.askedAt) - Date.parse(x.askedAt) || num(y) - num(x))[0] ?? null;
}

/** Whether ASK was answered in the user's own words, not the go as offered: whether they are a go is the asker's to read. */
const inOwnWords = (ask: CardAsk) => !!ask.answeredAt && unnumbered(ask.answer) !== AS_CARDED;

/**
 * Why a second card for TOPIC is refused, or null (see the header).
 */
export function secondCard(
  port: AskPort,
  topic: string,
  {
    rows,
    waitLine,
    replaces = null,
  }: {
    rows: () => { topic: string; flags?: string[] }[];
    waitLine: WaitLine;
    /** the card a redraft takes the place of: a waiting one, or one answered in the user's own words (RISA-5253) */
    replaces?: string | null;
  },
): string | null {
  const p = toolCmd.prd;
  const card = findCard(port, topic);
  if (replaces && (card?.id !== replaces || !(port.awaiting(card) || inOwnWords(card))))
    return `${replaces} isn't ${topic}'s waiting card, nor one answered in the user's own words, so nothing takes its place (${card ? `its newest is ${card.id}` : "it has none"}): look at it (\`${p} card ${topic}\`), then file without --replaces; nothing was filed`;
  if (!card || replaces) return null;
  const why = port.awaiting(card)
    ? `${topic}'s card ${card.id} is still waiting: wait on it (\`${waitLine(card)}\`), or file a redraft in its place with --replaces ${card.id}; nothing was filed`
    : isUnread(card)
      ? `${topic}'s card ${whyNoGo(card)}: ${readIt(topic, card)}; nothing was filed`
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

/** Whether an answered ASK keeps a finished plan standing: exactly AS_CARDED. */
const stands = (ask: CardAsk) => !!ask.answeredAt && String(ask.answer ?? "").trim() === AS_CARDED;

/**
 * Verify PRD's `## Card` section against the asks of PORT (see the header). UNWAITEDOK: whether
 * the row carries `no-card-wait`, a boolean or a function read only for a "not waited" line.
 * FORMAT: the saved PRD's formatter, read only when the quote or answer differs from the ask's.
 */
export function verifyCard(
  prd: string | null,
  {
    port,
    topic,
    waitLine,
    unwaitedOk = false,
    format,
  }: {
    port: AskPort;
    topic: string;
    waitLine: WaitLine;
    unwaitedOk?: boolean | (() => boolean);
    format?: (md: string) => string | null;
  },
): { ok: true; ask: CardAsk } | { ok: false; reason: string } {
  const p = toolCmd.prd;
  const attach = `\`${p} card ${topic}\``;
  const refile = `file the redrafted card (\`${p} ask --card --topic ${topic} --waits …\`) and run ${attach} once it is answered`;
  const no = (reason: string) => ({ ok: false as const, reason });
  if (prd == null) return no(`${topic} has no saved PRD to read its card from: save it, then finish again`);
  if (!cardIn(prd))
    return no(
      `${topic}'s PRD carries no card: file one (\`${p} ask --card --topic ${topic} --waits …\`) and attach it once answered (${attach}), name the question the user already answered (\`${p} card ${topic} --ask <id>\`), or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  const card = readCard(prd);
  if (!card)
    return no(`${topic}'s PRD has a \`## Card\` section not in the shape ${attach} writes: run it again`);
  const again = card.state === "answered" ? `${attach} --ask ${card.id}` : attach;
  const ask = port.get(card.id);
  if (!ask)
    return no(
      `${topic}'s card names ask ${card.id}, which doesn't exist: run ${attach} again, or, for a card the user answered in a tab, \`${p} card ${topic} --answered "<their words>" --text-file <file>\``,
    );
  if (ask.kind !== "question")
    return no(`${topic}'s card names ${card.id}, a report, not a question: ${refile}`);
  /** The ask's card as FORMAT writes it. */
  let shaped: Card | null | undefined;
  /** Whether FORMAT was given and couldn't run (Prettier missing or failing, RISA-3168). */
  let unformatted = false;
  const asSaved = () => {
    if (shaped === undefined) {
      const md = format?.(cardSection(ask, { unwaited: card.state === "not waited", read: card.read }));
      unformatted = format != null && md == null;
      shaped = md ? readCard(md) : null;
    }
    return shaped;
  };
  const differs = (what: string, reason: string) =>
    no(
      unformatted
        ? `${topic}'s card differs from the ask's ${what}, and Prettier couldn't run to compare them (check it is installed in the repo): run ${again} again`
        : reason,
    );
  /** Whether PART of the quoted card is the ask's, raw or as FORMAT writes it. */
  const same = (part: (c: CardAsk | Card) => string) => {
    const quoted = oneLine(part(card));
    if (oneLine(part(ask)) === quoted) return true;
    const saved = asSaved();
    return saved != null && oneLine(part(saved)) === quoted;
  };
  const text = (c: CardAsk | Card) => c.text;
  const answer = (c: CardAsk | Card) => c.answer ?? "";
  const acceptor = (c: CardAsk | Card) => (c.acceptedBy ? acceptorText(c.acceptedBy) : "");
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
          : `${topic}'s card ${card.id} is unanswered: wait for the user's answer (\`${waitLine(ask)}\`), then run ${again}`,
      );
    if (!same(answer))
      return differs("answer", `${topic}'s card names an answer ${card.id} wasn't given: run ${again} again`);
    if (!same(acceptor))
      return differs(
        "acceptor",
        `${topic}'s card doesn't name who accepted ${card.id} as the ask does (${acceptor(ask) || "the user"}): run ${again} again`,
      );
    if (ask.awayBy || ask.onOrder) return no(`${topic}'s card: ${whyNoGo(ask)}: ${refile}`);
    if (ask.defaulted)
      return no(`${topic}'s card ${card.id} was defaulted, not answered by the user: ${refile}`);
    if (isUnread(ask))
      return card.read
        ? { ok: true, ask }
        : no(`${topic}'s card ${whyNoGo(ask)}: ${readIt(topic, ask, true)}`);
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
  if (port.awaiting(ask) || stands(ask)) return { ok: true, ask };
  if (ask.doneAt && !ask.answeredAt)
    return no(`${topic}'s card ${card.id} was dismissed unanswered: ${refile}`);
  return no(
    `${topic}'s card ${card.id} has since been answered "${oneLine(ask.answer ?? "")}": run ${attach} again and plan to the answer, or ${refile}`,
  );
}

/**
 * Stamp a verified card (see the header). ASK is the ask verifyCard returned.
 */
export function stampCard(
  port: AskPort,
  ask: CardAsk,
  { topic, now = Date.now() }: { topic: string; now?: number },
): { ok: true; stamped: boolean; dismissed: string[] } | { ok: false; reason: string } {
  let stamped = false;
  // Listed before the stamp: a card the stamp itself turns late (answered in the gap) is not
  // the finished plan's to dismiss (RISA-2132).
  const late = port
    .list(topic)
    .filter((a) => a.topic === topic && !a.archived && isLateCard({ ...a }))
    .map((a) => a.id);
  if (port.awaiting(ask)) {
    let why: string | null = null;
    port.change(ask.id, (fresh) => {
      stamped = port.awaiting(fresh);
      if (stamped) return { ...fresh, planned: { at: new Date(now).toISOString() } };
      if (!stands(fresh))
        why = fresh.answeredAt
          ? `${topic}'s card ${ask.id} was answered "${oneLine(fresh.answer ?? "")}" while the plan was finishing: run \`${toolCmd.prd} card ${topic}\` again and plan to the answer`
          : `${topic}'s card ${ask.id} was dismissed while the plan was finishing: file the redrafted card and run \`${toolCmd.prd} card ${topic}\` once it is answered`;
      return null;
    });
    if (why) return { ok: false, reason: why };
  }
  const dismissed: string[] = [];
  for (const id of late) {
    port.dismiss(id, now);
    dismissed.push(id);
  }
  return { ok: true, stamped, dismissed };
}
