#!/usr/bin/env node
// tend: the lane problems the tender acts on, and the step for each (queue-tender).
//
//   tend [--json]                     first line `tender: live` or `tender: none` (a live
//                                     record named `tender`, kind `tender`), second line
//                                     `coordinator: live` or `coordinator: none`
//                                     (coordinator-live.ts coordinatorLive); then each item:
//                                     its step, key, session and ask, the line to run or send,
//                                     and why; last, a `watchdog:` line when the autostart
//                                     job runs another release's watchdog (RISA-1436).
//                                     --json: { tender, coordinator, items }
//   tend --mark <key> nudged|answered|restarted|handed
//                                     record what the tender did for an item, in
//                                     .loops/.tender.json (written atomically: tmp, then rename)
//   tend --stop-stuck <pid>           stop a stuck dispatcher (TERM, KILL after the grace:
//                                     dispatch/dispatch-tick.ts stopPid), only while its lock still
//                                     names PID and its tick is still past the stale limit
//   tend --watch                      poll every RISA_TEND_POLL seconds (30), on the hub also
//                                     woken by the asks channel (attention's asksWaiter), and exit 0 printing
//                                     the keys of items new since it started (a stall that
//                                     appeared, a nudged stall whose wait has passed, a dead
//                                     dispatcher, a report, a new ingest count, mail to the tender
//                                     not yet shown to it, RISA-4138); never on a timer.
//                                     It fetches the inbox store on its first read and then
//                                     once every INBOX_FETCH_POLLS polls' time (ten minutes at
//                                     the default poll), however often it wakes; plain `tend`
//                                     always fetches it. While the asks can't be listed (a hub
//                                     outage) it backs off and says so once, and once more when
//                                     they can again (sessions/tend-backoff.ts, RISA-4335)
//   tend --done <id>                  mark a message of the tender's own box done (read); one
//                                     already done, as by a reply, is a success (RISA-4539)
//                                     (sessions/tend-mail.ts, RISA-4138)
//
// The plan and its steps are tend-plan.ts's, pure, over the facts tend-facts.ts gathers from the main checkout's .loops,
// found from the asks folder (RISA_ASKS_DIR, as asks.ts factsPaths does): the dispatcher's
// stuck sessions, its stop mark, its last tick and its lock's pid, alive or not (dispatch's `dispatcherHere`), the open asks
// of the dispatcher's stall session (STUCK_SESSION), the session records (RISA_SESSIONS_DIR)
// and the tender's own state (.loops/.tender.json: { marks: { <key>: { mark, at } },
// restarts: [<ISO>…] }), whether a coordinator is live (the same records), the project's
// name as `message` takes it (the config's store name, as report.ts reportTarget finds it),
// the report messages left to the tender (the project's own mailbox, messages.ts
// ownMailbox: each undone message leftToTender holds with a coordinator live, under
// REPORT_MIN minutes, RISA_REPORT_MIN), the oldest message there left undone past
// UNDONE_MIN minutes with a coordinator live (report-hold.ts staleUndone, RISA_UNDONE_MIN;
// not one leftToTender holds) and the inbox lines an ingest would still file
// (sessions/tend-inbox.ts inboxPending). It reads the dispatcher's files and never writes them.
import { renameSync, writeFileSync } from "node:fs";
import { asksWaiter, reportMinOf } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { isStuck, pathsOf, pidDying, startOf, stopPid } from "../dispatch/door.ts";
import { otherRelease, otherReleaseLine } from "../fleet/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { asksBackoff, channelProject, watchLoop } from "./tend-backoff.ts";
import { gather, readJson, tenderBox, tendPaths } from "./tend-facts.ts";
import { stampShown, tenderDone } from "./tend-mail.ts";
import { MARKS, NUDGE_MIN, formatPlan, markState, tendPlan } from "./tend-plan.ts";
import { WAIT_MIN } from "./tend-waiting.ts";

/** Seconds between `tend --watch`'s polls (RISA_TEND_POLL). */
export const POLL_S = 30;
/** `tend --watch` fetches the inbox store on one poll in this many (ten minutes at POLL_S). */
export const INBOX_FETCH_POLLS = 20;

const minutes = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

async function plan(p: ReturnType<typeof tendPaths>, { fetch = true } = {}) {
  const { facts, live, coordinator, asksError, own } = await gather(p, process.env, { fetch });
  const items = tendPlan(facts, readJson(p.state), Date.now(), {
    nudgeMin: minutes(process.env.RISA_TENDER_NUDGE_MIN, NUDGE_MIN),
    cmd: toolCmd.prd,
    backlogCmd: toolCmd.backlog,
    reportMin: reportMinOf(process.env),
    waitMin: minutes(process.env.RISA_TEND_WAIT_MIN, WAIT_MIN),
  });
  // The mail items not yet shown to the tender's session: a watch wakes on them even at its first read.
  const fresh = new Set((own?.mail ?? []).filter((m) => m.fresh).map((m) => `mail:${m.id}`));
  return { live, coordinator, items, asksError, own, fresh };
}

const sayAsksError = (e: unknown) => e && console.error(`tend: can't list the asks: ${(e as Error).message}`);

