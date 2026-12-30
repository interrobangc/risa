// What tells an area's lead (RISA-1427) from the other backlog-kind sessions: the role in its record, and its name.
// Alone here, so a hook that asks loads no hub (area-leads.ts holds the open ones).
import { nameOf, topicOfName } from "../roles/door.ts";

/** The role of a lead's session, in its record and its request. */
export const LEAD_ROLE = "lead";

/** Whether the session of RECORD is a lead. */
export const isLead = (record: { role?: string | null } | null | undefined): boolean =>
  record?.role === LEAD_ROLE;

/** The lead's session of AREA. */
export const leadSession = (area: string): string => nameOf(LEAD_ROLE, area);

/** The area in NAME when it is a lead's session's, else null. */
export function areaOf(name: string): string | null {
  const area = topicOfName(name, "backlog");
  return area && name === leadSession(area) ? area : null;
}
