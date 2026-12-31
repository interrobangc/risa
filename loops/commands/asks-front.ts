// `risa asks` (ask-front.ts, whose head says what each option does): the list, the review, the relay, the
// tidy, the watch, the hand-overs and the move to the hub. Who relays, pushes or holds an ask is attention's.
import type { MoveResult } from "../attention/asks-import.ts";
import {
  ALL_THERE,
  ARCHIVE_DAYS,
  REPORT_DAYS,
  AskError,
  answeredLine,
  askNamed,
  awaitsAnswer,
  clearShown,
  clock,
  dismissAsk,
  dismissAsks,
  formatArchived,
  formatAsk,
  formatAsks,
  formatAsksShort,
  formatRelay,
  formatReview,
  getAsk,
  handToCoordinator,
  handToUser,
  joinPlans,
  lastShown,
  listAsks,
  markRelayed,
  movedPastWhy,
  pushLine,
  rankAsks,
  recordShown,
  relayPlan,
  setVerdict,
  tidyAsks,
  verdictPushes,
  watchAsks,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { isLateCard } from "../planning/door.ts";
import {
  CAPTAIN_SESSION,
  awayNow,
  callerIdentity,
  coordinatorLiveIn,
  factsPaths,
  fromOrchestrator,
} from "../sessions/door.ts";
import { age } from "../shared/age.ts";
import { daysOf, dirOf, fail, nowOf, parse } from "./ask-args.ts";
import {
  askerLabel,
  askersBeside,
  gatherFacts,
  goBetweenWord,
  holdersBeside,
  relayFacts,
  relayFactsOf,
  relayTimes,
  whoIsLiveIn,
  windowsOf,
} from "./ask-facts.ts";
import { onHeldHub } from "./held-hub.ts";
import {
  askAt,
  chatOf,
  dismissAt,
  markAt,
  ownBeside,
  sharedAsks,
  sharingNow,
  unreadLine,
} from "./shared-asks.ts";

/** What the tidy retires a report on. Landing loads here, on a tidy or a review: a list or a watch needs none of it. */
const retiredBy = async (dir: string) => (await import("../landing/door.ts")).tidyFacts(factsPaths(dir).main);

export async function asks(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    ["done", "relayed", "now", "later", "to-user", "to-coordinator", "show", "topic"],
    [
      "json",
      "short",
      "relay",
      "reports",
      "pushed",
      "go-between",
      "watch",
      "tidy",
      "full",
      "done",
      "shown",
      "move",
      "archived",
      "cards",
    ],
  );
  if (rest.length) fail(`asks: unexpected ${rest.join(" ")}`);
  const dir = dirOf();
  if ((opts.cards || opts.topic != null) && !opts.archived) fail("--cards and --topic go with --archived");
  if (opts.archived) {
    const shown = listAsks(dir, { all: true }).filter(
      (a) => a.archived && (!opts.cards || a.card) && (opts.topic == null || a.topic === opts.topic),
    );
    console.log(opts.json ? JSON.stringify(shown, null, 2) : formatArchived(shown, nowOf()));
    return;
  }
  if (opts.move) {
    const others = Object.keys(opts).filter((k) => k !== "move" && k !== "option");
    if (others.length || opts.option.length) fail("--move takes no other option");
    return move(dir);
  }
  if (opts.pushed && opts.relayed == null) fail("--pushed goes with --relayed <id>");
  if (opts.reports && !opts.relay) fail("--reports goes with --relay");
  if (opts.shown && opts.done !== true) fail("--shown goes with --done");
  if (opts.done === true && !opts.shown) fail("--done needs an id, a list a1,a2,… or --shown");
  if (opts.done === true) {
    const ids = lastShown(dir);
    if (!ids) fail("asks --done --shown: no batch shown (asks --full records one)");
    const { lines } = dismissAsks(dir, ids, { now: nowOf() });
    clearShown(dir);
    console.log(lines.length ? lines.join("\n") : "The batch shown was empty: nothing to dismiss.");
    return;
  }
  if (opts.done != null && opts.done.includes(",")) {
    const words: string[] = opts.done
      .split(",")
      .map((x: string) => x.trim())
      .filter(Boolean);
    const lines = words.flatMap((word) => {
      try {
        const { at, id } = dismissAt(word, { dir });
        return dismissAsks(at, [id], { now: nowOf() }).lines;
      } catch (e) {
        if (!(e instanceof AskError)) throw e;
        return [`${word} not dismissed: ${e.message}`];
      }
    });
    console.log(lines.join("\n"));
    return;
  }
  if (opts.done != null) {
    const { at, id } = dismissAt(opts.done, { dir });
    const a = dismissAsk(at, id, { now: nowOf() });
    console.log(`${askNamed(at, a.id)} dismissed`);
    return;
  }
  if (opts.full || opts.show != null) return review(dir, opts.show);
  if (opts.relayed != null) {
    const { at, id } = markAt(opts.relayed, { dir });
    const a = markRelayed(at, id, { pushed: Boolean(opts.pushed) });
    console.log(`${askNamed(at, a.id)} relayed${a.pushedAt && opts.pushed ? " and pushed" : ""}`);
    return;
  }
  if (opts.now != null || opts.later != null) return judge(dir, { now: opts.now, later: opts.later });
  if (opts["to-user"] != null) {
    const { handed, ask: a } = handToUser(dir, opts["to-user"]);
    if (!handed)
      fail(
        `${a.id} not handed: ${awaitsAnswer(a) ? "it isn't held for the tender or the coordinator" : "it awaits no answer"}`,
      );
    console.log(`${a.id} handed to the user: the next relay or fallback takes it`);
    return;
  }
  if (opts["to-coordinator"] != null) return toCoordinator(dir, opts["to-coordinator"]);
  if (opts["go-between"]) {
    console.log(goBetweenWord(dir));
    return;
  }
  if (opts.watch) return watch(dir);
  if (opts.tidy) {
    const { expired, archived, marked } = tidyAsks(dir, {
      owed: isLateCard,
      now: nowOf(),
      ...(await retiredBy(dir)),
      fromOrchestrator,
      reportDays: daysOf("RISA_ASK_REPORT_DAYS", REPORT_DAYS),
      archiveDays: daysOf("RISA_ASK_ARCHIVE_DAYS", ARCHIVE_DAYS),
      relayMin: windowsOf().relayMin,
    });
    const ids = (l: any[]) => l.map((a) => a.id);
    if (opts.json)
      console.log(JSON.stringify({ expired: ids(expired), archived: ids(archived), marked }, null, 2));
    else if (!expired.length && !archived.length && !marked.length) console.log("Nothing to tidy.");
    else
      console.log(
        `Tidied: ${expired.length} reports expired (${ids(expired).join(", ")}), ${archived.length} asks archived (${ids(archived).join(", ")}), ${marked.length} questions marked as needing you (${marked.join(", ")}).`,
      );
    return;
  }
  if (opts.relay) {
    // The facts first: they take a while, and an ask answered meanwhile must not be listed.
    const facts = await relayFacts(dir);
    const now = nowOf();
    const shared = await sharedHere(dir);
    const ours = ownBeside(() => listAsks(dir, { owed: isLateCard }), shared);
    const own = relayPlan(ours.asks, facts, now, {
      ...relayTimes(),
      label: (a) => askerLabel(dir, a.session),
    });
    if (!opts.json) sayAway();
    // Ranked by what each ask itself says: no session or row of another project is read.
    const theirs = shared.flatMap((s) => {
      if ("unread" in s) return [];
      const there = { sessions: [], rows: [], live: ALL_THERE, promptAt: facts.promptAt };
      return [relayPlan(s.asks, there, now, { ...relayTimes(), label: () => `${s.project} · ` })];
    });
    const plan = joinPlans([own, ...theirs]);
    const unread = unreadOf(ours, shared);
    if (opts.json) console.log(JSON.stringify(unread.length ? { ...plan, unread } : plan, null, 2));
    else
      console.log(
        [formatRelay(plan, now, { reports: Boolean(opts.reports) }), ...unread.map(unreadLine)].join("\n\n"),
      );
    return;
  }
  if (opts.short) {
    // Those of the projects that share the chat too, relayed or not: a chat since closed may have shown one.
    const shared = await sharedHere(dir);
    const theirs = shared.flatMap((s) => ("unread" in s ? [] : s.asks));
    const ours = ownBeside(() => listAsks(dir, { owed: isLateCard }), shared);
    const line = formatAsksShort([...ours.asks, ...theirs], nowOf());
    console.log([line, ...unreadOf(ours, shared).map(unreadLine)].join("\n"));
    return;
  }
  // The asks and the topics on one connection: a Node a call was half the listing (RISA-5323).
  const { open, now, ranked } = await onHeldHub(async (hub) => {
    const open = listAsks(dir, { owed: isLateCard }, { hub });
    return {
      open,
      now: nowOf(),
      ranked: rankAsks(open, await gatherFacts(dir, askersBeside(dir, open), { hub })),
    };
  });
  // --json keeps the store's order (oldest first), each ask carrying its urgency and reasons.
  if (opts.json) {
    const of = new Map(ranked.map((a) => [a.id, a]));
    console.log(
      JSON.stringify(
        open.map((a) => of.get(a.id)),
        null,
        2,
      ),
    );
  } else console.log(formatAsks(ranked, isLateCard, now));
}

