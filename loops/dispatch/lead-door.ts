// The step door's part for the leads of areas (RISA-1427): a lead's row on the hub, put before its session first
// opens and taken back when it doesn't, and what its session opens with again.
import { closeLead, leadsProject, leadOf, putLead } from "../sessions/door.ts";
import type { AreaLead } from "../sessions/door.ts";
import type { StepDoor, WatchDue } from "./step-door.ts";

type Request = WatchDue["request"];

export interface LeadDoor {
  /** Puts the row of the lead R asks for, unless its own is there; null when it is open, else why not. */
  putLead(r: Request, now: number): string | null;
  /** Takes back the row R's lead was opened with; null when there is none now, else why it may still be there. */
  dropLead(r: Request): string | null;
  /** Whether the open lead of R's area is the one R asked for. */
  ownsLead(r: Request): boolean;
}

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The door's part, on the hub ENV names. */
export function leadDoor(env: NodeJS.ProcessEnv): Pick<StepDoor, keyof LeadDoor> {
  return {
    putLead({ id, name, session, model }, now) {
      try {
        const openedAt = new Date(now).toISOString();
        const lead = { project: leadsProject(env), area: name, session, model, request: id, openedAt };
        return putLead(lead, { env }) ? null : `${name} has another open lead`;
      } catch (e) {
        return `its row couldn't be put on the hub, so nothing would bring it back: ${wordsOf(e)}`;
      }
    },
    dropLead({ id, name }) {
      try {
        closeLead(leadsProject(env), name, { request: id, env });
        return null;
      } catch (e) {
        return wordsOf(e);
      }
    },
    ownsLead: ({ id, name }) => leadOf(leadsProject(env), name, { env })?.request === id,
  };
}

/** What a lead's record says for an opening, LAST its record of an earlier run here: its row's words, on the model it ran on. */
export const leadFields = (lead: AreaLead, last: { model?: string } | null) => ({
  kind: "backlog",
  role: "lead",
  remote: `lead - ${lead.area}`,
  model: last?.model || lead.model,
  interactive: false,
});
