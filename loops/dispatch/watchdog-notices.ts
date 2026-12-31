// What the watchdog tells or tidies beside its decision: the reports the state has moved past
// (`retireReports`), the usage notice (`tellUsageNotices`), and this machine's copy of the hub's pause
// (`syncHubPause`). A failure of any is its caller's one line.
import { join } from "node:path";
import type { Notice } from "../usage/door.ts";
import { readMark } from "./marks.ts";
import { HUB_RESUMED } from "./resume-line.ts";
import { nowOf, pathsOf, unreadable } from "./watchdog-facts.ts";

const daysKnob = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/**
 * Retire the reports the state has moved past (RISA-1502): the asks tidy (attention's tidyAsks)
 * on MAIN's asks folder with `risa asks --tidy`'s facts (tidyFacts: the trunk check, the done
 * and settled topics), so a landing report whose commit is on the trunk, or that a later
 * landing report on its topic supersedes, is dismissed. CONFIG (tests) else MAIN's. Returns
 * how many reports it retired.
 */
export async function retireReports(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  { config, now }: { config?: any; now?: number } = {},
) {
  const { ARCHIVE_DAYS, REPORT_DAYS, tidyAsks } = await import("../attention/door.ts");
  const { tidyFacts } = await import("../landing/door.ts");
  const { fromOrchestrator } = await import("../sessions/door.ts");
  const { isLateCard } = await import("../planning/door.ts");
  const { configPath, loadConfig } = await import("../config/config.ts");
  const facts = await tidyFacts(main, {
    config: config ?? loadConfig({ path: configPath(env, main), env }).config,
  });
  const { expired } = tidyAsks(pathsOf(main, env).asks, {
    owed: isLateCard,
    now: now ?? nowOf(env),
    ...facts,
    fromOrchestrator,
    reportDays: daysKnob(env.RISA_ASK_REPORT_DAYS, REPORT_DAYS),
    archiveDays: daysKnob(env.RISA_ASK_ARCHIVE_DAYS, ARCHIVE_DAYS),
  });
  return expired.length;
}

/**
 * The usage notice (RISA-1503): with MACHINE's `usage.notice` set, read the usage readings
 * (MAIN's, as collect does) and the hub's `usage-notice` records, and tell each account and
 * window at a line not yet told (usage-notice.ts noticeDue, tellUsage): filed as a phone notice
 * on the hub (attention's `phone.file`, once by its id) and as a report in MAIN's asks, then
 * marked on the hub. Returns the notices told, or null when the setting is off. Throws HubDown
 * when the hub can't serve the records.
 * OPTS (tests): the machine config, the hub call and its cache folder, the filer, the clock.
 */
export async function tellUsageNotices(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    machine?: any;
    hub?: (op: string, args?: any) => any;
    dir?: string;
    file?: (n: Notice) => unknown;
    now?: number;
  } = {},
) {
  const { loadMachineConfig, noticeLinesOf } = await import("../config/machine.ts");
  const machine = opts.machine !== undefined ? opts.machine : loadMachineConfig({ env });
  const notice = noticeLinesOf(machine);
  if (!notice) return null;
  const {
    NOTICE_KIND,
    NOTICE_TOPIC,
    accountReadings,
    clock,
    noticeDue,
    noticeKey,
    noticeText,
    readReadings,
    staleMsOf,
    tellUsage,
  } = await import("../usage/door.ts");
  const { listHubRecords, putHubRecord } = await import("../store/hub-kinds.ts");
  const { accountKey } = await import("../providers/door.ts");
  const now = opts.now ?? nowOf(env);
  const p = pathsOf(main, env);
  const hubOpts = {
    env,
    now,
    ...(opts.hub ? { hub: opts.hub } : {}),
    ...(opts.dir ? { dir: opts.dir } : {}),
  };
  const accounts = (machine?.accounts ?? []) as { name: string; dir: string }[];
  const nameOf = (a: string | null) =>
    accounts.find((x) => accountKey(x.dir, env) === a)?.name ?? a ?? "default";
  const readings = accountReadings(readReadings(p.usage), { now, staleMs: staleMsOf(env), nameOf });
  const told = listHubRecords({ kind: NOTICE_KIND, ...hubOpts }).map((r) => r.key);
  const due = noticeDue(readings, notice, told);
  const { createAsk } = await import("../attention/door.ts");
  const { configPath, loadConfig, storeNameOf } = await import("../config/config.ts");
  const { defaultHub, thisMachine } = await import("../store/live-backend.ts");
  const hub = opts.hub ?? defaultHub(env);
  const file =
    opts.file ??
    ((n: Notice) => {
      const text = noticeText(n, (ms) => clock(ms, now));
      hub("phone.file", {
        // Its own key: a tick cut off before the mark rings nothing twice.
        id: `${NOTICE_KIND}:${noticeKey(n)}`,
        kind: "usage",
        project: storeNameOf(loadConfig({ path: configPath(env, main), env }).config),
        title: `Usage: ${n.account} at ${Math.round(n.percent)}%`,
        text,
        machine: thisMachine(env),
      });
      createAsk(p.asks, { kind: "report", session: "watchdog", topic: NOTICE_TOPIC, text, now });
    });
  return tellUsage(due, {
    file,
    put: (n) =>
      putHubRecord({
        kind: NOTICE_KIND,
        key: noticeKey(n),
        record: { ...n, at: new Date(now).toISOString() },
        ...hubOpts,
      }),
  });
}

/**
 * Bring MAIN's copy of its project's pause in line with the hub's (scheduling's syncPause), no
 * follower mark: the watchdog is no dispatcher. Nothing where the state names no follower on this
 * machine: a pinned release's dispatcher that never reads the hub's pause, whose resume lifts only
 * the copy, which this would bring back. OPTS inject the hub call. A resume found here goes to the dispatcher's log
 * too, since the dispatcher's own sync then finds nothing to say and a fresh coordinator reads the
 * last resume there (resume-line.ts lastResume). Returns the lines to print.
 */
export async function syncHubPause(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: import("../scheduling/door.ts").PauseHubOpts = {},
): Promise<string[]> {
  const { configPath, loadConfig, storeNameOf } = await import("../config/config.ts");
  // A config that doesn't load is thrown here, for the caller's one line: pause-here.ts reaches
  // config-or-exit.ts, which would end the watchdog as it loads.
  loadConfig();
  const { syncPause } = await import("./pause-here.ts");
  const { thisMachine } = await import("../store/live-backend.ts");
  const p = pathsOf(main, env);
  const machine = thisMachine(env);
  // Only where a dispatcher that reads the hub's pause runs here (RISA-3533): its own sync marks it.
  if (readMark(p.dispatchState, unreadable)?.pauseFollower !== machine) return [];
  const lines = syncPause({
    state: p.dispatchState,
    project: storeNameOf(loadConfig({ path: configPath(env, main), env }).config) ?? null,
    machine,
    env,
    follower: false,
    opts,
  });
  if (lines.includes(HUB_RESUMED)) {
    const { logEntry } = await import("./log.ts");
    logEntry({ loops: p.loops, log: join(p.loops, ".dispatch.log") }, [HUB_RESUMED], nowOf(env));
  }
  return lines;
}