/**
 * `asks --now <ids>` and `--later <ids>`: the main backlog session's verdict on open questions, its own project's and
 * those of the projects that share it. A line each, with the push to send of one that needs the user now; one that couldn't be judged doesn't stop the rest, and exits 1.
 */
function judge(dir: string, opts: { now?: string; later?: string }) {
  const caller = callerIdentity(factsPaths(dir).main, process.env);
  // The user's own terminal has none.
  if (caller !== null && caller !== CAPTAIN_SESSION)
    fail("only the backlog session says whether a question needs the user now; nothing was judged");
  let promptAt: string | null | undefined;
  const given = [
    ["now", opts.now],
    ["later", opts.later],
  ] as const;
  for (const [verdict, words] of given)
    for (const word of (words ?? "").split(",").map((w) => w.trim())) {
      if (!word) continue;
      try {
        const { at, id } = markAt(word, { dir });
        const now = nowOf();
        const a = setVerdict(at, id, verdict, { now });
        const name = askNamed(at, id);
        console.log(`${name}: ${verdict === "now" ? "needs the user now" : "can wait"}`);
        if (verdict !== "now") continue;
        promptAt ??= relayFactsOf(holdersBeside(dir)).promptAt ?? "";
        if (!verdictPushes(a, { promptAt, now, idleMin: relayTimes().idleMin })) continue;
        console.log(
          `    ${pushLine(a, typeof at === "string" ? askerLabel(dir, a.session) : `${at.project} · `)}`,
        );
        console.log(`    Then: ${toolCmd.prd} asks --relayed ${name} --pushed`);
      } catch (e) {
        if (!(e instanceof AskError)) throw e;
        console.log(`${word} not judged: ${e.message}`);
        process.exitCode = 1;
      }
    }
}

