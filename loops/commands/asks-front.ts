// `risa asks` (ask-front.ts, whose head says what each option does): the list, the review, the relay, the
// tidy, the watch, the hand-overs and the move to the hub. Who relays, pushes or holds an ask is attention's.
import type { MoveResult } from "../attention/asks-import.ts";
import {
  ARCHIVE_DAYS,
  REPORT_DAYS,
  answeredLine,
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
  lastShown,
  listAsks,
  markMoved,
  markRelayed,
  movedPastWhy,
  rankAsks,
  recordShown,
  relayPlan,
  tidyAsks,
  watchAsks,
} from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { isLateCard } from "../planning/door.ts";
import { coordinatorLiveIn, factsPaths, fromOrchestrator } from "../sessions/door.ts";
import { age } from "../shared/age.ts";
import { daysOf, dirOf, fail, nowOf, parse } from "./ask-args.ts";
import {
  askerLabel,
  askersBeside,
  gatherFacts,
  goBetweenAttending,
  relayFacts,
  relayTimes,
  whoIsLiveIn,
  windowsOf,
} from "./ask-facts.ts";
import { onHeldHub } from "./held-hub.ts";

/** What the tidy retires a report on. Landing loads here, on a tidy or a review: a list or a watch needs none of it. */
const retiredBy = async (dir: string) => (await import("../landing/door.ts")).tidyFacts(factsPaths(dir).main);

export async function asks(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    ["done", "relayed", "to-user", "to-coordinator", "show", "topic"],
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
  if (!opts.move) markMoved(dir);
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
    const ids = opts.done
      .split(",")
      .map((x: string) => x.trim())
      .filter(Boolean);
    console.log(dismissAsks(dir, ids, { now: nowOf() }).lines.join("\n"));
    return;
  }
  if (opts.done != null) {
    const a = dismissAsk(dir, opts.done, { now: nowOf() });
    console.log(`${a.id} dismissed`);
    return;
  }
  if (opts.full || opts.show != null) return review(dir, opts.show);
  if (opts.relayed != null) {
    const a = markRelayed(dir, opts.relayed, { pushed: Boolean(opts.pushed) });
    console.log(`${a.id} relayed${a.pushedAt && opts.pushed ? " and pushed" : ""}`);
    return;
  }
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
    console.log(goBetweenAttending(dir) ? "live" : "none");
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
    const plan = relayPlan(listAsks(dir, { owed: isLateCard }), facts, now, {
      ...relayTimes(),
      label: (a) => askerLabel(dir, a.session),
    });
    console.log(
      opts.json ? JSON.stringify(plan, null, 2) : formatRelay(plan, now, { reports: Boolean(opts.reports) }),
    );
    return;
  }
  if (opts.short) {
    console.log(formatAsksShort(listAsks(dir, { owed: isLateCard }), nowOf()));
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
 * `asks --full` and `asks --show <id>` (RISA-1703): leave out the reports the state has moved
 * past (attention/tidy.ts movedPastWhy, the tidy's own judgment over its facts, writing nothing) and
 * say how many; --full shows the rest grouped (formatReview) and records their ids for
 * `asks --done --shown`, --show prints the one ask in full.
 */
async function review(dir: string, id: string | undefined) {
  const now = nowOf();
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
      why
        ? `${a.id} left out (1 left out): the state has moved past it (${why}).`
        : `${formatAsk(a, isLateCard, now)}${answeredLine(a, now)}${a.doneAt && !a.answeredAt ? `\n    (dismissed ${age(a.doneAt, now)} ago)` : ""}${a.archived ? "\n    (archived)" : ""}`,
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
 * (attention/asks-import.ts moveAsks), or, where the
 * project's are there already, the folder's set aside; one line, then one per thing to restart. Refused: exit 1.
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
  if (r.aside) {
    const { ids: old, open, unread, unsent, folder } = r.aside;
    const { unsentLine } = await import("../attention/asks-import.ts");
    console.log("asks: this project's asks were on the hub already; this checkout uses them from now on");
    if (old.length)
      console.log(`asks: ${old.length} old ask file(s) set aside, none sent or deleted: ${folder}`);
    if (open.length) console.log(`asks: still open among them, so seen by nobody: ${open.join(", ")}`);
    for (const x of unread)
      console.log(`asks: ${x.id} can't be read, so whether it is open isn't known: ${x.why}`);
    for (const x of unsent) console.log(unsentLine(x));
    if (unsent.length) process.exitCode = 1;
  } else if (r.moved) console.log(`asks: moved to the hub (${[`${r.imported} open`, ...ids].join(", ")})`);
  else if (r.strays) console.log(`asks: moved ${r.strays} stray file(s) to the hub${tail}`);
  else console.log("asks: already on the hub");
  for (const x of r.restart) console.log(x.line);
}