async function main(argv: string[]) {
  const asksDir = process.env.RISA_ASKS_DIR;
  if (!asksDir) {
    console.error(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd} tend)`);
    return 2;
  }
  const p = tendPaths(asksDir);
  if (argv[0] === "--mark") {
    const [, key, mark, ...rest] = argv;
    if (!key || !mark || rest.length) {
      console.error(`usage: tend --mark <key> ${MARKS.join("|")}`);
      return 2;
    }
    try {
      const next = markState(readJson(p.state), key, mark, Date.now());
      const tmp = `${p.state}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
      renameSync(tmp, p.state);
    } catch (e) {
      console.error(`tend: ${(e as Error).message}`);
      return 2;
    }
    console.log(`${key} ${mark}`);
    return 0;
  }
  if (argv[0] === "--done") {
    if (!argv[1] || argv.length !== 2) {
      console.error("usage: tend --done <id>");
      return 2;
    }
    try {
      console.log(`${(await tenderDone(p.main, argv[1])).id} done`);
    } catch (e) {
      console.error(`tend: ${(e as Error).message}`);
      return 1;
    }
    return 0;
  }
  if (argv[0] === "--stop-stuck") {
    const pid = Number(argv[1]);
    if (!Number.isInteger(pid) || pid <= 0 || argv.length !== 2) {
      console.error("usage: tend --stop-stuck <pid>");
      return 2;
    }
    // Only the one still stuck: the lock still names it, alive, its tick still stale. One
    // already a zombie or exiting (facts read it stopped) still goes to stopPid, which takes
    // it for stopped (RISA-2295, RISA-2512).
    const { state } = pathsOf(p.main);
    // Before the facts: one that starts again meanwhile isn't the one found stuck (RISA-5585).
    const seen = startOf(readJson(state));
    const { facts, asksError } = await gather(p);
    sayAsksError(asksError);
    const named = facts.lock?.pid === pid;
    const dying = named && !facts.lock!.alive && pidDying(pid);
    if (!named || !isStuck(facts.lock!.alive || dying, facts.tickAge, facts.staleS)) {
      console.error(
        `tend: pid ${pid} isn't a stuck dispatcher now (its lock or its tick says otherwise): left alone`,
      );
      return 1;
    }
    if (!(await stopPid(pid, { state, seen }))) {
      console.error(`tend: the stuck dispatcher (pid ${pid}) didn't stop after TERM and KILL`);
      return 1;
    }
    console.log(`stopped the stuck dispatcher (pid ${pid})`);
    return 0;
  }
  if (argv[0] === "--watch" && argv.length === 1) {
    const poll =
      (Number(process.env.RISA_TEND_POLL) > 0 ? Number(process.env.RISA_TEND_POLL) : POLL_S) * 1000;
    const first = await plan(p, { fetch: true });
    // Mail not yet shown to the tender isn't seen: a watch started again wakes on what came while none ran.
    const seen = new Set(first.items.filter((i) => !first.fresh.has(i.key)).map((i) => `${i.key} ${i.step}`));
    let last = first;
    const backoff = asksBackoff();
    if (first.asksError) backoff.failed(first.asksError);
    // The inbox fetch is by time (one in INBOX_FETCH_POLLS polls' worth), however often a notification wakes it.
    let fetchedAt = Date.now();
    let waiter: ReturnType<typeof asksWaiter> | null = null as ReturnType<typeof asksWaiter> | null; // set in the wait callback, which TS doesn't follow
    try {
      const keys = await watchLoop({
        poll,
        backoff,
        // Backing off, a plain timer: the asks channel's hub is the one not answering.
        wait: async (ms, backingOff) => {
          const project = backingOff ? null : channelProject(p.asks, process.env);
          if (project) {
            waiter ??= asksWaiter({ project, env: process.env });
            return waiter.next(ms);
          }
          if (!backingOff) {
            await waiter?.close();
            waiter = null;
          }
          await new Promise((r) => setTimeout(r, ms));
        },
        check: async () => {
          const fetch = Date.now() - fetchedAt >= INBOX_FETCH_POLLS * poll;
          if (fetch) fetchedAt = Date.now();
          last = await plan(p, { fetch });
          const { items, asksError } = last;
          const keys = items.filter((i) => !seen.has(`${i.key} ${i.step}`)).map((i) => i.key);
          return { keys, asksError };
        },
      });
      // Stamp the mail it wakes on shown, so the next watch doesn't wake on it again.
      const shown = keys.filter((k) => k.startsWith("mail:")).map((k) => k.slice("mail:".length));
      if (last.own) {
        try {
          await stampShown(last.own.box, shown, last.own.who);
        } catch (e) {
          tenderBox.failed(e);
        }
      }
      console.log(keys.join(" "));
      return 0;
    } finally {
      await waiter?.close();
    }
  }
  const json = argv[0] === "--json";
  if (argv.length > (json ? 1 : 0)) {
    console.error(`tend: unexpected ${argv.join(" ")}`);
    return 2;
  }
  const { live, coordinator, items, asksError } = await plan(p, { fetch: true });
  sayAsksError(asksError);
  console.log(
    json
      ? JSON.stringify(
          { tender: live ? "live" : "none", coordinator: coordinator ? "live" : "none", items },
          null,
          2,
        )
      : formatPlan(live, coordinator, items),
  );
  const other = json ? null : otherRelease();
  if (other) console.log(otherReleaseLine(other));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
