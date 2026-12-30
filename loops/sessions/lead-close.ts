// The end of a lead (RISA-1427). Its row on the hub is what brings it back after a stop, so a lead is closed for good
// by taking that away: by its own `bye` (bye.ts), or `session close lead-<area> --by "<the user's words>"` from
// elsewhere. `risa end` stops the session alone, and says so.
import { toolCmd } from "../config/config.ts";
import { closeLead, leadNotes, leadOf, leadsProject } from "./area-leads.ts";
import { callerIdentity } from "./caller-identity.ts";
import { CAPTAIN_SESSION } from "./captain.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { hasHub, sendWithin } from "./hand-over.ts";
import type { LeadGiven } from "./lead-charter.ts";
import { areaOf } from "./lead-name.ts";
import { addToNote } from "./lead-request.ts";
import { RequestError } from "./request-error.ts";

type Env = NodeJS.ProcessEnv;

/** Closes the lead whose session is NAME, as it signs off; whether it was still open. Throws when the hub can't say. */
export function signedOff(name: string, env: Env): boolean {
  const area = areaOf(name);
  return area !== null && hasHub(env) && closeLead(leadsProject(env), area, { env });
}

/** What `end` says of the session NAME when it is an open lead's, which comes back; else null. */
export function comesBack(name: string, env: Env): string | null {
  const area = areaOf(name);
  if (area === null || !hasHub(env)) return null;
  try {
    if (!leadOf(leadsProject(env), area, { env })) return null;
  } catch {
    // fallback: with the hub unread it may be open, and then it comes back
  }
  return `${name} is a lead: until it is closed it is opened again under its name. To end it for good: \`${toolCmd.prd} bye\` in its chat, or on the user's word \`${toolCmd.prd} session close ${name} --by "<their words>"\`.`;
}

/** `session close <lead-…> --by "<words>"`: the words kept in the area's record, the lead told, its row removed. */
export async function closeByWord(
  args: string[],
  { main, env, send }: Pick<LeadGiven, "main" | "env" | "send">,
): Promise<void> {
  const [name = "", flag, words = "", ...more] = args;
  const area = areaOf(name);
  if (area === null || more.length || (flag !== undefined && (flag !== "--by" || !words.trim())))
    throw new RequestError(`usage: ${toolCmd.prd} session close lead-<area> --by "<the user's words>"`);
  const caller = callerIdentity(main, env);
  if (caller && caller !== COORDINATOR && caller !== CAPTAIN_SESSION)
    throw new RequestError(
      `only the main backlog session or the coordinator closes a lead, on the user's word, or the user from their own terminal, not ${caller}`,
    );
  if (caller && !flag)
    throw new RequestError(`only the user ends a lead early: quote them, --by "<the user's words>"`);
  const project = leadsProject(env);
  const lead = hasHub(env) ? leadOf(project, area, { env }) : null;
  if (!lead) throw new RequestError(`${area} has no open lead: ${toolCmd.prd} session leads lists them`);
  const why = `closed by ${caller ?? "the user, from their own terminal"}${flag ? `, on the user's word: "${words.trim()}"` : ""}`;
  addToNote(leadNotes(project, area).record, `The lead opened ${lead.openedAt} was ${why}.`, env);
  // A later lead of the area may read it, when this one was down and never came back.
  const text = `The lead of ${area} opened ${lead.openedAt} (${lead.request}) is ${why}. If that is you: finish the step in hand, bring the record up to date, then run \`${toolCmd.prd} bye\`. If you were opened later, this isn't for you.`;
  console.log(sendWithin({ main, env, session: caller, to: name }, text, await send()));
  if (!closeLead(project, area, { request: lead.request, env }))
    throw new Error(
      `${name} was closed or opened anew meanwhile: ${toolCmd.prd} session leads says how it stands`,
    );
  console.log(`${name} is closed: it isn't opened again. A live one signs off once it has read the message.`);
}
