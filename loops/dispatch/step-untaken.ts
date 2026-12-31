// Mail no machine takes (RISA-5461): a message to the project's `backlog` or `coordinator` waits on the hub until a
// machine where that session is live takes it, and is never dropped. The project's lead tells the user of it once it
// has waited half an hour (messaging's untakenLong). Nothing is moved or dropped here.
//
// One report a wait, whoever leads: the report names the oldest messages by their ids, so while one of those waits it
// is found among the dispatchers' own reports, and it is filed once under the oldest one's id, archived since or not.
// A message's age is its sending's, and it may have reached the hub only now (an outbox a dead hub held, a night
// asleep), so it is told of only once a dispatcher has seen it wait for SEEN_MS: the state's `untaken`, whose loss
// costs that long. In a project whose asks are still in files, a new lead can't see an earlier one's, and files its own.
import { createAsk, listAsks } from "../attention/door.ts";
import { untakenLong } from "../messaging/door.ts";
import type { Untaken } from "../messaging/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { defaultHub } from "../store/live-backend.ts";
import { readState, updateState } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import type { Step } from "./step.ts";

/** The most messages a report names: the ones a later tick knows it by. */
const NAMED = 10;

/** How long a message is seen waiting before it is told of: time for a pickup that has just begun. */
export const SEEN_MS = 5 * 60_000;

/** The report on MAIL of PROJECT, naming its oldest messages. */
export function untakenText({ session, since, ids }: Untaken, project: string): string {
  const many = ids.length === 1 ? "1 message waits" : `${ids.length} messages wait`;
  const named = ids.slice(0, NAMED).join(", ");
  return `${many} for ${project}'s ${session} session since ${since}, and no machine has taken ${ids.length === 1 ? "it" : "them"}: mail for that session stays on the hub until it is live somewhere, and nothing else reads it. Open the ${session} session on a machine that works on ${project} to have it read. Sent as: ${named}${ids.length > NAMED ? ` and ${ids.length - NAMED} more` : ""}.`;
}

/** PROJECT: its store name; null: it has no store, so its mail never waits on the hub. SHARED: it shares the main backlog chat. HUB: a test's; null: the store's own. */
type Earlier = { project: string | null; shared: boolean; hub: HubCall | null };

/** Whether it filed one is its result. */
export const untakenStep: Step<Earlier, boolean> = {
  name: "untaken mail",
  runs: ({ dryRun, hubDown, notLead }) => !dryRun && !hubDown && !notLead,
  fails: "said",
  step({ p, g, env }, { project, shared, hub }, say) {
    if (project === null) return false;
    const { now } = g.facts;
    const { records } = (hub ?? defaultHub(env))("messages.untaken", { project });
    const waits = untakenLong(records ?? [], { shared, now });
    const was = readState(p.state).untaken ?? {};
    const seen = Object.fromEntries(waits.map(({ ids }) => [ids[0], was[ids[0]] ?? now]));
    if (Object.keys({ ...was, ...seen }).some((id) => was[id] !== seen[id]))
      updateState(p.state, (s) => void (s.untaken = seen));
    const due = waits.filter(({ ids }) => now - seen[ids[0]] >= SEEN_MS);
    if (!due.length) return false;
    const reports = listAsks(p.asks, { all: true }).filter(
      (a) => a.kind === "report" && a.session === DISPATCH_SESSION,
    );
    let filed = false;
    for (const mail of due) {
      if (reports.some((r) => mail.ids.some((id) => r.text.includes(id)))) continue;
      const report = { kind: "report" as const, topic: "dispatch", session: DISPATCH_SESSION };
      const once = `untaken-mail ${mail.ids[0]}`;
      const ask = createAsk(p.asks, { ...report, text: untakenText(mail, project), once, now });
      if (ask.reused) continue;
      say(
        `untaken mail: ${mail.ids.length} for the ${mail.session} session since ${mail.since}: reported (${ask.id})`,
      );
      filed = true;
    }
    return filed;
  },
};
