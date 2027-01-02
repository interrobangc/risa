// The answers to the questions a Codex session filed, brought to its thread by its companion (codex-companion.ts):
// it has no background wait, so an answer given while it is idle would be seen only at its next turn (RISA-6042).
//
// While the thread is idle and a question of the session's is open, each look lists the asks; an answer the session
// hasn't heard goes to the thread as a text, which starts a turn. What it has heard is the one wait's own file
// (heard.ts), so what `wait any` told in a turn isn't told again, nor the other way round. With no question open
// it lists once as the thread goes idle, and not again before the next turn. Nothing is handed over during a turn.
// A question queued on this machine for the hub counts as open. A companion that dies between the hand-over and
// the record leaves its note with the driver: the next one records it. An answer the thread has is never handed over
// again by the same companion, whether or not its record could be written; a later look tries the record again.
import { randomUUID } from "node:crypto";
import {
  answerLines,
  asksDirOf,
  awaitsAnswer,
  inOneWait,
  listStored,
  queueEntries,
  shorten,
} from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import type { CompanionSay, HandedText } from "../providers/door.ts";
import { HEARD_MS, heardFile, readHeard, recordHeard, startHeard } from "./heard.ts";

/** What became of a text the driver was given. */
type Outcome = { via: string } | { error: string };
/** What the driver keeps with a text of these: the asks it tells, and when the session started. */
type Note = { answers: string[]; since: string };

const ms = (iso: unknown): number => Date.parse(String(iso ?? "")) || 0;
const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isNote = (v: unknown): v is Note => Array.isArray((v as Note | null)?.answers);

/** A question that is over: its id, its text, and what came of it. */
type Over = { id: string; text: string; said: string };

/** What the thread is told of QUESTIONS. */
const textOf = (questions: Over[]): string =>
  [
    `Over now, of the questions you filed with \`${toolCmd.prd} ask\`:`,
    ...questions.map((q) => `== ${q.id}, your question: ${shorten(q.text, 120)}\n${q.said}`),
  ].join("\n\n");

