// The companion of a Codex session's driver (loops/providers/PAGE.md, The companion): the command headless.ts hands
// the launch. The driver starts it, tells it on stdin what the thread does and does on stdout's say, a JSON object
// a line; it ends once its stdin closes. What it tells of itself goes to stderr, which is the session's log.
//
//   node codex-companion.ts --cli <program> [--poll-ms <n>] [--slack-ms <n>]
//       --cli: the session's program; --poll-ms: how often it looks at the mailbox (5 s); --slack-ms: how long after the driver's start a record
//       gone or naming another pid doesn't end the session (START_SLACK_MS). RISA_SESSIONS_DIR, RISA_USAGE_DIR and
//       CODEX_HOME (the driver's env) place what it reads and writes.
//
// What it is told and keeps: the session's size (context-size.ts writeCodexSize, in the context folder beside
// RISA_SESSIONS_DIR; with none, the log says so once), which the context hook reads; its limits (usage's
// writeReading, under `codex:<home>`); a draft written wakes the state tender (fleet's wakeTender); the sandbox's
// first denial is filed with `risa report` as a fault (RISA-4381). A reading that fails to write is logged.
//
// Mail: every few seconds it looks at the session's own mailbox (messages.ts sessionMailbox) for messages not yet
// delivered, not shown to this session and not handed over before. It claims them (messages.ts markDelivered: of
// the hook, a watch and this look, only the claimer hands a message over), has the driver take their text, as the
// hook shows session mail (inbox-post.ts inboxText), then marks them shown to the session (its record's name and
// start). A text the driver refuses releases the claim (messages.ts releaseDelivered, on the hub for a moved
// mailbox): the hook or a watch delivers them, or a later look, which waits a back-off (mailRetryMs: the poll,
// doubled on each failure in a row up to MAIL_RETRY_MAX_MS); the first failure of a run is logged, the run's end
// too. Before a claim the driver holds a note of it, so a companion started after one that died knows each claim
// not settled: it releases what the driver never took, and marks shown what it did. Any other claim left with nobody
// shown its message (its driver killed too, a release or a claim cut off) is given back by a look, by what the mailbox
// says alone. Codex may have had that text; twice is better than never.
//
// Phone chat is codex-chat.ts's: the turns, a text it handed over, and a text whose held note is its own go there.
// So are the answers to the questions the session filed codex-answers.ts's: an idle thread is told them (RISA-6042).
//
// Before each hand-over, and before it lets an idle thread that is due carry on, it reads the session's record:
// ended, or past the start's slack gone or naming another pid (within it the start's own write may still be to
// come), the session is over, which it says while the thread is idle (a running one is left its turn). A look that
// may hand mail over, or any look while idle, reads the record afresh, so mail that comes once the record is ended
// or names another pid stays for the session that owns it; a look while a turn runs and a hand-over's back-off waits
// reuses the record's last verdict, read at most every RUNNING_RECORD_MS (recordGate, RISA-4261). With no
// RISA_SESSIONS_DIR there is no record to read: no mail, and nothing wakes.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
import { dirname } from "node:path";
import {
  isShownTo,
  listMessages,
  markDelivered,
  markShown,
  mayHold,
  releaseDelivered,
  sessionMailbox,
  type Who,
} from "../messaging/door.ts";
import { usageDirOf, writeReading } from "../usage/door.ts";
import { wakeTender } from "../fleet/door.ts";
import { adapterFor, adapters, noteLogin } from "../providers/door.ts";
import type { CompanionSay, DriverTell, HandedText } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { codexAnswers } from "./codex-answers.ts";
import { codexChat, type CodexChat } from "./codex-chat.ts";
import { writeCodexSize } from "./context-size.ts";
import { inboxText } from "./inbox-post.ts";
import { START_SLACK_MS } from "./liveness.ts";
import { readRecordStrict } from "./record.ts";

/** The longest wait before a look hands over mail again after failed hand-overs, ms. */
export const MAIL_RETRY_MAX_MS = 5 * 60_000;

