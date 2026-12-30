#!/usr/bin/env node
// message | messages: sending a message to a project's backlog (another's, or this
// project's own: RISA-1139, so its inbox session reaches its backlog session), and
// this project's mailbox (the shape and both stores' codecs are messages.ts's).
//
//   message <project> "<text>" [--session <s>] [--to <name>]
//                                                 send one; prints where it went; --to
//                                                 addresses backlog, coordinator or a
//                                                 session (send's); orchestrator:<topic>
//                                                 or a bare registry topic is prd-<topic>,
//                                                 an unknown name refused (resolveTo); a
//                                                 live headless slice sitting idle is sent
//                                                 to, and stderr says nothing reads it until
//                                                 it is woken (RISA-3762)
//   message --reply <id> [--box project|own] "<text>"
//                                                 answer one message of the caller's mailbox
//                                                 (done ones too): to its sender's address,
//                                                 linked by `inReplyTo`; it is marked done
//                                                 only once the reply is sent or queued; an
//                                                 id in both the project mailbox and the
//                                                 session's own folder needs --box
//   message --thread <id>                         the whole conversation holding a mailbox id or
//                                                 a hub id, oldest first, from the hub
//   message --sent [--json]                       the caller's sent messages and their state
//                                                 (messages on the hub only); one queued for
//                                                 a project here whose pickup watcher isn't
//                                                 running says so (RISA-2567)
//   message --console                             file one signed console message, the
//                                                 JSON object { id, to, text, sentAt, sig }
//                                                 on stdin, for the session TO names
//   messages [--json]                             the undone messages, oldest first, but
//                                                 the reports left to the tender
//   messages --done <id>                          mark one done (a held report too)
//   messages --held [--json]                      the reports the tender holds (marking
//                                                 nothing); --json: id, from, sentAt,
//                                                 ageSec, holder, handOverAt each, [] for none
//   messages --move [--dry-run]                   this checkout's mailboxes to the hub, once
//                                                 (./message-move.ts, in a process of its own)
//   messages --wait                               block until an undelivered one is here
//                                                 (a held report is not), print them, mark
//                                                 them delivered, exit 0
//   messages --stop [--orphans]                   SIGTERM the caller session's own waits
//                                                 (--orphans: those whose session is gone), by
//                                                 their command line, never a pgrep match
//                                                 (commands/message-wait-stop.ts, in a process of its own)
//
// While no pickup watcher is live for the project (it runs only under the dispatcher: a
// drain stops it), `messages` and `messages --wait` run one pickup pass first (messaging's
// pickupPass, RISA-2567), and the wait another every PICKUP_SEC, so a message queued in the
// store or on the hub is filed and shows; a pass that can't reach the hub says so on stderr.
//
// prd.sh passes --main (the main checkout). Where a message goes, a reply and a console's message are
// messaging's (loops/messaging/), their facts loops/commands/message-facts.ts's. --wait
// watches the mailbox folder and reads it on each change and every 15 s; where the
// watch throws or errors, every second (RISA_MESSAGES_POLL_MS overrides either). Until
// the watch's first event, and for at most WATCH_SETTLE_MS after arming, it reads every
// WATCH_SETTLE_POLL_MS whatever the interval: mail filed while the watch is still starting
// fires no event (RISA-3741).
// While a coordinator is live (coordinator.ts coordinatorLiveIn) it is the project
// mailbox's one reader: `messages --wait` run as the main backlog session (RISA_SESSION_NAME
// `backlog`, its record of kind `backlog`, in RISA_SESSIONS_DIR, else the main checkout's
// .loops/.sessions) takes a project batch only while no coordinator is live, checked before
// each batch; else it keeps waiting on its own folder, marking the project's nothing, and
// never returns for the coordinator alone (RISA-2616: it used to exit at once, so mail to
// the backlog woke nothing). Every session kind keeps its wait from its start. The other side of that
// rule: `messages --wait` run as the coordinator (RISA_SESSION_NAME `coordinator`) takes a
// batch only while coordinatorLiveIn holds; else it keeps waiting, marking nothing, so the
// backlog session, the reader then, gets each message. Without it, a coordinator whose
// record didn't read live took one part of a split message and the backlog the other
// (RISA-1731).
//
// The backlog session's own folder (messages.ts backlogMailbox; RISA-1761): a send to
// the own project from the live coordinator (RISA_SESSION_NAME `coordinator`, its record
// live), or from a sender that belongs to the backlog session (RISA-2211: a job, side
// session included, whose record's owner is `backlog`, or a backlog task session), files there while the main backlog session is live (coordinator.ts
// backlogLiveIn), not in the project mailbox the coordinator reads; a report (isReport,
// `risa report`'s send) never does: the tender and the coordinator read it there. `messages --wait` run
// as the main backlog session reads that folder first, coordinator live or not: a message
// there is printed and stamped delivered and done at once. The main backlog session's
// listing reads both, the project mailbox's then its own folder's undone ones, and its
// `--done` marks the project mailbox's message of that id, else its own folder's (a peer's
// message filed there by a CLI send with no `--to`, RISA-2573, that no wait took yet).
//
// While a coordinator and a tender are both live (coordinatorLiveIn and
// tenderLiveIn, coordinator-live.ts, both from the records folder sessionsDirFor names), a
// report message under its window (report-hold.ts leftToTender; REPORT_MIN minutes,
// RISA_REPORT_MIN overrides it here) is the tender's (agent-roles-tender): the listing and
// its --json leave it out, marking nothing, and the plain listing ends with `<n> reports
// with the tender`; --wait leaves it undelivered and keeps waiting on it, taking it when
// its window ends (one timer, to the earliest end, closed with the watch) or when the
// tender or the coordinator is gone at a read. --done takes any undone message.
//
// The caller's mailbox (readerOf; direct-messaging): `messages`, `--wait` and `--done` read
// the mailbox the caller's session names (callerSession: RISA_SESSION_NAME, else RISA_SESSION,
// else the one live record of its checkout, so a hotfix's worktree reads its own; RISA-2624),
// and so does a send's `from.session`; a reply to an own-project message with no sending
// session is refused, never filed for the backlog: `backlog` the rules above (its own folder, then the
// project mailbox), `coordinator`, `tender` (the reports it files) or no name the project mailbox, any other name its own
// (messages.ts sessionMailbox), never the project's. A watch prints each undone message
// once per session: those not yet shown to it (messages.ts isShownTo, by the session's
// record name and `started`), stamping them shown (markShown); one shown and still undone
// is not printed again, so a re-armed watch waits, and a later session is shown it again.
// With no session record a watch takes the undelivered ones, as before. What a wait takes is
// what is addressed to it (RISA-2703, RISA-2699): its mailbox above (a role holder's, the
// project's; any other session's, its own folder), never a message it sent itself (sentBySelf:
// `from.session` its name, `from.project` the message's `to`), and a caller with no session (a
// hotfix callerSession can't place) never takes project mail (namelessTest, RISA-2728). A
// wait by a named session stops once that session has ended (waitedSessionLive: its
// record gone, ended, replaced or its pid gone, a headless one's pid by the daemon's row too,
// RISA-3321; or no record within RECORD_WAIT_MS of its start, as a session's
// first wait may begin before its record is written, RISA-3063, RISA-3321),
// printing a line and exiting WAIT_ENDED_EXIT, so an ended session's background wait never
// polls on nor takes mail (RISA-2744); a record
// it can't read or a ps call that fails keeps it waiting, with a stderr line (RISA-2788, RISA-2803),
// and so does a headless session's running pid the daemon lists no row for, up to HUSK_MS (RISA-4352).
// A wait whose shell is gone (orphanTest: its parent pid changed, as when a session's
// background task is stopped and its node child left running) stops the same way, taking
// nothing: else it took its live session's mail, stamped it shown and printed it where no
// one reads, and the session's next wait never woke on it, though `messages` listed it (RISA-3407).
// One started detached (`(risa messages --wait &)`, its parent pid 1 from the start) is such a
// wait too: it took the reply to a headless slice's question, and the slice's own wait, started
// after it, waited on (RISA-3743).
//
// A wait sent SIGTERM, SIGINT or SIGHUP says so in one stderr line and exits 143, 130 or 129
// (endOnSignal, RISA-3506), leaving what it hasn't printed unread for the next wait.
// In such a checkout (direct-messaging-3) `messages --wait` watches the marker's folder, where
// the pickup writes its note of who has mail (messages.ts readNote), makes no mailbox folder,
// and asks the hub for a mailbox only when there may be something new (mailCursor): at its
// start, when the note names mail there it hasn't dealt with, or when a report
// is no longer the tender's. It never lists the project's while another session is its reader.
// With the hub down it goes on, saying so once, and lists again at its next poll; the listing,
// `--held`, `--done` and `--reply` exit 1 saying mail can't be read.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import "../config/config-or-exit.ts";
import { ConfigError, toolCmd } from "../config/config.ts";
import { MachineConfigError } from "../config/machine.ts";
import {
  MessageError,
  WAIT_ENDED_EXIT,
  backlogMailbox,
  endOnSignal,
  formatMessages,
  formatSent,
  listMessagesHere,
  markDoneHere,
  messageId,
  movedBox,
  nextPassSec,
  noneUnsure,
  orphanTest,
  parseConsole,
  pickupPass,
  readConsoleKey,
  takeOwn,
  waitForMessages,
} from "../messaging/door.ts";
import {
  callerSession,
  holdersWatch,
  sessionsDirFor,
  waitCommand,
  waitedSessionLive,
} from "../sessions/door.ts";
import { askHub, hereHub, unserved } from "../store/live-backend.ts";
import { heldHub } from "../store/hub-worker.ts";
import { StoreError } from "../store/private-store-read.ts";
import { withHeldHub } from "../store/tick-hub.ts";
import { cliTo, heldOf, isMainBacklog, namelessTest, readerOf, readerTest } from "./message-facts.ts";
import { consoleTo, reply, sendResultHere, sentList, threadLines } from "./message-send.ts";
import { pickupFacts, pickupFactsFor, heldHere } from "./pickup-facts.ts";
import { heldLine, heldRows, reportMinOf } from "../attention/door.ts";

