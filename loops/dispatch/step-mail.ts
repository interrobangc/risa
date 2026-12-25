// Mail no machine takes (RISA-5461): a message to the project's `backlog` or `coordinator` waits on the hub until
// a machine where that session is live takes it, and is never dropped. The project's lead reports each session
// whose mail has waited too long (messaging's waitingMail), once; the mark, `mailNotice` in the state, goes
// when none of its mail waits so any more. A machine that took the lead since has no mark: it looks for the
// report in the project's asks first, by the time its oldest message was sent. Nothing is moved or dropped here.
import { listAsks } from "../attention/door.ts";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { waitingMail } from "../messaging/door.ts";
import type { Waiting } from "../messaging/door.ts";
import { defaultHub } from "../store/live-backend.ts";
import { readState } from "./state.ts";
import { reportDoor } from "./step-door.ts";
import type { ReportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import type { Say, Step } from "./step.ts";

/** Reports each of WAITING, PROJECT's, not in TOLD nor in a report FILED before, its words, and keeps the sessions told. */
export function tellMail(
  waiting: Waiting[],
  { project, told, now }: { project: string; told: string[]; now: number },
  filed: (words: string) => boolean,
  door: Pick<ReportDoor, "file" | "update">,
  say: Say,
) {
  const kept = waiting.filter((w) => told.includes(w.session)).map((w) => w.session);
  for (const { session, count, since } of waiting) {
    if (kept.includes(session)) continue;
    const mail = count === 1 ? "1 message" : `${count} messages`;
    const words = `${project}'s ${session} session, the oldest sent ${since}`;
    if (filed(words)) {
      kept.push(session);
      continue;
    }
    const text = `${mail} to ${words}, not taken by any machine: the hub keeps mail for it until a machine where that session is live, on a release that has ${toolCmd.prd} lead, takes it. Open one there to read it.`;
    try {
      door.file(text, now);
    } catch (e) {
      say(
        `mail: couldn't file the report (${e instanceof Error ? e.message : e}); the next tick tries again`,
      );
      continue;
    }
    kept.push(session);
    say(`mail: ${mail} for the ${session} session taken by no machine since ${since}: reported`);
  }
  if (kept.join() !== told.join())
    door.update((s) => {
      if (kept.length) s.mailNotice = kept;
      else delete s.mailNotice;
    });
}

/** HUB: a test's; null: the store's own. */
export const mailStep: Step<{ hub: HubCall | null }, void> = {
  name: "mail",
  runs: ({ dryRun, hubDown, notLead }) => !dryRun && !hubDown && notLead === null,
  fails: "said",
  step({ p, g, env }, { hub }, say) {
    const project = storeNameOf(loadConfig({ env }).config);
    const { records } = (hub ?? defaultHub(env))("messages.untaken", { project });
    const { now } = g.facts;
    const told = readState(p.state).mailNotice ?? [];
    let reports: string[] | null = null;
    const filed = (words: string) => {
      const all = () => listAsks(p.asks, { all: true }, hub ? { hub } : {});
      reports ??= all().flatMap((a) => (a.kind === "report" ? [a.text] : []));
      return reports.some((text) => text.includes(words));
    };
    tellMail(waitingMail(records, now), { project, told, now }, filed, reportDoor(p, env, hub), say);
  },
};