/** The wait before the next hand-over after FAILURES failed ones in a row: POLLMS doubled each time, capped. Pure. */
export const mailRetryMs = (failures: number, pollMs: number, maxMs: number = MAIL_RETRY_MAX_MS): number =>
  failures <= 0 ? 0 : Math.min(pollMs * 2 ** Math.min(failures - 1, 30), maxMs);

/** The least time between two reads of the session's record while a turn runs, ms (RISA-4261). */
export const RUNNING_RECORD_MS = 60_000;

/**
 * READ's verdict, read afresh or reused (RISA-4261): a FRESH look (an idle one, or one that may hand mail over)
 * reads each time, so an ended session is seen before it is woken or handed anything; any other look reuses the
 * last kept verdict (KEEP says which: never an unsure one) younger than RUNNING_MS, reading only when there is
 * none. NOW is the clock.
 */
export function recordGate<T>(
  read: () => T,
  keep: (says: T) => boolean,
  runningMs: number = RUNNING_RECORD_MS,
  now: () => number = Date.now,
): (fresh: boolean) => T {
  let last: { at: number; says: T } | null = null;
  return (fresh) => {
    if (!fresh && last && now() - last.at < runningMs) return last.says;
    const says = read();
    last = keep(says) ? { at: now(), says } : null;
    return says;
  };
}

type Hello = Extract<DriverTell, { tell: "hello" }>;
/** What became of a text the driver was given. */
type Outcome = { via: string } | { error: string };
/** A claim, as the driver holds it: the messages, the stamp that marks them as this claim's, and who they are for. */
type Claim = { ids: string[]; at: number; who: Who | null };
type Log = (event: string, data?: Record<string, unknown>) => void;

const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The session's messages: claimed, handed over by SAY and settled. The driver's outcomes come in through `heard`. */
class Mail {
  /** In the thread, as the driver said: never handed over again. */
  private readonly given = new Set<string>();
  /** Being handed over or settled now: whatever their claims look like, they are in hand. */
  private readonly inHand = new Set<string>();
  private readonly waiting = new Map<string, (o: Outcome) => void>();
  private unread = "";
  private unfreed = "";
  private failures = 0;
  /** The driver is gone: nothing more is tried again. */
  private over = false;
  /** When a look may hand over again, ms. */
  againAt = 0;

  private readonly box: () => string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pollMs: number;
  private readonly say: (s: CompanionSay) => void;
  private readonly log: Log;

  constructor(opts: {
    box: () => string;
    env: NodeJS.ProcessEnv;
    pollMs: number;
    say: (s: CompanionSay) => void;
    log: Log;
  }) {
    this.box = opts.box;
    this.env = opts.env;
    this.pollMs = opts.pollMs;
    this.say = opts.say;
    this.log = opts.log;
  }

  private isOurs(m: any): boolean {
    return this.given.has(String(m.id)) || this.inHand.has(String(m.id));
  }

  /** The messages a look has to do with, in one read: those not claimed, and those claimed and shown to nobody. */
  pending(): any[] {
    return this.read((m) => !(m.deliveredAt && m.shownTo?.length) && !this.isOurs(m));
  }

  /**
   * Gives back what is claimed, shown to nobody and not in hand, so this look hands it over: whoever claimed it was cut
   * off (a driver or companion killed, a call whose answer was lost). Judged by what the mailbox says at each look; one
   * that can't be given back yet (a dead one's lock stands) is a later look's.
   */
  freeStranded() {
    const left = this.read((m) => m.deliveredAt && !m.shownTo?.length && !this.isOurs(m));
    if (!left.length) return;
    try {
      const freed = releaseDelivered(this.box(), left).map((m) => String(m.id));
      if (freed.length) this.log("mail left claimed given back", { messages: freed });
      this.unfreed = "";
    } catch (e) {
      // fallback: tried again by the next look, which hands over what is free meanwhile
      const error = errorOf(e);
      if (error !== this.unfreed) this.log("mail left claimed not given back", { error });
      this.unfreed = error;
    }
  }