export function codexAnswers({
  main,
  session,
  env,
  started,
  say,
  log,
  retryMs,
}: {
  main: string;
  session: string;
  env: NodeJS.ProcessEnv;
  /** When the session started, by its record; null while the record isn't this driver's, or can't be read. */
  started: () => string | null;
  say: (s: CompanionSay) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  /** The wait after FAILURES failed looks in a row. */
  retryMs: (failures: number) => number;
}) {
  const file = heardFile(main, session);
  const waiting = new Map<string, (o: Outcome) => void>();
  let idle = false;
  /** Counts the thread's turns: a list read across one says nothing of now. */
  let turns = 0;
  let wanted = false;
  let readAll = true;
  let failures = 0;
  let againAt = 0;
  let over = false;
  let looking: Promise<void> | null = null;
  let begun = false;
  /** Being handed over now, by this companion or one before it: whatever the heard file says, they are in hand. */
  const inHand = new Set<string>();
  /** In the thread, the record of it still to be written. */
  const unrecorded = new Set<string>();

  /**
   * The heard file made as the session starts, if it has none: an answer given while the session is down is then
   * after its start, whatever the next record says.
   */
  const begin = () => {
    const since = begun ? null : started();
    if (!since) return;
    if (!readHeard(file)) startHeard(file, since);
    begun = true;
  };
  const record = (since: string) => {
    if (!unrecorded.size) return;
    recordHeard(file, [...unrecorded], since);
    unrecorded.clear();
  };

  const outcomeOf = (id: string) => new Promise<Outcome>((resolve) => waiting.set(id, resolve));
  const settle = (id: string, { answers, since }: Note, outcome: Outcome) => {
    if ("via" in outcome) for (const a of answers) unrecorded.add(a);
    for (const a of answers) inHand.delete(a);
    // Not settled while its record isn't written: the next companion writes it, should this one go.
    record(since);
    say({ say: "settled", id });
  };

  const lookOnce = async () => {
    const turn = turns;
    const dir = asksDirOf(main, env);
    // The queue first: a question filed between the two reads is then in one of them at least.
    const queued = queueEntries(dir).filter((e) => !e.hubId && inOneWait(e.doc, session));
    const mine = (await listStored(dir, { archived: readAll, env }))
      .map(({ ask }) => ask)
      .filter((a) => inOneWait(a, session));
    const since = started();
    if (!idle || over || turn !== turns || !since) return;
    try {
      record(since);
    } catch (e) {
      // fallback: still kept as told, so it isn't told again; a later look writes it
      log("answers not recorded", { error: errorOf(e) });
    }
    const known = readHeard(file);
    const from = Math.max(ms(known?.since ?? since), Date.now() - HEARD_MS);
    const isNews = (id: string, end: unknown) =>
      ms(end) > 0 &&
      ms(end) >= from &&
      !inHand.has(id) &&
      !unrecorded.has(id) &&
      !(id in (known?.heard ?? {}));
    const news: Over[] = [
      ...mine
        .filter((a) => isNews(a.id, a.answeredAt ?? a.doneAt))
        .map((a) => ({
          id: a.id,
          text: a.text,
          said: a.answeredAt ? answerLines(a).join("\n") : "dismissed without an answer",
        })),
      ...queued
        .filter((e) => isNews(e.id, e.refusedAt))
        .map((e) => ({
          id: e.id,
          text: String(e.doc.text),
          said: `not filed, so nobody sees it: the hub refused it (${e.refused})`,
        })),
    ];
    readAll = false;
    if (!news.length) {
      wanted = mine.some(awaitsAnswer) || queued.some((e) => e.refused == null);
      return;
    }
    const id = randomUUID();
    const note: Note = { answers: news.map((q) => q.id), since };
    for (const a of note.answers) inHand.add(a);
    say({ say: "hold", id, note });
    const answer = outcomeOf(id);
    say({ say: "take", id, text: textOf(news) });
    const outcome = await answer;
    settle(id, note, outcome);
    if ("error" in outcome) throw new Error(outcome.error);
    log("answers handed over", { asks: note.answers, via: outcome.via });
  };

  return {
    /** The thread is idle from now: what the turn before it filed may be answered. */
    idle() {
      idle = true;
      wanted = true;
    },
    turnStart() {
      idle = false;
      turns++;
    },
    look() {
      try {
        if (!over) begin();
      } catch (e) {
        // fallback: said once; an answer after this record's start is told without it
        log("heard file not made", { error: errorOf(e) });
        begun = true;
      }
      if (looking || over || !idle || !wanted || Date.now() < againAt) return;
      looking = lookOnce()
        .then(
          () => (failures = 0),
          (e: unknown) => {
            // A later look tries again; what it missed may be in the archive by then.
            readAll = true;
            if (!failures++) log("answers not handed over", { error: errorOf(e) });
            againAt = Date.now() + retryMs(failures);
          },
        )
        .then(() => void (looking = null));
    },
    owns: (text: HandedText): boolean => isNote(text.note),
    /** Settles TEXT, which a companion before this one left. */
    async recover(text: HandedText): Promise<void> {
      for (const a of (text.note as Note).answers) inHand.add(a);
      const outcome: Outcome =
        text.state === "taking"
          ? await outcomeOf(text.id)
          : text.state === "taken"
            ? { via: text.via }
            : { error: "never handed over" };
      // Left out of each look meanwhile: one that wasn't taken is to be looked for again.
      if ("error" in outcome) wanted = readAll = true;
      try {
        settle(text.id, text.note as Note, outcome);
      } catch (e) {
        log("answers not settled", { error: errorOf(e) });
      }
    },
    /** What became of the text ID, as the driver says. */
    heard(id: string, outcome: Outcome) {
      waiting.get(id)?.(outcome);
      waiting.delete(id);
    },
    /** The driver is gone: what it never answered for was not taken. */
    end() {
      over = true;
      for (const id of [...waiting.keys()]) this.heard(id, { error: "the driver ended" });
    },
  };
}
