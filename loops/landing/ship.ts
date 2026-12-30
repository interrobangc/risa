// A ship (RISA-1053): one version through the project's phases, in order, each one
// of the project's hooks. The tool owns the order, the record, resuming and the
// report; the project owns the steps (its hooks know tags, package files and
// deploys; this module knows nothing of them).
//
//   runShip(version, { dryRun, from, at, ciWait, ci, by, for })   the command; resolves to its exit code.
//                                Who starts it (self-healing-3, US 12): BY (default user)
//                                and FOR (an item id) go to ship-starter.ts starterProblem
//                                after the version and config checks and before the lock
//                                (a dry run skips it), with the facts it reads: lastShip, a
//                                breaking commit since v<last> (tag-rules.ts
//                                breakingSince), the item (backlog and archive) and whether
//                                its id is among the subjects since v<last> (itemsBetween),
//                                each up to --at, else the record's check tip=, else HEAD
//                                (RISA-1877; an unresolvable sha refuses);
//                                a refusal exits 2. A `--by user` from a backlog-kind
//                                session (RISA_SESSION_NAME, else RISA_SESSION: `backlog`,
//                                `backlog-<stamp>`) while a coordinator is live (coordinator-live.ts
//                                coordinatorLiveIn over RISA_SESSIONS_DIR, else the main checkout's records; unreadable:
//                                none) is refused too (RISA-1779), except VERSION's ship task with the
//                                user's yes in the asks (ship-request.ts shipTaskYes, RISA-4560). The record keeps `by` and `for`; a
//                                coordinator's report names them and is filed a notice
//                                (`notice: true`) with `push` as a headless asker's question
//                                is ("go-between" while one is live, else "dispatcher"), so
//                                the user is told after.
//                                Where the landing line is live (land-line.ts queueLive),
//                                it is held as release/v<version> from before the first
//                                phase until the ship ends, passed or failed (line-hold.ts,
//                                RISA-4851): a landing waits its turn, since one would
//                                rewrite the main checkout the hooks run from; one already
//                                merged is let finish first, and the checkout synced
//                                (ship-settle.ts). Every hook gets the entry's id as
//                                RISA_SHIP_LINE_ID. A line that can't be taken refuses the
//                                ship; a hub too old for the line goes on without it, for
//                                the ship hook to migrate.
//                                A ship that ends tagged tells the coordinator itself
//                                (ship-end-notice.ts shipEndNotice, RISA-3394).
//                                The CI wait (RISA-1499, ship-ci-wait.ts): a hook phase
//                                failing with ciVerdict's "CI is still running on <sha>" or
//                                "no CI run on <sha>" waits for that commit's run (at most
//                                CIWAIT min, default 60; 0 off) and runs again, once per
//                                pending sha; each wait is a ci-wait=<sha> (<n> min) fact of
//                                the phase. Past the limit the phase fails with "CI on <sha>
//                                didn't finish within <n> min". CI: waitForCi's listRuns,
//                                sleep and now, injected in tests.
//
//                                HANDED, by the command (commands/ship-front.ts): the
//                                dispatcher's session (asker), the urgent topic's name
//                                and SEND, a message to another project.
import { createAsk } from "../attention/door.ts";
import { backlogIds, isVersion, loadConfigOrExit, storeNameOf, toolCmd } from "../config/config.ts";
import { QueueDown, QueueRefused, queueLive } from "./land-line.ts";
import { holdLine, hubTooOld } from "./line-hold.ts";
import { headlessPush, starterCheck } from "./ship-check.ts";
import { DEFAULT_CI_WAIT_MIN, type waitForCi } from "./ship-ci-wait.ts";
import { type Send, runPhase, runRecord, withCiWait } from "./ship-phases.ts";
import {
  NAMES,
  PHASES,
  type ShipRecord,
  mainCheckout,
  nextPhases,
  nowIso,
  readRecord,
  releaseLock,
  say,
  shipAtOf,
  shipsDir,
  takeLock,
  warn,
  writeRecord,
} from "./ship-record.ts";
import { reportText, stepsOf } from "./ship-report.ts";
import { settle } from "./ship-settle.ts";

/**
 * The command: resolves to its exit code (0 shipped, 1 a phase failed, 2 refused). AT: --at's
 * sha, RISA_SHIP_AT for every hook; CIWAIT: the CI wait's limit in minutes (0 off); CI: the
 * wait's listRuns, sleep and now; BY: who starts it (user, coordinator); FOR: its urgent item
 */