  /** The messages not delivered, not shown to WHO and not handed over before. */
  fresh(who: Who | null): any[] {
    return this.read((m) => !m.deliveredAt && !isShownTo(m, who) && !this.isOurs(m));
  }

  /** The mailbox's messages that are WANTED; none where it can't be read, which is logged once. */
  private read(wanted: (m: any) => boolean): any[] {
    try {
      const dir = this.box();
      if (!mayHold(dir)) return [];
      const list = listMessages(dir).filter(wanted);
      this.unread = "";
      return list;
    } catch (e) {
      // fallback: mail that can't be read now is handed over by a later look, or shown by the hook
      const error = errorOf(e);
      if (error !== this.unread) this.log("mail not read", { error });
      this.unread = error;
      return [];
    }
  }

  /** What became of the text ID, as the driver says. */
  heard(id: string, outcome: Outcome) {
    this.waiting.get(id)?.(outcome);
    this.waiting.delete(id);
  }

  /** The driver is gone: what it never answered for was not taken. */
  driverGone() {
    this.over = true;
    for (const id of [...this.waiting.keys()]) this.heard(id, { error: "the driver ended" });
  }

  private outcomeOf(id: string): Promise<Outcome> {
    return new Promise((resolve) => this.waiting.set(id, resolve));
  }

  /** Releases CLAIMED, so the hook, a watch or a later look delivers them. */
  private release(dir: string, claimed: any[], ids: string[]) {
    try {
      const released = releaseDelivered(dir, claimed).map((m) => String(m.id));
      if (released.length < ids.length)
        this.log("mail claim not released", { messages: ids.filter((id) => !released.includes(id)) });
    } catch (e) {
      this.log("mail claim not released", { messages: ids, error: errorOf(e) });
    }
  }

  /** Marks CLAIMED shown to WHO; false where it can't be: the driver keeps its note then, for the next companion to do it. */
  private shown(dir: string, claimed: any[], who: Who | null, ids: string[]): boolean {
    try {
      markShown(dir, claimed, who);
      return true;
    } catch (e) {
      this.log("mail not marked shown", { messages: ids, error: errorOf(e) });
      return false;
    }
  }

  /** Claims MAIL, hands its text to the thread, then marks it shown to WHO; a refusal releases the claim. */
  async handOver(mail: any[], who: Who | null): Promise<void> {
    const dir = this.box();
    const text = randomUUID();
    const at = Date.now();
    // Held by the driver before it is made: a companion started after this one died can tell the claim is ours.
    const claim: Claim = { ids: mail.map((m) => String(m.id)), at, who };
    for (const id of claim.ids) this.inHand.add(id);
    this.say({ say: "hold", id: text, note: claim });
    let claimed: any[] = [];
    try {
      claimed = markDelivered(dir, mail, at);
    } catch (e) {
      this.log("mail not claimed", { error: errorOf(e) });
    }
    if (!claimed.length) return this.settled(text, claim.ids);
    const ids = claimed.map((m) => String(m.id));
    let outcome: Outcome;
    try {
      const words = inboxText(claimed, this.env);
      const answer = this.outcomeOf(text);
      this.say({ say: "take", id: text, text: words });
      outcome = await answer;
    } catch (e) {
      outcome = { error: errorOf(e) };
    }
    if ("error" in outcome) {
      this.failures++;
      const retryMs = mailRetryMs(this.failures, this.pollMs);
      this.againAt = Date.now() + retryMs;
      if (this.failures === 1)
        this.log("mail not handed over", { messages: ids, error: outcome.error, retryMs });
      this.release(dir, claimed, ids);
    } else {
      const after = this.failures ? { after: this.failures } : {};
      this.log("mail handed over", { messages: ids, via: outcome.via, ...after });
      this.failures = 0;
      this.againAt = 0;
      for (const id of ids) this.given.add(id);
      if (!this.shown(dir, claimed, who, ids)) return this.letGo(claim.ids);
    }
    this.settled(text, claim.ids);
  }

  /** TEXT is done with, its messages IDS no longer in hand: what became of each is as the mailbox says. */
  private settled(text: string, ids: string[]) {
    this.letGo(ids);
    this.say({ say: "settled", id: text });
  }

