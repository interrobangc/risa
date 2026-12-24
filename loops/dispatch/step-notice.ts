// The move's notices as a step of the tick (cut from tick-steps.ts, RISA-5075): a checkout with a hub whose asks
// are still in files, or a moved one holding ask files nobody sends.
import { REPORT_DAYS, asksProjectOf, createAsk, getAsk } from "../attention/door.ts";
import { moveNote } from "../attention/asks-import.ts";
import { toolCmd } from "../config/config.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { hubOut } from "./loop.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import type { Step } from "./step.ts";

const DAY_MS = 86_400_000;

/**
 * The move's notices (attention/asks-import.ts moveNote): a checkout with a hub whose asks are still in
 * files, or a moved one holding ask files nobody sends (strays). Each condition's line is said
 * once (`moveNotice` in the state: its kind, its key, the report filed) and filed as a report
 * (topic `dispatch`) through the store; one done (expired or dismissed) while the condition
 * holds is filed again, at most once per REPORT_DAYS. Away from home an unmarked folder's files
 * reach nobody: its report goes to the hub directly (HUB, default defaultHub), once home has
 * moved (`asks.state`), under this machine's name; before that, or with the hub down, nothing
 * is filed and the next tick tries again. A dry run prints the line and records nothing. It
 * moves nothing.
 */
export function moveNoticeStep(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    now,
    away,
    hub,
    out,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    now: number;
    away: boolean;
    hub: ((op: string, args?: any) => any) | null;
    out: (l: string) => void;
  },
) {
  let note;
  try {
    note = moveNote(p.asks, { env });
  } catch (e) {
    out(`asks: couldn't read the asks folder (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  const prev = readState(p.state).moveNotice ?? null;
  if (!note) {
    if (prev && !dryRun) updateState(p.state, (s) => void delete s.moveNotice);
    return;
  }
  const kind = "strays" in note ? "strays" : "unmoved";
  const key = "strays" in note ? note.strays.join(", ") : "unmoved";
  const line =
    kind === "unmoved"
      ? `asks: still in files; run ${toolCmd.prd} asks --move in this checkout`
      : `asks: ${key} filed as files after the move, unseen; run ${toolCmd.prd} asks --move`;
  if (dryRun) {
    out(line);
    return;
  }
  const same = prev?.kind === kind && prev?.key === key;
  if (!same) out(line);
  const entry: { kind: string; key: string; report?: { id: string; at: number; hub?: boolean } } = same
    ? prev
    : { kind, key };
  const save = () => updateState(p.state, (s) => void (s.moveNotice = entry));
  const toHub = kind === "unmoved" && away;
  const call = () => hub ?? defaultHub(env);
  const filed = entry.report;
  if (filed) {
    // One report at a time: another only once this one is done and REPORT_DAYS have passed.
    if (now - filed.at < REPORT_DAYS * DAY_MS) return void (same || save());
    let done = false;
    try {
      const a = filed.hub
        ? call()("asks.get", { project: asksProjectOf(p.asks, env), id: filed.id })
        : getAsk(p.asks, filed.id);
      const ask = filed.hub ? a?.ask : a;
      done = !a || Boolean(a.archived) || Boolean(ask?.doneAt);
    } catch (e) {
      // read again next tick
      out(`tick-steps: reading report ${filed.id} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!done) return void (same || save());
  }
  const text =
    kind === "unmoved"
      ? `The asks of ${p.main} are still in files while a hub is configured: run ${toolCmd.prd} asks --move in that checkout to move them to the hub.`
      : `The asks folder of ${p.main} holds ask files filed after its move to the hub, unseen there (${key}): run ${toolCmd.prd} asks --move in that checkout to send them.`;
  try {
    if (toHub) {
      const project = asksProjectOf(p.asks, env);
      const hubCall = call();
      if (!hubCall("asks.state", { project })?.home) return void save();
      const at = new Date(now).toISOString();
      const ask = {
        kind: "report",
        session: DISPATCH_SESSION,
        topic: "dispatch",
        text,
        options: [],
        recommended: null,
        defaults: false,
        defaultAt: null,
        askedAt: at,
        answer: null,
        answeredAt: null,
        defaulted: false,
        doneAt: null,
      };
      const r = hubCall("asks.create", { project, machine: thisMachine(env), ask });
      entry.report = { id: r.id, at: now, hub: true };
    } else {
      const a = createAsk(p.asks, {
        kind: "report",
        topic: "dispatch",
        session: DISPATCH_SESSION,
        text,
        now,
      });
      entry.report = { id: a.id, at: now };
    }
  } catch (e) {
    // The hub down while filing on it: nothing filed, the next tick tries again.
    if (!(toHub && hubOut(e)))
      out(
        `asks: couldn't file the report (${e instanceof Error ? e.message : String(e)}); the next tick tries again`,
      );
  }
  save();
}

/** AWAY: the project's home is another machine. HUB: a test's. */
export const noticeStep: Step<{ away: boolean; hub: HubCall | null }, void> = {
  name: "asks",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step: ({ p, g, env, mode }, { away, hub }, say) =>
    moveNoticeStep(p, { dryRun: mode.dryRun, env, now: g.facts.now, away, hub, out: say }),
};