/** Every shared project's asks, on one connection; none, and nothing read, for any but the main backlog chat. */
const sharedHere = async (dir: string) =>
  chatOf({ dir }) === "main" ? onHeldHub(async (hub) => sharedAsks({ dir, hub })) : [];

/** What of the list couldn't be read. This project's own missing makes the command fail, once it has printed the rest. */
function unreadOf(ours: ReturnType<typeof ownBeside>, shared: Awaited<ReturnType<typeof sharedHere>>) {
  if (ours.unread.length) process.exitCode = 1;
  return [...ours.unread, ...shared.flatMap((s) => ("unread" in s ? [s] : []))];
}

/** One ask in full, with its answer or its end. */
const wholeAsk = (a: Ask, now: number): string =>
  `${formatAsk(a, isLateCard, now)}${answeredLine(a, now)}${a.doneAt && !a.answeredAt ? `\n    (dismissed ${age(a.doneAt, now)} ago)` : ""}${a.archived ? "\n    (archived)" : ""}`;

/** The relay's first line while away mode is on; a switch that can't be read is said, and the relay goes on. */
function sayAway() {
  try {
    const { row } = awayNow();
    if (row?.on)
      console.log(
        `Away mode is on since ${row.since}: show none of these in a dialog, push only one marked push, and leave the rest for the user's return.\n`,
      );
  } catch (e) {
    console.error(`warning: away mode couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * `asks --full` and `asks --show <id>` (RISA-1703): leave out the reports the state has moved
 * past (attention/tidy.ts movedPastWhy, the tidy's own judgment over its facts, writing nothing) and
 * say how many; --full shows the rest grouped (formatReview) and records their ids for
 * `asks --done --shown`, --show prints the one ask in full.
 */
async function review(dir: string, word: string | undefined) {
  const now = nowOf();
  const { at, id } = word == null ? { at: dir, id: word } : askAt(word, { dir });
  // Whether the state has moved past it is judged by this project's registry and trunk: never another project's.
  if (typeof at !== "string" && id != null) {
    const a = getAsk(at, id);
    if (!a) fail(`no ask ${word}`);
    console.log(wholeAsk({ ...a, project: at.project }, now));
    return;
  }
  const all = listAsks(dir, { all: true });
  const past = {
    now,
    days: daysOf("RISA_ASK_REPORT_DAYS", REPORT_DAYS),
    ...(await retiredBy(dir)),
    fromOrchestrator,
  };
  if (id != null) {
    const a = getAsk(dir, id);
    if (!a) fail(`no ask ${id}`);
    const why = movedPastWhy(a, all, past);
    console.log(
      why ? `${a.id} left out (1 left out): the state has moved past it (${why}).` : wholeAsk(a, now),
    );
    return;
  }
  const open = listAsks(dir, { owed: isLateCard });
  const kept = open.filter((a) => !movedPastWhy(a, all, past));
  const ranked = rankAsks(kept, await gatherFacts(dir, askersBeside(dir, kept)));
  recordShown(
    dir,
    ranked.map((a) => a.id),
    { now },
  );
  console.log(formatReview(ranked, isLateCard, now, { left: open.length - kept.length }));
}

/**
 * `asks --watch`: attention/listen.ts watchAsks with this command's own helpers (exit 0 once it
 * prints).
 */
async function watch(dir: string) {
  process.exitCode = await watchAsks(dir, {
    print: console.log,
    live: whoIsLiveIn,
    windows: windowsOf(),
    // Asked on each pass: the wait of a session that has just started may begin before its record is written.
    shared: () => (chatOf({ dir }) === "main" ? sharingNow() : []),
  });
}

/**
 * `asks --to-coordinator <id>`: with a coordinator live (coordinatorLiveIn on the sessions
 * folder), hands the question on (attention's handToCoordinator) and, when handed, puts one
 * message opening "The tender: " in the project's own mailbox, from the project and machine
 * names `message`'s send uses. One line; not handed, exit 1 with why; with none live, naming
 * `asks --to-user`, nothing changed.
 */
async function toCoordinator(dir: string, id: string) {
  const { sessionsDir, main } = factsPaths(dir);
  if (!coordinatorLiveIn(sessionsDir))
    fail(
      `${id} not handed: no coordinator is live. Pass it to the user: ${toolCmd.prd} asks --to-user ${id}`,
    );
  const now = nowOf();
  const { handed, ask: a } = handToCoordinator(dir, id, { now });
  if (!handed) {
    const why = !awaitsAnswer(a)
      ? "it awaits no answer"
      : a.for === "coordinator"
        ? "it is the coordinator's already"
        : a.for === "tender"
          ? "it isn't the coordinator's to settle"
          : "it isn't held for the tender";
    fail(`${a.id} not handed: ${why}`);
  }
  // Loaded here alone: a list needs none of it.
  const { mailCoordinator } = await import("./coordinator-mail.ts");
  const until = await mailCoordinator(main, a, {
    session: "tender",
    opening: "The tender: I hand you",
    windows: windowsOf(),
    now,
  });
  console.log(`${a.id} handed to the coordinator: it reaches the user by itself at ${clock(until)}`);
}

/**
 * `asks --move` (fleet-state-3): the folder's asks to the hub, or a moved folder's strays
 * (attention/asks-import.ts moveAsks), or this checkout's own set aside where the project's are there already;
 * a line for each, then one per thing to restart. Refused: exit 1.
 */
async function move(dir: string) {
  const { moveAsks } = await import("../attention/asks-import.ts");
  const r = moveAsks(dir, { env: process.env }) as Extract<MoveResult, { moved: boolean }> & {
    refused?: string;
  };
  if ("refused" in r) {
    console.log(`asks: not moved: ${r.refused}`);
    process.exit(1);
  }
  const ids = r.renumbered.map((x) => `${x.from} now ${x.to}`);
  const tail = ids.length ? ` (${ids.join(", ")})` : "";
  if (r.aside && (r.moved || r.aside.count)) {
    const now = r.moved
      ? "this project's asks were on the hub already; this checkout uses them"
      : "on the hub";
    const old = r.aside.count
      ? `; ${r.aside.count} old ask file(s) of this checkout set aside, none sent or deleted: ${r.aside.folder}`
      : "";
    console.log(`asks: ${now}${old}`);
    if (r.strays) console.log(`asks: moved ${r.strays} stray file(s) to the hub${tail}`);
  } else if (r.moved) console.log(`asks: moved to the hub (${[`${r.imported} open`, ...ids].join(", ")})`);
  else if (r.strays) console.log(`asks: moved ${r.strays} stray file(s) to the hub${tail}`);
  else console.log("asks: already on the hub");
  for (const x of r.restart) console.log(x.line);
}