  private letGo(ids: string[]) {
    for (const id of ids) this.inHand.delete(id);
  }

  /** Settles TEXT, which a companion before this one left: released when the driver never took it, else marked shown. */
  async recover(text: HandedText): Promise<void> {
    const { ids, at, who } = text.note as Claim;
    for (const id of ids) this.inHand.add(id);
    let outcome: Outcome;
    if (text.state === "taking") outcome = await this.outcomeOf(text.id);
    else if (text.state === "taken") outcome = { via: text.via };
    else outcome = { error: text.state === "refused" ? text.error : "never handed over" };
    const dir = this.box();
    let claimed: any[] | null = null;
    for (let failures = 0; !claimed;) {
      try {
        // Those this claim stamped: one another reader delivered meanwhile bears another stamp.
        claimed = listMessages(dir).filter(
          (m) => ids.includes(String(m.id)) && Date.parse(m.deliveredAt ?? "") === at,
        );
      } catch (e) {
        // Tried again after a hand-over's back-off; one still unsettled at the end, the driver tells the next of.
        if (!failures++) this.log("mail claim not settled", { messages: ids, error: errorOf(e) });
        if (this.over) return;
        await new Promise((r) => setTimeout(r, mailRetryMs(failures, this.pollMs)));
        if (this.over) return;
      }
    }
    const mine = claimed.map((m) => String(m.id));
    if ("error" in outcome) {
      if (mine.length) this.release(dir, claimed, mine);
      this.log("mail given back", { messages: mine, why: outcome.error });
    } else {
      for (const id of mine) this.given.add(id);
      if (!this.shown(dir, claimed, who, mine)) return this.letGo(ids);
    }
    this.settled(text.id, ids);
  }
}

