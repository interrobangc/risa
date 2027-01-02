// The step door's part for the leads of areas (RISA-1427): a lead's row on the hub, put before its session first
// opens and taken back when it doesn't, and what its session opens with again.
import {
  LEAD_ROLE,
  closeLead,
  leadsProject,
  leadOf,
  programFor,
  putLead,
  remoteNameOf,
  takeOver,
} from "../sessions/door.ts";
import { clearOtherLeads, sessionMailbox } from "../messaging/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import type { AreaLead, SessionRecord } from "../sessions/door.ts";
import type { StepDoor, WatchDue } from "./step-door.ts";

type Request = WatchDue["request"];

export interface LeadDoor {
  /** Puts the row of the lead R asks for, unless its own is there (tried before, it must be); null when it is open, else why not. */
  putLead(r: Request, now: number): string | null;
  /** Takes back the row R's lead was opened with; null when there is none now, else why it may still be there. */
  dropLead(r: Request): string | null;
  /** Whether the open lead of R's area is the one R asked for. */
  ownsLead(r: Request): boolean;
  /** Takes LEAD's opening on this machine, read afresh; null when it may open, else why not. */
  takeLead(lead: AreaLead, now: number): string | null;
}

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The door's part, on the hub ENV names, with the requests in the folder REQUESTS and the mailboxes of the checkout MAIN. */
export function leadDoor(
  env: NodeJS.ProcessEnv,
  { requests, main }: { requests: string; main: string },
): Pick<StepDoor, keyof LeadDoor> {
  /** Null once SESSION's mailbox here holds nothing an earlier lead of the area left unread for REQUEST's; else why not. */
  const mailCleared = (session: string, request: string): string | null => {
    try {
      clearOtherLeads(sessionMailbox(main, session, env), request, {
        project: leadsProject(env),
        machine: thisMachine(env),
        env,
      });
      return null;
    } catch (e) {
      return `the mail an earlier lead of the area left can't be cleared: ${wordsOf(e)}`;
    }
  };
  return {
    putLead({ id, name, session, model, effort, here, retried, openingAt }, now) {
      try {
        // Tried before, it has its row already: without one it was closed meanwhile, or a stop came before it was put.
        if (retried || openingAt)
          return leadOf(leadsProject(env), name, { env })?.request === id
            ? mailCleared(session, id)
            : `${name}'s lead was closed since it was asked for, or its first start was cut off: ask again if it is still wanted`;
        const openedAt = new Date(now).toISOString();
        const kept = { ...(effort ? { effort } : {}), ...(here ? { here } : {}) };
        const lead = {
          project: leadsProject(env),
          area: name,
          session,
          model,
          ...kept,
          request: id,
          openedAt,
        };
        return putLead(lead, { env }) ? mailCleared(session, id) : `${name} has another open lead`;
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
    takeLead({ project, area, session, request }, now) {
      try {
        // The row first: with the hub down it says so at once.
        if (leadOf(project, area, { env })?.request !== request) return "it was closed meanwhile";
        return mailCleared(session, request) ?? takeOver(requests, request, now);
      } catch (e) {
        return `whether it is still open can't be read: ${wordsOf(e)}`;
      }
    },
  };
}

/** The program MODEL runs on, as a record names it: none for the default one. */
function cliOf(model: string): string | undefined {
  const { cli } = programFor({ role: null, asked: model });
  return cli === programFor({ role: null }).cli ? undefined : cli;
}

/**
 * What LEAD's record says for an opening. LAST, the record of its name here, is its own when the same request opened it:
 * then it keeps the model and program it last ran on; else its row says them, and nothing of an earlier lead's stays.
 */
export function leadFields(lead: AreaLead, last: SessionRecord | null) {
  const own = last?.leadRequest === lead.request && last.model ? last : null;
  return {
    kind: "backlog",
    role: LEAD_ROLE,
    remote: remoteNameOf(lead.area, LEAD_ROLE),
    leadRequest: lead.request,
    model: own?.model ?? lead.model,
    modelBy: own?.modelBy,
    cli: own ? own.cli : cliOf(lead.model),
    effort: lead.effort,
    leadHere: lead.here,
    interactive: false,
  };
}
