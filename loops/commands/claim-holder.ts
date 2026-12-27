// Which machine a session belongs to, by the hub's claims: one rule for both ways mail reaches it, the mailboxes'
// pickup (pickup-facts.ts) and phone chat's courier (courier-facts.ts).
import { topicOfName } from "../roles/door.ts";

type Claim = { project: string; topic: string; machine: string; state: string };

/**
 * The machine whose running claim holds SESSION's topic in PROJECT, an orchestrator's or a planner's, or null.
 * CLAIMS is asked only for a session that has one.
 */
export function claimHolder(claims: () => readonly Claim[], project: string, session: string): string | null {
  const topic = topicOfName(session, "prd") ?? topicOfName(session, "plan");
  if (!topic) return null;
  const held = (c: Claim) => c.project === project && c.topic === topic && c.state === "running";
  return claims().find(held)?.machine ?? null;
}