/** The companion of one driver: `hear` takes each line it tells, `end` its end. */
export function companion({
  env,
  cli,
  say,
  log,
  pollMs = 5_000,
  slackMs = START_SLACK_MS,
}: {
  env: NodeJS.ProcessEnv;
  /** The session's program: its account's are the limits told. */
  cli: string;
  say: (s: CompanionSay) => void;
  log: Log;
  pollMs?: number;
  slackMs?: number;
}): { hear(t: DriverTell): void; end(): Promise<void> } {
  const sessions = env.RISA_SESSIONS_DIR || "";
  let driver: Hello | null = null;
  let chat: CodexChat | null = null;
  let answers: ReturnType<typeof codexAnswers> | null = null;
  let idle = false;
  let due = false;
  let ended = false;
  let sizeUnplaced = false;
  const session = () => driver!.session;
  const mail = new Mail({
    // The sessions folder is <main>/.loops/.sessions.
    box: () => sessionMailbox(dirname(dirname(sessions)), session(), env),
    env,
    pollMs,
    say,
    log,
  });

  /**
   * The session's record against its driver: `mine` (with who it names) while it names it; `unsure` when it
   * can't be read, or in the start's slack isn't written yet or still names the driver before this one (a
   * resume's record is written once this one is up; no wake then); else why the session is over.
   */
  const recordSays = (): { mine: Who | null } | "unsure" | { end: string } => {
    const { pid, startedMs } = driver!;
    let record: { pid?: unknown; ended?: unknown; started?: unknown } | null;
    try {
      record = readRecordStrict(sessions, session());
    } catch (e) {
      log("record not read", { error: errorOf(e) });
      return "unsure";
    }
    const starting = Date.now() - startedMs <= slackMs;
    if (!record) return starting ? "unsure" : { end: "the session's record is gone" };
    // The pid first: a resumed session's old record is often ended too, and says nothing of this driver.
    if (Number(record.pid) !== pid)
      return starting ? "unsure" : { end: `the session's record names pid ${record.pid}` };
    if (record.ended) return { end: "the session's record is ended" };
    return {
      mine: typeof record.started === "string" ? { session: session(), started: record.started } : null,
    };
  };
  const isMine = () => {
    const says = recordSays();
    return says !== "unsure" && "mine" in says;
  };
  // A look that may wake the thread or hand mail over reads the record afresh; any other, at most every RUNNING_RECORD_MS.
  const recordNow = recordGate(recordSays, (says) => says !== "unsure");

  /** The look under way, or the last one. */
  let look: Promise<void> = Promise.resolve();
  let looking = false;
  const lookOnce = async () => {
    // Who the mail is shown to waits for the record; a first pass with no one filters by delivery alone.
    if (!mail.pending().length && !(idle && due)) return;
    // A running look comes here only with mail pending: it may hand that over, and so reads the record afresh,
    // unless a failed hand-over's back-off still waits (RISA-4261).
    const fresh = idle || Date.now() >= mail.againAt;
    const says = recordNow(fresh);
    if (says === "unsure") return;
    if (!("mine" in says)) {
      if (idle) say({ say: "over", why: says.end });
      return;
    }
    // Only for the session's own driver: another's companion may hold one in hand. With no one to name, a message
    // handed over is stamped as shown to nobody too, so none is told from a stranded one.
    if (says.mine) mail.freeStranded();
    const list = mail.fresh(says.mine);
    if (list.length) {
      // A verdict reused for a back-off's look hands nothing over, though the back-off ran out meanwhile.
      if (fresh && Date.now() >= mail.againAt) await mail.handOver(list, says.mine);
      return;
    }
    if (!idle || !due) return;
    due = false;
    say({ say: "wake" });
  };
  const startLook = () => {
    if (ended || !driver || !sessions) return;
    // Beside the mail's look: a hub that is slow to list the asks holds up no message.
    answers?.look();
    if (looking) return;
    looking = true;
    look = lookOnce()
      // A later look tries again; thrown on, it would end the companion.
      .catch((e: unknown) => log("look failed", { error: errorOf(e) }))
      .finally(() => (looking = false));
  };
  let timer: NodeJS.Timeout | null = null;
  let recovered: Promise<unknown> = Promise.resolve();

  const storeSize = (size: number) => {
    if (!sessions) {
      if (!sizeUnplaced) log("size not stored: no RISA_SESSIONS_DIR");
      sizeUnplaced = true;
      return;
    }
    try {
      writeCodexSize(sessions, session(), { pid: driver!.pid, size });
    } catch (e) {
      log("size not stored", { error: errorOf(e) });
    }
  };
  const storeLimits = ({ limits, at }: Extract<DriverTell, { tell: "usage" }>) => {
    const dir = usageDirOf(env);
    if (!dir) return;
    try {
      writeReading(dir, {
        session: session(),
        pid: driver!.pid,
        limits,
        now: at,
        account: adapterFor(cli).account.key(env),
      });
    } catch (e) {
      log("usage reading not written", { error: errorOf(e) });
    }
  };
  /** A turn's word on the login, noted for the account as a Claude session's hook notes it: the dispatcher asks, and starts wait. */
  const storeLogin = ({ refused, at }: Extract<DriverTell, { tell: "login" }>) => {
    try {
      noteLogin(
        env,
        adapterFor(cli).account.key(env),
        refused ? { refusedAt: at, error: "authentication_failed" } : { goodAt: at },
      );
    } catch (e) {
      log("login not noted", { refused, error: errorOf(e) });
    }
  };
  /** The denial filed as a fault: the session can't do its work, and no quiet-stall watch sees it. */
  const report = (t: Extract<DriverTell, { tell: "denial" }>) => {
    const args = [
      "report",
      `Codex session ${session()}: its sandbox denied a write, so its work stalls`,
      "--evidence",
      `${t.line}\nCommand: ${t.command}\nThread: ${t.thread}, log: ${t.log}`,
      "--workaround",
      "none inside the session: name the folder in its writable roots (agent-cli.ts homeFolders, launch-facts.ts launchOf) and restart it",
    ];
    const done = (event: string, data: Record<string, unknown>) => {
      log(event, data);
      say({ say: "reported" });
    };
    const r = spawn("risa", args, { cwd: t.cwd, env, stdio: "ignore" });
    r.on("error", (e: Error) => done("sandbox denial not reported", { error: e.message }));
    r.on("exit", (code: number | null) =>
      done(code === 0 ? "sandbox denial reported" : "sandbox denial not reported", { code }),
    );
  };

  return {
    hear(t) {
      if (t.tell !== "hello" && !driver) return log("told before hello", { told: t.tell });
      switch (t.tell) {
        case "hello":
          driver = t;
          idle = t.idle;
          due = t.due;
          chat = codexChat({ hello: t, env, cli, mine: isMine, say, log });
          if (sessions)
            answers = codexAnswers({
              main: dirname(dirname(sessions)),
              session: t.session,
              env,
              started: () => {
                const says = recordSays();
                return says !== "unsure" && "mine" in says ? (says.mine?.started ?? null) : null;
              },
              say,
              log,
              retryMs: (failures) => mailRetryMs(failures, pollMs),
            });
          if (idle) answers?.idle();
          recovered = Promise.all(
            t.texts
              .filter((x) => !chat?.owns(x))
              .map((text) => (answers?.owns(text) ? answers.recover(text) : mail.recover(text))),
          );
          timer = setInterval(startLook, pollMs);
          return startLook();
        case "turn-start":
          idle = false;
          due = false;
          answers?.turnStart();
          return chat?.turnStart(t.turnId);
        case "turn-end":
          return chat?.turnEnd(t);
        case "unsaved":
          return chat?.unsaved(t);
        case "idle":
          idle = true;
          due = t.due;
          answers?.idle();
          if (due) startLook();
          return;
        case "draft":
          return void wakeTender(env);
        case "size":
          return storeSize(t.size);
        case "usage":
          return storeLimits(t);
        case "login":
          return storeLogin(t);
        case "denial":
          return report(t);
        case "taken":
          chat?.heard(t.id, "taken");
          answers?.heard(t.id, { via: t.via });
          return mail.heard(t.id, { via: t.via });
        case "refused":
          chat?.heard(t.id, "refused");
          answers?.heard(t.id, { error: t.error });
          return mail.heard(t.id, { error: t.error });
        case "unsure":
        case "confirmed":
        case "entered":
          return chat?.heard(t.id, t.tell);
      }
    },
    async end() {
      ended = true;
      if (timer) clearInterval(timer);
      mail.driverGone();
      answers?.end();
      // Not a recovery that waits to try again: the look, and what is settled at once.
      await Promise.all([
        chat?.end(),
        look,
        Promise.race([recovered, new Promise((r) => setTimeout(r, 1_000))]),
      ]);
    },
  };
}

