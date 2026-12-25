// Mail no machine takes (RISA-5461): a message to the project's `backlog` or `coordinator` waits on the hub until
// a machine where that session is live takes it, and is never dropped. The project's lead reports each session
// whose mail has waited too long (messaging's waitingMail), once a wait. The lead may change, so the report is
// filed on the hub, whatever this checkout's asks are in, and names a message: while that one waits, any lead
// finds it told. `mailNotice` in the state, the ids of the mail told, only saves reading the reports each tick.
// Nothing is moved or dropped here.
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { waitingMail } from "../messaging/door.ts";
import type { Waiting } from "../messaging/door.ts";
import { defaultHub } from "../store/live-backend.ts";
import { readState } from "./state.ts";
import { reportDoor } from "./step-door.ts";
import type { ReportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import type { Say, Step } from "./step.ts";

/** Reports each of WAITING, PROJECT's, with no message in TOLD nor named by a report on the hub, and keeps the ids told. */
export function tellMail(
  waiting: Waiting[],
  { project, told, now }: { project: string; told: string[]; now: number },
  door: Pick<ReportDoor, "fileOnHub" | "hubReports" | "update">,
  say: Say,
) {
  const kept: string[] = [];
  for (const { session, since, ids } of waiting) {
    const mail = ids.length === 1 ? "1 message" : `${ids.length} messages`;
    const text = `${mail} to ${project}'s ${session} session, the oldest sent ${since} (${ids[0]}), not taken by any machine: the hub keeps mail for it until a machine where that session is live, on a release that has ${toolCmd.prd} lead, takes it. Open one there to read it.`;
    try {
      const known = ids.some((id) => told.includes(id));
      if (!known && !door.hubReports().some((report) => ids.some((id) => report.includes(`(${id})`)))) {
        if (!door.fileOnHub(text, now)) throw new Error("the project's asks have no home on the hub yet");
        say(`mail: ${mail} for the ${session} session taken by no machine since ${since}: reported`);
      }
      kept.push(...ids);
    } catch (e) {
      say(
        `mail: ${mail} for the ${session} session taken by no machine since ${since}, and the report couldn't be filed (${e instanceof Error ? e.message : e}); the next tick tries again`,
      );
    }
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
    tellMail(waitingMail(records, now), { project, told, now }, reportDoor(p, env, hub), say);
  },
};