const fail = (msg: string, code = 1): never => {
  console.error(`${toolCmd.prd}: ${msg}`);
  return process.exit(code) as never;
};

function parse(
  argv: string[],
  valued: string[],
  flags: string[] = [],
): { opts: Record<string, string | boolean>; rest: string[] } {
  const opts: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

/** The command script NAME of this folder, run in a process of its own. */
const commandFile = (name: string) => join(import.meta.dirname, name);

async function messages(argv: string[], main: string) {
  const { opts, rest } = parse(
    argv,
    ["done", "main"],
    ["json", "wait", "held", "move", "dry-run", "stop", "orphans"],
  );
  if (rest.length) fail(`messages: unexpected ${rest.join(" ")}`);
  if (opts.stop || opts.orphans) {
    if (
      !opts.stop ||
      opts.done != null ||
      opts.json ||
      opts.wait ||
      opts.held ||
      opts.move ||
      opts["dry-run"]
    )
      fail(`usage: ${toolCmd.prd} messages --stop [--orphans] (not with --wait, --done, --held or --move)`);
    const script = commandFile("message-wait-stop.ts");
    const r = spawnSync(process.execPath, [script, ...(opts.orphans ? ["--orphans"] : [])], {
      stdio: "inherit",
    });
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
  }
  if (opts.move || opts["dry-run"]) {
    if (!opts.move || opts.done != null || opts.json || opts.wait || opts.held)
      fail(`usage: ${toolCmd.prd} messages --move [--dry-run]`);
    const script = commandFile("message-move.ts");
    const args = [script, "--main", main, ...(opts["dry-run"] ? ["--dry-run"] : [])];
    const r = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
  }
  if (opts.held && (opts.wait || opts.done != null))
    fail(`usage: ${toolCmd.prd} messages --held [--json] (not with --wait or --done)`);
  // A wait's passes are background ones: they keep the quiet period.
  if (!opts.wait) await askHub();
  const { dir, name, who } = readerOf(main, process.env);
  // The main backlog session's own folder (backlogMailbox) is its alone: read beside the project's.
  const own = isMainBacklog(main, process.env, !!opts.wait) ? backlogMailbox(main) : null;
  if (opts.done != null) {
    const id = messageId(String(opts.done));
    let m: any;
    try {
      m = await markDoneHere(dir, id);
    } catch (e) {
      if (!own || !(e instanceof MessageError)) throw e;
      m = await markDoneHere(own, id);
    }
    console.log(`${m.id} done`);
    return;
  }
  const unsures = noneUnsure();
  const again = waitCommand("messages --wait");
  const sessions = sessionsDirFor(main, process.env);
  if (opts.wait) endOnSignal({ session: name, again, log: join(sessions, `${name}.log`) }, unsures);
  // No watcher live (its dispatcher stopped): this reader picks up itself (RISA-2567).
  // A one-shot read's hub calls run in this process (RISA-4482); a wait's stay children, so a
  // signal's exit (endOnSignal) never cuts a pass between its turns.
  const holders = opts.wait ? holdersWatch() : null;
  const facts = holders ? pickupFactsFor(holders) : pickupFacts;
  const pass = async () =>
    nextPassSec(await pickupPass({ main, facts, ...(opts.wait ? {} : { hub: hereHub() }) }));
  // Its parent as it starts, before the pass, which can take seconds.
  const orphaned = opts.wait ? orphanTest() : null;
  const passIn = await pass();
  if (holders) {
    // The main backlog session waits on its own folder always, on the project's only while
    // no coordinator is live (RISA-2616); the coordinator only while it is; a caller with no
    // session never (RISA-2703, RISA-2728). None takes its own sends (RISA-2699).
    const reads = own
      ? () => !holders.coordinator(sessions)
      : (readerTest(main, process.env, holders) ?? namelessTest(name));
    // On the hub the wait's own first pass reads it, riding out a hub that is down.
    if (own && !movedBox(own) && !orphaned?.() && takeOwn(own)) return;
    // A wait whose session has ended stops with a line and its own exit code (RISA-2744).
    // Keyed on the name: a caller with no record, or none with `started`, too (RISA-2788).
    const live = waitedSessionLive(main, process.env, name ? { session: name, started: who?.started } : null);
    const how = await waitForMessages({
      dir,
      held: heldOf(main, process.env, holders),
      reads,
      own,
      who,
      self: name || null,
      live,
      orphaned,
      pass,
      passIn,
      unsures,
    });
    if (how === "orphaned") {
      console.error(
        `messages: this wait's shell is gone, or it was started detached (\`&\`), so no session wakes on it: it stops, leaving the mail for the session's next wait; keep one \`${again}\` as a background task of the session (run_in_background)`,
      );
      process.exit(WAIT_ENDED_EXIT);
    }
    if (how === "ended") {
      console.log(
        `messages: session ${name} has ended, or had no record when its wait began: its wait stops`,
      );
      process.exit(WAIT_ENDED_EXIT);
    }
    return;
  }
  const now = Date.now();
  const listed = [
    ...(await listMessagesHere(dir, { now })),
    ...(own ? await listMessagesHere(own, { now }) : []),
  ];
  const { shown, held } = heldHere(listed, main, process.env, now);
  if (opts.held) {
    if (opts.json) console.log(JSON.stringify(heldRows(held, reportMinOf(process.env), now), null, 2));
    else
      console.log(held.length ? formatMessages(held, now, readConsoleKey()) : "no reports with the tender");
    return;
  }
  if (opts.json) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  const lines = formatMessages(shown, now, readConsoleKey());
  console.log(held.length ? `${lines}\n${heldLine(held.length)}` : lines);
}

async function message(argv: string[], main: string) {
  const { opts, rest } = parse(
    argv,
    ["session", "to", "main", "reply", "box", "thread"],
    ["console", "sent", "json"],
  );
  // Before the sender's session is looked for: a console's message says who sent it.
  if (opts.console) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --console (the signed JSON object on stdin)`);
    // The shape first, so a bad one exits 1 before the config is read.
    const raw = readFileSync(0, "utf8");
    parseConsole(raw);
    // Its hub calls over one connection, not a Node each (RISA-6081).
    console.log(withHeldHub(heldHub, () => consoleTo(main, raw)));
    return;
  }
  // The sender's session: --session, else callerSession's (RISA_SESSION_NAME, the launchers'
  // and the reader's, else RISA_SESSION, else the live record of this checkout); a reply comes
  // back to it.
  const session = String(opts.session || callerSession(main, process.env) || "") || null;
  if (opts.thread != null) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --thread <id>`);
    console.log(await threadLines({ main, id: String(opts.thread) }));
    return;
  }
  if (opts.sent) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --sent [--json]`);
    const { rows, hubDown } = await sentList({ main, session });
    if (opts.json) {
      if (hubDown)
        console.error(`${toolCmd.prd}: the hub is down: only this machine's outbox is listed (queued)`);
      console.log(JSON.stringify(rows, null, 2));
    } else console.log(formatSent(rows, hubDown));
    return;
  }
  if (opts.reply != null) {
    if (rest.length !== 1)
      fail(`usage: ${toolCmd.prd} message --reply <id> [--box project|own] "<text>" (quote the text)`);
    const box = opts.box == null ? null : String(opts.box);
    await askHub();
    console.log(await reply({ main, id: String(opts.reply), text: rest[0], box, session }));
    return;
  }
  if (rest.length !== 2)
    fail(`usage: ${toolCmd.prd} message <project> "<text>" [--to <session>] (quote the text)`);
  const [project, text] = rest;
  const { line, warning } = await sendResultHere({
    main,
    project,
    text,
    session,
    to: cliTo(project, text, opts.to),
    resolve: opts.to != null,
  });
  console.log(line);
  if (warning) console.error(warning);
}

if (isMain(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : undefined;
  try {
    if (!main) fail(`message.mjs: --main <main checkout> is required (run this through ${toolCmd.prd})`);
    else if (cmd === "message") await message(argv, main);
    else if (cmd === "messages") await messages(argv, main);
    else fail(`message.mjs: unknown command ${cmd ?? ""} (message, messages)`);
  } catch (e) {
    if (
      e instanceof MessageError ||
      e instanceof StoreError ||
      e instanceof MachineConfigError ||
      e instanceof ConfigError
    )
      fail((e as Error).message.replace(/\n/g, "; "));
    // A mailbox on the hub (messages.ts movedBox): the one thing here that throws it.
    if (unserved(e))
      fail(`the hub is down: mail can't be read while it is (${(e as Error).message.replace(/\n/g, "; ")})`);
    throw e;
  }
}
