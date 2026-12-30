// `risa dispatch --pause` and `--resume`, for this project or, with --project, any project whose
// digest is on the hub (dispatch-pause-hub, PRD _The command_).
//
//   pauseCommand({ pause, until, resume, project, caller, order, main, at, env, now, ...opts })   { code, lines }
//
// CALLER, a session, pauses only on the user's word: their quoted words, dated since the last resume
// (pauseLacks), or ORDER, a standing order of theirs, whose holding the caller has checked. null: the
// user's own terminal, which needs neither.
//
// The hub's row is written first, then the copy in the target's checkout on this machine (in its
// dispatcher's state, which every reader reads and AT hands in). With the hub down a pause is
// kept here only, unsent (beside the hub's own, as `pending`, when the copy came from the hub),
// and a resume lifts only an unsent one: the hub's pause is never lifted unseen. The same holds for
// a copy that came from the hub on a machine with no hub configured now. Code 1: nothing
// was done, or what was recorded may not be followed (a dispatcher that hasn't shown it reads the
// hub's pause). OPTS inject the hub call, its logger and its cache folder.
import { CONFIG_NAME, backlogIds, configIn, loadConfig } from "../config/config.ts";
import { join } from "node:path";
import { checkoutHere } from "../messaging/door.ts";
import { listHubRecords } from "../store/hub-kinds.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { thisMachine } from "../store/live-backend.ts";
import { firstLine } from "../shared/first-line.ts";
import { followers, liftPause, pauseProject, setPause, untilId } from "./pause.ts";
import type { HubOpts, PauseCopy, PauseHere } from "./pause.ts";
import { BY_HAND, byWhom, pauseText } from "./pause-words.ts";

type Result = { code: number; lines: string[] };

/** The dispatcher of one checkout, as the command needs it. */
export type PausedDispatcher = PauseHere & {
  /** The pid of the one that runs, or null. */
  holder: () => number | null;
  /** Adds an entry to its log. */
  log: (lines: string[], now: number) => void;
  /** When its log last says it resumed (ms), or null. */
  lastResume: () => number | null;
};

/** The digests on the hub, by project. */
const digestsOn = (opts: HubOpts): Map<string, any> =>
  new Map(listHubRecords({ kind: "digest", ...opts }).map((r) => [r.key, r.record]));

/** Who gives the command: the calling session, as `risa report` names it. */
const callerOf = (env: NodeJS.ProcessEnv) => env.RISA_SESSION_NAME || env.RISA_SESSION || BY_HAND;

/** How a session gives the user's standing order for a pause. */
const BY_ORDER = "a standing order of theirs that covers it (--order <p-id>)";
/** A session's rule for a pause, with both its forms. */
const PAUSE_RULE = `a session pauses it only on the user's word given after its last resume, quoted with its date (--pause 'the user: "<their words>" (YYYY-MM-DD)'), or on ${BY_ORDER}`;

/** YYYY-MM-DD of MS, local. */
const dayOf = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/**
 * What a session's pause why lacks (RISA-2636): a quoted word (`"…"` or `“…”`) and a date
 * (`YYYY-MM-DD`, an optional time) no earlier than RESUMED (ms; null: no resume). The date is the quote's own: the
 * nearest to it, never one inside a quote. A date alone compares by day. Null when it holds both.
 */
export function pauseLacks(why: string, resumed: number | null): string | null {
  const lacks = [];
  const quoted = [...why.matchAll(/"[^"]*"|“[^”]*”/g)];
  const said = quoted.filter(([q]) => q.slice(1, -1).trim());
  if (!said.length) lacks.push("quotes no word of the user's");
  // As long as WHY, so a date and a quote compare by place.
  const unquoted = quoted.reduce((s, q) => s.replace(q[0], () => " ".repeat(q[0].length)), why);
  const dates = [
    ...unquoted.matchAll(/\b(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})?)?/g),
  ].filter(([, day]) => !Number.isNaN(Date.parse(day)));
  if (!dates.length) lacks.push("names no date (YYYY-MM-DD)");
  else if (resumed !== null) {
    const after = ([, day, time, zone]: RegExpMatchArray) =>
      time ? Date.parse(`${day}T${time}${zone ?? ""}`) >= resumed : day >= dayOf(resumed);
    const apart = (q: RegExpMatchArray, d: RegExpMatchArray) =>
      d.index! > q.index! ? d.index! - q.index! - q[0].length : q.index! - d.index! - d[0].length;
    const own = (q: RegExpMatchArray) => dates.reduce((a, b) => (apart(q, b) < apart(q, a) ? b : a));
    if (said.length && !said.some((q) => after(own(q))))
      lacks.push(`dates no quote since the dispatcher's last resume (${new Date(resumed).toISOString()})`);
  }
  return lacks.length ? lacks.join(", and ") : null;
}

/** "by <who> on <machine>". */
const byLine = (by: string, machine: string) => `${byWhom(by)} on ${machine}`;

