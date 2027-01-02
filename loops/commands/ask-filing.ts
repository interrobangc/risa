// `risa ask --question|--report` (ask-front.ts, whose head says what it takes): the checks that refuse a
// question, its skeptic, a topic's one card, the filing, and what the asker is told to wait for.
import {
  type Wanted,
  askSkeptic,
  getRecord,
  namedSkepticDir,
  questionHash,
  recordVerdict,
  useRecord,
} from "../review/door.ts";
import {
  COORDINATOR_LINE,
  DEFAULT_WAIT_MIN,
  DISPATCHER_SESSIONS,
  NEVER_DEFAULT,
  RELAY_LINE,
  TENDER_LINE,
  UNRELAYED_LINE,
  asksProjectOf,
  createAsk,
  dismissUnanswered,
  filedReach,
  getAsk,
  hubOut,
  queueEntries,
  shorten,
  standingReportIn,
  unseenFrom,
  validateAsk,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { notify, runBounded } from "../config/host.ts";
import { NO_CARD_WAIT, fixRules, secondCard } from "../planning/door.ts";
import {
  awayNow,
  callerSession,
  callingSession,
  factsPaths,
  userFacing,
  waitCommand,
  whoIsLive,
} from "../sessions/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { dirOf, fail, nowOf, parse } from "./ask-args.ts";
import type { Options } from "./ask-args.ts";
import { goBetweenAttending, holdersBeside, minutesOf, windowsOf } from "./ask-facts.ts";
import { askPort, askWaitCommand, prdRows } from "./card-facts.ts";
import { itemsNamed } from "./item-texts.ts";
import { reviewFlags, reviewerLaunch } from "./reviewer-launch.ts";

/** What `ask` prints under a queued ask's id (asks-queue.ts). */
const QUEUED_LINE =
  "Queued on this machine: the hub isn't answering. It is filed when the hub is back; the user can't see it until then.";

async function tell(ask: { id: string; kind: string; topic: string; text: string }) {
  const name = loadConfig().config.name;
  const project = name.replace(/^./, (c: string) => c.toUpperCase());
  // One limit for both (RISA-1171): a test scales it, so a loaded run's stub isn't cut off.
  const limit = Number(process.env.RISA_ASK_NOTIFY_TIMEOUT) || 10;
  const shown = await notify(`${project} ${ask.kind}: ${ask.topic}`, shorten(ask.text, 200), limit);
  if (shown && shown !== "ok") console.error(`warning: the desktop notification ${shown} (ignored)`);
  const hook = process.env.RISA_ASK_NOTIFY;
  if (hook) {
    const r = await runBounded(
      "sh",
      ["-c", `${hook} "$@"`, "sh", ask.id, ask.kind, ask.topic, ask.text],
      limit,
    );
    if (r !== "ok") console.error(`warning: RISA_ASK_NOTIFY ${r} (ignored)`);
  }
}

/** The refusal for TOPIC's card still in this machine's queue (neither filed nor refused), else null. */
function queuedCard(dir: string, topic: string) {
  const held = queueEntries(dir).find(
    (x) => !x.hubId && x.refused == null && x.doc?.card === true && x.doc?.topic === topic,
  );
  return held
    ? `${topic}'s card is already queued here as ${held.id}: it is filed when the hub is back; nothing was filed`
    : null;
}

/** RISA_ASK_DEFAULT_MIN: the minutes a defaulting question waits. */
const waitMinutes = () => minutesOf("RISA_ASK_DEFAULT_MIN", DEFAULT_WAIT_MIN);
/** File a question or a report; WAIT is `ask --wait`. */
export async function fileAsk(
  argv: string[],
  wait: (dir: string, id: string, timeout: string | undefined) => Promise<void>,
) {
  const { opts, rest } = parse(
    argv,
    [
      "topic",
      "question",
      "report",
      "option",
      "own-words",
      "recommend",
      "session",
      "wait",
      "timeout",
      "here-topic",
      "here-session",
      "skeptic",
      "evidence",
      "reworded",
      "replaces",
      "chose",
      "blocks",
      "once",
    ],
    ["defaults", "waits", "decided", "card", "no-wait", "unless-same", "unanswered"],
  );
  if (rest.length) fail(`ask: unexpected ${rest.join(" ")} (quote the text)`);
  const dir = dirOf();
  if (opts.wait != null) return wait(dir, opts.wait, opts.timeout);
  if ((opts.question == null) === (opts.report == null))
    fail("ask needs one of --question <text> or --report <text>");
  const unseen = unseenFrom(dir);
  if (unseen)
    fail(
      `nothing was filed, as nobody would see it: ${unseen}'s asks are on the hub, and this checkout's are still in files (${dir}). Send it to the coordinator instead: ${toolCmd.prd} message ${unseen} --to coordinator "<text>". \`${toolCmd.prd} asks --move\` in this checkout mends it for good, at the user's word: its old asks are set aside`,
    );
  const kind: "question" | "report" = opts.question != null ? "question" : "report";
  const waitMin = waitMinutes();
  if (opts["no-wait"] && !opts.card) fail("--no-wait goes with --card: only a card is filed unwaited");
  if (opts.replaces != null && !opts.card)
    fail("--replaces goes with --card: a redraft's, naming the card it replaces");
  if (opts.card) {
    if (opts.topic == null) fail("a card names its topic: add --topic <topic>");
    if (kind === "report") fail("a card is a question: drop --report");
    if (opts.decided) fail("a card is the user's to answer: drop --decided");
    if (opts.defaults)
      fail(
        `a card never defaults: drop --defaults. When the user said not to wait for their answer, flag its row (${toolCmd.backlog} prd set ${opts.topic} flags+=${NO_CARD_WAIT}) and file it with --waits --no-wait: the plan goes on, and they can still answer`,
      );
    if (!opts.waits) fail("a card waits for the user: add --waits");
  }
  if (kind === "report" && (opts.defaults || opts.waits))
    fail("a report neither defaults nor waits: drop --defaults/--waits");
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  if (kind === "question" && opts.recommend != null && !opts.defaults && !opts.waits)
    fail(
      `a question with a recommendation must say what silence means: --defaults (it takes the recommendation after ${waitMin} min with no answer) or --waits (it waits for the user however long it takes). Never --defaults for ${NEVER_DEFAULT}: those take --waits. Nothing was filed`,
    );
  if (kind === "report" && (opts.skeptic ?? opts.evidence ?? opts.reworded ?? opts.decided) != null)
    fail("a report needs no skeptic: drop --evidence/--reworded/--skeptic/--decided");
  const past = ["evidence", "reworded", "skeptic"].filter((o) => opts[o] != null);
  if (past.length > 1) fail(`a question takes one of --${past.join(", --")}`);
  if (opts.unanswered) refuseUnanswered(dir, opts, past);
  if (opts.decided && (opts.evidence ?? opts.reworded) != null)
    fail("--decided files a verdict you recorded (--skeptic <id>): with --evidence the skeptic decides");
  if (opts.decided && (opts.skeptic == null || opts.chose == null))
    fail("ask --decided needs --skeptic <id> and --chose <option>");
  if (!opts.decided && opts.chose != null) fail("--chose goes with --decided");
  if (kind === "report" && opts.blocks != null) fail("a report blocks nothing: drop --blocks");
  if (kind === "report" && opts["own-words"]) fail("a report has no options: drop --own-words");
  if (opts["unless-same"] && kind !== "report") fail("--unless-same goes with --report");
  if (opts.once != null && (kind !== "report" || !opts.once.trim())) fail("--once <key> goes with --report");
  if (opts.blocks != null && !["now", "soon", "no"].includes(opts.blocks))
    fail(`--blocks takes now, soon or no, not ${opts.blocks}`);
  const input = {
    kind,
    topic: opts.topic || opts["here-topic"] || fail("ask needs --topic <topic> outside a worktree"),
    text: opts.question ?? opts.report,
    options: opts.option,
    ownWords: opts["own-words"] ?? [],
    recommended: opts.recommend ?? null,
    defaults: Boolean(opts.defaults) && !opts.decided,
    waitMin,
    chose: opts.chose ?? null,
    blocks: opts.blocks ?? null,
    card: Boolean(opts.card),
    unwaited: Boolean(opts["no-wait"]),
  };
  // Everything that can refuse the question comes first: using the record spends it.
  let { chose, recommended } = validateAsk(input as Parameters<typeof validateAsk>[0]);
  if (input.card) refuseCard(dir, input.topic, opts.skeptic, opts.replaces);
  // The old card's answer, when it has one already (RISA-5253).
  const replacedAnswer = opts.replaces == null ? null : answerOf(dir, opts.replaces);
  const session = opts.session || process.env.RISA_SESSION || opts["here-session"] || null;
  if (opts.evidence != null) {
    // Loaded here alone: only this way of filing runs a skeptic.
    const got = await askSkeptic({
      question: input.text,
      options: input.options,
      recommended,
      askerClass: classOf(opts),
      topic: input.topic,
      file: opts.evidence,
      skepticDir: skepticDirOf(),
      session,
      fixRules,
      itemsNamed,
      launch: () => reviewerLaunch({ kind: "ask", topic: input.topic }),
      flags: reviewFlags(input.topic),
    });
    if (got.wording) {
      console.log(
        `Nothing was filed: the skeptic (${got.id}) wants the question reworded first.\n\n${got.wording}\n\nCorrect it and file it again with --reworded ${got.id} in place of --evidence: no second skeptic reads it.`,
      );
      process.exitCode = 3;
      return;
    }
    if (got.note) console.log(got.note);
    opts.skeptic = got.id;
    if (got.verdict === "decide") {
      opts.decided = true;
      chose = input.chose = got.option;
      input.recommended = null;
      input.defaults = false;
    }
    // The skeptic took its time: another session may have filed the card meanwhile.
    if (input.card) refuseCard(dir, input.topic, got.id, opts.replaces);
  } else if (opts.reworded != null) opts.skeptic = rewordVerdict(opts, input, session);
  const skeptic = kind === "question" ? spendVerdict(opts, input, chose) : null;
  if (opts["unless-same"]) {
    // The same text as this machine's newest standing report (open or dismissed by the user):
    // nothing filed (RISA-2112). A hub out of reach files (queues) as any ask does.
    let same = null;
    try {
      same = standingReportIn(dir, { topic: input.topic, session, text: input.text });
    } catch (e) {
      if (!hubOut(e)) throw e;
    }
    if (same) {
      console.log(same.id);
      console.log("Unchanged: the same report is standing; nothing was filed.");
      return;
    }
  }
  // Only the go-between's, the tender's and the coordinator's records decide who takes it: a pass over every
  // record asked the daemon of each dead headless one (2-6 minutes under load, RISA-3422). They are read
  // once, when any is asked for.
  let holders: ReturnType<typeof holdersBeside> | undefined;
  const beside = () => (holders ??= holdersBeside(dir));
  const reach = filedReach(
    { open: kind === "question" && !opts.decided, session, topic: input.topic },
    {
      coordinator: () => whoIsLive(beside().seats).coordinator,
      tender: () => whoIsLive(beside().seats).tender,
      attending: () => goBetweenAttending(dir, beside()),
    },
  );
  const record = createAsk(dir, {
    ...input,
    session,
    // Who waits on it (sessions/wait-any.ts): the dispatcher's own sessions' is the dispatcher's.
    asker:
      kind === "question" && !DISPATCHER_SESSIONS.includes(session ?? "")
        ? callerSession(factsPaths(dir).main, process.env)
        : null,
    skeptic,
    ...reach,
    // A down hub queues it here (asks-queue.ts), but never a dispatcher's question: it is
    // asked again on a later tick, and the dispatcher reads only a<n> ids.
    queue: !(kind === "question" && DISPATCHER_SESSIONS.includes(session ?? "")),
    once: opts.once ?? null,
    now: nowOf(),
  });
  console.log(record.id);
  if (record.reused) {
    // Whoever filed it told of it: a repeat notifies nobody.
    console.log("A report was filed under that key before: nothing was filed.");
    return;
  }
  if (opts.replaces != null) console.log(retireCard(dir, opts.replaces, record, replacedAnswer));
  if (input.card) await tellAcceptor(dir, record);
  if (record.queued) {
    console.log(QUEUED_LINE);
    if (opts.decided)
      console.log(`Decided by the skeptic: "${record.answer}" (${skeptic!.why}). Carry on with it.`);
    else if (kind === "question")
      console.log(`Then wait in the background: ${waitCommand(`ask --wait ${record.id}`)}`);
    return;
  }
  if (opts.decided) {
    console.log(
      `Decided by the skeptic: "${record.answer}" (${skeptic!.why}). Carry on with it; the user can veto it under "decided for you". Nothing to wait for.`,
    );
    return;
  }
  if (kind === "question") {
    if (record.for === "coordinator") console.log(COORDINATOR_LINE);
    else if (record.for === "tender") console.log(TENDER_LINE);
    else if (record.push === "go-between") console.log(RELAY_LINE);
    else console.log(UNRELAYED_LINE);
    console.log(`Then wait in the background: ${waitCommand(`ask --wait ${record.id}`)}`);
  } else console.log("Filed: a report, which never rings the user's phone.");
  // The coordinator's is its message, never a notification on the user's screen.
  if (record.for === "coordinator") return tellFiled(dir, record);
  await tell(record);
}

/**
 * Puts RECORD, filed for the coordinator, in its mailbox. A failed send is a warning: the question is filed,
 * and reaches the user as its window ends.
 */
async function tellFiled(dir: string, record: Ask) {
  // Loaded here alone: no other filing sends a message.
  const { mailCoordinator } = await import("./coordinator-mail.ts");
  try {
    await mailCoordinator(factsPaths(dir).main, record, {
      session: DISPATCH_SESSION,
      opening: "The dispatcher: yours to settle,",
      windows: windowsOf(),
      now: nowOf(),
    });
  } catch (e) {
    console.error(
      `warning: ${record.id}'s message to the coordinator failed: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * Sends CARD, just filed, to the session that accepts cards while away mode is on, whether or not a backlog session
 * is live. What can't be sent is a warning: the card is filed, and waits for the user.
 */
async function tellAcceptor(dir: string, card: Ask) {
  try {
    const { cards } = awayNow().row ?? {};
    if (!cards) return;
    const { main } = factsPaths(dir);
    // Loaded here alone: no other filing sends a card.
    const { mailCard, senderFrom } = await import("./card-mail.ts");
    const failed = card.queued
      ? `${card.id} is queued here, so ${cards.project}/${cards.session} isn't sent it: it waits for the user`
      : mailCard(
          card,
          asksProjectOf(dir, process.env),
          cards,
          await senderFrom(main, callerSession(main, process.env), process.env),
        );
    if (failed) console.error(`warning: ${failed}`);
    else console.log(`Away mode: sent to ${cards.project}/${cards.session}, which may accept it.`);
  } catch (e) {
    console.error(
      `warning: whether a session accepts cards couldn't be read (${e instanceof Error ? e.message : String(e)}): ${card.id} waits for the user`,
    );
  }
}

/** The card ID's answer, or null: not yet, or the asks can't be read now. */
function answerOf(dir: string, id: string): string | null {
  try {
    return getAsk(dir, id)?.answer ?? null;
  } catch (e) {
    if (!hubOut(e)) throw e;
    // fallback: with the hub out the card is queued, and what to do with the old one is said then
    return null;
  }
}

/**
 * Dismisses the card ID, which RECORD's takes the place of (RISA-5113), unless the user answered it
 * meanwhile; what it did, in a line. ANSWERED: its answer, for one replaced after it: said, so none is passed over unread.
 */
export function retireCard(
  dir: string,
  id: string,
  record: { id: string; queued?: unknown },
  answered: string | null = null,
): string {
  if (answered) return `${id} keeps its answer, "${answered}": ${record.id} takes its place`;
  const byHand = `dismiss it with ${toolCmd.prd} asks --done ${id}`;
  if (record.queued) return `${id} still waits, the hub out of reach: once it is back, ${byHand}`;
  try {
    // Read and dismissed under the ask's one lock: an answer given in between is never dismissed unread.
    const { written, ask: old } = dismissUnanswered(dir, id, { now: nowOf() });
    if (old.answeredAt)
      return `${id} was answered "${old.answer}" as this one was filed: read that answer first; ${record.id} waits beside it`;
    if (!written) return `${id} was already dismissed: ${record.id} takes its place`;
    return `${id} is dismissed: ${record.id} takes its place`;
  } catch (e) {
    return `${id} couldn't be dismissed (${e instanceof Error ? e.message : String(e)}): ${byHand}`;
  }
}

/** Refuse TOPIC's card when it can't be filed: its verdict (SKEPTICID) is a plan's, or it has one already that REPLACES doesn't name. */
function refuseCard(dir: string, topic: string, skepticId: string | undefined, replaces?: string) {
  // A plan record's `your call` is a plain --waits question, never a second card: read
  // without spending, before the second-card gate (RISA-2334).
  const skDir = namedSkepticDir();
  if (
    skepticId != null &&
    skDir &&
    (getRecord(skDir, skepticId) as { kind?: string } | null)?.kind === "plan"
  )
    fail(
      `${skepticId} is a plan record: its \`your call\` finding is a plain question, not a card: \`${toolCmd.prd} ask --waits --topic ${topic} --skeptic ${skepticId} …\` (drop --card); nothing was filed`,
    );
  // One card per topic: a reopened planner plans to its answered card (planning's secondCard).
  const rows = () => {
    try {
      return prdRows(process.cwd());
    } catch (e) {
      return fail(`${e instanceof Error ? e.message : e}; nothing was filed`);
    }
  };
  // This machine's queue may hold the topic's card, the hub out of reach or back but not
  // yet flushed (RISA-2265, RISA-2267): createAsk would file a second.
  let why = queuedCard(dir, topic);
  if (!why) {
    try {
      why = secondCard(askPort(dir), topic, { rows, waitLine: askWaitCommand, replaces });
    } catch (e) {
      // A hub out of reach: createAsk queues the card here (asks-store.ts). Only HubDown
      // queues: a too-old hub (HubOld) would fail createAsk after the skeptic record is
      // spent, so it fails here, the record unspent (RISA-2268).
      if ((e as any)?.name !== "HubDown") {
        if (hubOut(e)) fail(`${(e as Error).message}; nothing was filed`);
        throw e;
      }
    }
  }
  if (why) fail(why);
}

/**
 * Refuses `--unanswered` but for a question its session put to the user itself, in text, a moment ago (RISA-6079):
 * they have read it, so no skeptic settles or rewords it. PAST: the skeptic's flags given.
 */
function refuseUnanswered(dir: string, opts: Options, past: string[]) {
  if (opts.question == null) fail("--unanswered goes with --question");
  if (opts.card || opts.decided || past.length)
    fail(
      "--unanswered files a question the user read in your text and didn't answer, with no skeptic: drop --card, --decided, --evidence, --reworded and --skeptic",
    );
  const session = callingSession(factsPaths(dir).main, process.env);
  // One with no record can't be told to be such a session.
  if (!session?.kind || !userFacing(session))
    fail(
      `--unanswered is for a session that talks to the user itself, and ${session?.name ?? "this shell"} isn't known to: file it with --evidence <file>. Nothing was filed`,
    );
}

const skepticDirOf = () =>
  namedSkepticDir() || fail(`RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);

/** What silence means to a question. One with no recommendation can't default, so it counts as --waits. */
const classOf = (opts: Options) => (opts.defaults ? "defaults" : "waits");

/**
 * `--reworded <id>`: spend the verdict that asked for other wording, and record it again for the
 * question as it now reads, in the class it was judged in; returns the new record's id.
 */
function rewordVerdict(
  opts: Options,
  input: { topic: string; text: string; options: string[] },
  session: string | null,
): string {
  const dir = skepticDirOf();
  const first = useRecord(dir, opts.reworded, {
    use: "reword",
    topic: input.topic,
    askerClass: classOf(opts),
  });
  return recordVerdict(dir, {
    kind: "ask",
    verdict: "ask",
    why: first.why,
    topic: input.topic,
    session,
    question: input.text,
    offers: input.options,
    askerClass: first.askerClass,
    model: first.model,
  }).id;
}

/**
 * Spend the --skeptic record this question needs; returns what the ask keeps of
 * it, or null for a dispatcher's question, or one the user has read (--unanswered). Only an explicit --session exempts,
 * so an inherited RISA_SESSION can't.
 */
function spendVerdict(
  opts: Options,
  input: { topic: string; text: string; options: string[] },
  chose: string | null,
) {
  if (opts.skeptic == null) {
    if (opts.unanswered || DISPATCHER_SESSIONS.includes(opts.session)) return null;
    fail(
      `a question goes to a skeptic first: add --evidence <file> (your recommendation's evidence, in a file outside the worktree). This command then runs the skeptic and files the question or its decision; it can take 10 minutes, so run it in the background. Nothing was filed. With a verdict already recorded, pass --skeptic <id>`,
    );
  }
  const dir = skepticDirOf();
  const hash = questionHash(input.text, input.options);
  const wanted: Wanted = opts.decided
    ? {
        use: "decided",
        topic: input.topic,
        questionHash: hash,
        chose,
        askerClass: opts.waits ? "waits" : "defaults",
      }
    : {
        use: "ask",
        topic: input.topic,
        questionHash: hash,
        askerClass: classOf(opts),
        question: input.text,
      };
  const { id, kind, verdict, why, trigger } = useRecord(dir, opts.skeptic, wanted) as {
    id: string;
    kind?: string;
    verdict: string;
    why: string;
    trigger?: string;
  };
  // A hard record (Fable's call) keeps its kind and trigger, so the listing names it.
  return kind === "hard" ? { id, kind, trigger, verdict, why } : { id, verdict, why };
}