export async function runShip(
  version: string,
  {
    dryRun = false,
    from,
    at,
    ciWait = DEFAULT_CI_WAIT_MIN,
    ci,
    by = "user",
    for: forId,
    handed,
  }: {
    handed: {
      asker: string;
      urgentTopic: string;
      cli: string;
      send: Send;
      /** Whether the main backlog chat is live, for the project of an asks folder that shares it; null: it doesn't. */
      sharedChat?: (asks: string) => boolean | null;
    };
    dryRun?: boolean;
    from?: string;
    at?: string;
    ciWait?: number;
    ci?: Partial<Parameters<typeof waitForCi>[1]>;
    by?: string;
    for?: string;
  },
) {
  const refuse = (why: string) => (warn(`ship: ${why}`), 2);
  if (!isVersion(version)) return refuse(`${version} isn't a version (1.2.3)`);
  const { config } = loadConfigOrExit("ship") as NonNullable<ReturnType<typeof loadConfigOrExit>>;
  if (!config.hooks?.ship) return refuse("the config sets no hooks.ship: this project has no ship steps");
  const asks = process.env.RISA_ASKS_DIR;
  if (!dryRun && !asks) return refuse(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd})`);
  const dir = shipsDir();
  if (!dryRun) {
    const why = await starterCheck(version, {
      by,
      ...(forId ? { forId } : {}),
      ...(at ? { at } : {}),
      config,
      dir,
      asker: handed.asker,
      urgentTopic: handed.urgentTopic,
      ...(asks ? { asks } : {}),
    });
    if (why) return refuse(why);
  }
  const lock = takeLock(dir, version);
  if (!lock.ok) return refuse(`${lock.why}; one ship of ${config.name} at a time`);
  let line: Awaited<ReturnType<typeof holdLine>> | null = null;
  try {
    const record = readRecord(dir, version);
    if (dryRun) {
      if (record?.doneAt && from === undefined) return refuse(nextPhases(record).refused ?? "");
      const r = await runPhase({ name: "check", hook: "shipCheck" }, version, config, dir, at ?? null);
      say(
        r.ok
          ? `ship ${version}: the checks pass (a dry run: nothing shipped)`
          : `ship ${version}: check failed`,
      );
      return r.ok ? 0 : 1;
    }
    const next = nextPhases(record, { from });
    if ("refused" in next) return refuse(next.refused!);
    if (queueLive({ config }))
      try {
        line = await holdLine({
          project: storeNameOf(config),
          branch: `release/v${version}`,
          ship: { dir, version },
          settled: () =>
            settle({
              config,
              project: storeNameOf(config),
              main: mainCheckout(),
              cli: handed.cli,
              log: say,
              warn,
            }),
          log: say,
          warn,
        });
      } catch (e) {
        if (!(e instanceof QueueDown || e instanceof QueueRefused)) throw e;
        if (!hubTooOld(e)) return refuse(`the landing line can't be taken, so nothing ran: ${e.message}`);
        warn(`ship: the landing line isn't held, the hub is too old for it: ${e.message}`);
      }
    const rec: ShipRecord = {
      version,
      startedAt: record?.startedAt ?? nowIso(),
      by,
      ...(forId ? { for: backlogIds(config).normalize(forId) } : {}),
      phases: [...next.kept],
      doneAt: null,
    };
    // A --from or a finished record rewinds it: write that first, so a ship killed
    // in the first hook leaves a record a plain re-run resumes at that phase.
    if (record && JSON.stringify(record) !== JSON.stringify(rec)) writeRecord(dir, rec);
    const project = { name: config.name, cmd: toolCmd.prd };
    const push =
      by === "coordinator" ? await headlessPush(asks, {}, handed.sharedChat?.(asks) ?? null) : null;
    for (const name of next.run) {
      const phase = PHASES.find((p) => p.name === name) as { name: string; hook: string | null };
      const hook = phase.hook;
      await line?.again();
      const result = hook
        ? await withCiWait(
            () =>
              runPhase({ name, hook }, version, config, dir, at ?? shipAtOf(rec.phases), line?.id() ?? null),
            { limitMin: ciWait, ...(ci ? { ci } : {}) },
          )
        : await runRecord(version, config, handed.send);
      rec.phases.push(result);
      if (!result.ok) {
        writeRecord(dir, rec);
        const ask = createAsk(asks, {
          kind: "report",
          topic: "ship",
          session: "ship",
          text: reportText(rec, project),
          ...(push ? { push, notice: true } : {}),
        });
        say(`ship ${version}: ${name} failed; resume with ${toolCmd.prd} ship ${version} (report ${ask.id})`);
        return 1;
      }
      if (name === NAMES.at(-1)) rec.doneAt = nowIso();
      writeRecord(dir, rec);
    }
    const ask = createAsk(asks, {
      kind: "report",
      topic: "ship",
      session: "ship",
      text: reportText(rec, project),
      ...(push ? { push, notice: true } : {}),
    });
    const { shipEndNotice } = await import("./ship-end-notice.ts");
    shipEndNotice(version, { main: mainCheckout(), project: storeNameOf(config), say, warn });
    say(`ship ${version}: shipped (report ${ask.id})`);
    for (const step of stepsOf(rec)) say(step);
    return 0;
  } finally {
    await line?.end();
    releaseLock(dir);
  }
}