/** The item ids of the config in CHECKOUT, or those of PREFIX when one is given. */
function idsOf(prefix: unknown, checkout: string | null, env: NodeJS.ProcessEnv) {
  if (typeof prefix === "string" && prefix) return backlogIds({ backlog: { idPrefix: prefix } });
  if (!checkout) return null;
  return backlogIds(loadConfig({ path: configIn(checkout) ?? join(checkout, CONFIG_NAME), env }).config);
}

export function pauseCommand({
  pause = null,
  until = null,
  resume = false,
  project = null,
  caller,
  order = null,
  main,
  at,
  env = process.env,
  now = Date.now(),
  ...opts
}: {
  pause?: string | null;
  until?: string | null;
  resume?: boolean;
  project?: string | null;
  /** The session that gives the command, or null: the user's own terminal. */
  caller: string | null;
  /** The user's standing order a pause is given on, already checked to hold for the project paused. */
  order?: string | null;
  main: string;
  /** The dispatcher of the checkout at MAIN. */
  at: (main: string) => PausedDispatcher;
  env?: NodeJS.ProcessEnv;
  now?: number;
} & Pick<HubOpts, "hub" | "log" | "dir">): Result {
  const refuse = (line: string): Result => ({ code: 1, lines: [line] });
  const own = pauseProject(env);
  const other = project !== null && project !== own;
  const target = other ? project : own;
  const hubbed = target !== null && (opts.hub !== undefined || hubConfigured(env));
  const hubOpts: HubOpts = { ...opts, env };
  const verb = resume ? "resumed" : "paused";
  if (other && !hubbed)
    return refuse(`${project} not ${verb}: --project reads the hub, and this machine has none configured`);

  // The target: another project is one whose digest is on the hub. DOWN: why the hub can't serve.
  let digests: Map<string, any> | null = null;
  let down: string | null = null;
  if (other)
    try {
      digests = digestsOn(hubOpts);
    } catch (e) {
      down = firstLine(e);
    }
  if (other && digests && !digests.has(project))
    return refuse(
      `${project} not ${verb}: no project of that name has a digest on the hub (known: ${[...digests.keys()].join(", ") || "none"})`,
    );
  const checkout = other ? checkoutHere(project, env) : main;
  const p = checkout === null ? null : at(checkout);
  const by = caller ?? callerOf(env);
  const machine = thisMachine(env);
  const forWhom = other ? ` for ${project}` : "";
  const here = () => {
    if (!p) return " (it has no checkout on this machine)";
    const holder = p.holder();
    return holder
      ? ` (pid ${holder} reads it on its next tick)`
      : ` (none is running${other ? " on this machine" : ""})`;
  };

  /** After a hub write: the dispatchers that haven't shown they read the hub's pause. */
  const unfollowed = (lines: string[]): Result => {
    try {
      const marks = new Set(followers(target!, hubOpts));
      const digest = (digests ?? digestsOn(hubOpts)).get(target!);
      const copied = (m: string) => m === machine && p !== null;
      const late = (m: unknown): m is string => typeof m === "string" && !copied(m) && !marks.has(m);
      const others = listHubRecords({ kind: "machine", ...hubOpts })
        .filter(({ record }) => record?.projects?.some?.((x: any) => x?.project === target))
        .map(({ key, record }) => record.machine ?? key)
        .filter((m) => m !== digest?.machine && late(m));
      if (others.length)
        lines.push(
          `Also has ${target} and hasn't shown it reads the hub's pause: ${others.join(", ")} (a dispatcher running there may not follow)`,
        );
      if (!late(digest?.machine)) return { code: 0, lines };
      lines.push(
        `${target}'s dispatcher on ${digest.machine} (release ${digest.running ?? digest.release ?? "unknown"}) hasn't shown it reads the hub's pause: run this on ${digest.machine} too`,
      );
    } catch (e) {
      lines.push(
        `It is on the hub, but whether ${target}'s dispatcher reads it there is unknown: ${firstLine(e)}`,
      );
    }
    return { code: 1, lines };
  };

  if (resume) {
    const resumed = () => {
      if (p) p.log(hubbed ? ["resumed", byLine(by, machine)] : ["resumed"], now);
      return `Dispatcher resumed${forWhom}${here()}.`;
    };
    // A copy that came from the hub, with no hub to lift it on (RISA-3519).
    if (!hubbed && p!.read().paused?.hub)
      down = target === null ? "this project has no name" : "this machine has no hub configured";
    // The copy before the lift: one a sync sent up meanwhile (RISA-3528) differs from it after.
    const pre = hubbed && p ? (p.read().paused ?? null) : null;
    let liftedFirst = false;
    if (hubbed && down === null)
      try {
        liftPause(target, {}, hubOpts);
        liftedFirst = true;
      } catch (e) {
        down = firstLine(e);
      }
    if (down === null) {
      let cleared = null as PauseCopy | null;
      if (p)
        p.update((s) => {
          cleared = s.paused ?? null;
          s.paused = null;
        });
      // A sync sent the unsent pause up after the lift, then wrote it as the hub's: lift it too.
      if (liftedFirst && cleared?.hub && !(pre?.hub && pre.at === cleared.at))
        try {
          liftPause(target!, { ifAt: cleared.at }, hubOpts);
        } catch (e) {
          return refuse(
            `Dispatcher not resumed${forWhom}: a pause sent to the hub while this lifted it may still be there (${firstLine(e)}): resume again`,
          );
        }
      const line = resumed();
      return hubbed ? unfollowed([line]) : { code: 0, lines: [line] };
    }
    // The hub can't serve: only a pause that never reached it is lifted.
    if (!p)
      return refuse(
        `${project} not resumed: the hub can't lift its pause (${down}), and it has no checkout on this machine`,
      );
    let was = null as PauseCopy | null;
    p.update((s) => {
      was = s.paused ?? null;
      if (!was?.hub) s.paused = null;
      else if (was.pending) {
        const { pending: _dropped, ...kept } = was;
        s.paused = kept;
      }
    });
    if (!was)
      return refuse(
        `Dispatcher not resumed${forWhom}: no pause set on this machine waits for the hub, and the hub can't lift one (${down})`,
      );
    if (!was.hub)
      return {
        code: 0,
        lines: [resumed(), `The hub can't serve (${down}): a pause already on it, if there is one, stands.`],
      };
    const lines = [];
    if (was.pending) {
      const dropped = `dropped the pause set here in the outage: ${was.pending.why}`;
      p.log([dropped, `${byLine(by, machine)}; the hub's pause stands`], now);
      lines.push(`Dispatcher: ${dropped}.`);
    }
    lines.push(
      `Dispatcher still ${pauseText(was)}${other ? ` (${project})` : ""}. The hub's pause can't be lifted now (${down}): resume again once the hub can serve.`,
    );
    return { code: 1, lines };
  }

  if (caller !== null && order === null) {
    if (!p)
      return refuse(
        `Dispatcher not paused${forWhom}: it has no checkout on this machine, so its last resume can't be read and a quote can't be judged by it: pause it on a machine that has the project, or on ${BY_ORDER}.`,
      );
    const lacks = pauseLacks(pause ?? "", p.lastResume());
    if (lacks) return refuse(`Dispatcher not paused${forWhom}: the why ${lacks}; ${PAUSE_RULE}.`);
  }

  /** With the hub down another project is paused only where its dispatcher runs: here. */
  const unreached = () =>
    other && !(p && p.holder())
      ? refuse(
          `${project} not paused: the hub can't serve (${down}), and no dispatcher of ${project} runs on this machine`,
        )
      : null;
  if (down !== null) {
    const no = unreached();
    if (no) return no;
  }
  let item = until;
  if (project !== null && until !== null) {
    const ids = other
      ? idsOf(digests?.get(project)?.items?.prefix, checkout, env)
      : backlogIds(loadConfig({ env }).config);
    if (!ids) return refuse(`${project} not paused: --until needs its id prefix, and its digest names none`);
    item = untilId(until, ids);
    if (!item) return refuse(`${project} not paused: --until takes one of its own item ids, not ${until}`);
  }
  // One text for the hub's row, the log and the printed line, so each names the order.
  const reason = order === null ? pause : `on the user's order ${order}${pause ? `: ${pause}` : ""}`;
  const set = {
    at: new Date(now).toISOString(),
    why: reason || (item ? `until ${item} ships` : "paused by hand"),
    ...(item ? { until: item } : {}),
  };
  const rest = `${item ? ` until ${item} ships` : ""}${reason ? `: ${reason}` : ""}`;
  const paused = (...more: string[]) => {
    if (p) p.log([`paused${rest}`, ...more], now);
    return `Dispatcher paused${forWhom}${rest}${here()}.`;
  };
  if (!hubbed) {
    // Beside a copy that came from the hub: a resume here then drops only this one.
    p!.update((s) => void (s.paused = s.paused?.hub ? { ...s.paused, pending: { ...set, by } } : set));
    return { code: 0, lines: [paused()] };
  }
  if (down === null)
    try {
      setPause(target, { ...set, by, machine }, hubOpts);
    } catch (e) {
      down = firstLine(e);
      const no = unreached();
      if (no) return no;
    }
  if (down === null) {
    if (p) p.update((s) => void (s.paused = { ...set, by, machine, hub: true }));
    return unfollowed([paused(byLine(by, machine))]);
  }
  let beside = false;
  p!.update((s) => {
    beside = Boolean(s.paused?.hub);
    s.paused = beside ? { ...s.paused!, pending: { ...set, by } } : { ...set, by, machine };
  });
  return {
    code: 0,
    lines: [
      paused(`${byLine(by, machine)}; not on the hub yet${beside ? ", kept beside the hub's pause" : ""}`),
      `The hub can't serve (${down}): a dispatcher on another machine doesn't see this pause until it is back.${
        beside ? " The hub's own pause stands beside it." : ""
      }`,
    ],
  };
}