/** Runs the companion on this process's stdin and stdout; SAY stands in for how a line goes out (tests). */
export function main(
  args: string[],
  // Written at once: what was said before a kill is in the pipe.
  say = (s: CompanionSay): void => void writeSync(1, `${JSON.stringify(s)}\n`),
) {
  const ms = (flag: string): number | undefined => {
    const i = args.indexOf(flag);
    return i < 0 ? undefined : Number(args[i + 1]);
  };
  const at = args.indexOf("--cli");
  // A driver v0.37.2 or before started runs this with no --cli: it is of the first program that takes a companion.
  const cli = at < 0 ? adapters().find((a) => a.can.companion)?.id : args[at + 1];
  if (!cli) throw new Error("codex-companion: needs --cli <program>");
  const c = companion({
    env: process.env,
    cli,
    say,
    log: (event, data = {}) =>
      void writeSync(
        2,
        `${JSON.stringify({ risa: "codex-companion", at: new Date().toISOString(), event, ...data })}\n`,
      ),
    pollMs: ms("--poll-ms"),
    slackMs: ms("--slack-ms"),
  });
  // The session's stop signals its whole group: the driver still has things to tell, and its end is this one's.
  process.on("SIGTERM", () => {});
  process.on("SIGINT", () => {});
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      c.hear(JSON.parse(line) as DriverTell);
    }
  });
  process.stdin.on("end", () => void c.end().then(() => process.exit(0)));
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
