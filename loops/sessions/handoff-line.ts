// The words that tell a session its Claude account moved, and how to hand off (context.ts's hook
// says them). How a kind hands off is agent roles' (describe's `handsOff`).
import { branchKinds, toolCmd } from "../config/config.ts";
import { describe, isRole } from "../roles/door.ts";
import { leadHandOff } from "./context-reminder.ts";

/**
 * The line that tells a session still on account FROM that the machine moved to TO, and
 * how a session of KIND hands off; null for a kind with no hand-off here (a loop, a
 * hand-opened session). Pure but for the configured names. TOPIC: a prd's or planner's topic; INBOX: the inbox session's own
 * rotate command (context-reminder.ts inboxRotate), else plain `rotate --self`; LANE: the session's own
 * record account moved (laneAccountStep), not the machine's; STORE: a planner's topic is a
 * store topic (context.ts storeTopic), saved with `plans save`, not committed; BUILDER: a
 * prd session is a builder's, with no wave or slice to wait for; LEAD: a backlog-kind session is an area's lead.
 */
export function handOffLine(
  kind: string,
  topic: string,
  from: string,
  to: string,
  {
    inbox,
    lane = false,
    store = false,
    builder = false,
    lead = false,
  }: { inbox?: string; lane?: boolean; store?: boolean; builder?: boolean; lead?: boolean } = {},
): string | null {
  const prd = toolCmd.prd;
  const whose = lane ? "this lane's Claude account" : "the machine's Claude account";
  const moved = `Account swap: ${whose} moved from ${from} to ${to}, and this session still runs on ${from}. Hand off now, at the next safe point, without asking; the fresh session opens on ${to}.`;
  const handsOff = isRole(kind) ? describe(kind, { when: "rotate" }).handsOff : null;
  if (handsOff === "status" && builder)
    return `${moved} The safe point is the next one where the work is committed and its tests pass: write _Status_ as the brief (what is in hand and what's next), save it, then run \`${prd} rotate --reason swap\`.`;
  if (handsOff === "status")
    return `${moved} Commit _Status_ as the brief (what is in hand and what's next), then run \`${prd} rotate --mid-wave --reason swap\` (plain \`${prd} rotate\` with no slice in flight). A slice still at work comes back as a --continue agent.`;
  if (handsOff === "plan") {
    let branch = `plan/${topic}`;
    try {
      branch = branchKinds().branch("plan", topic);
    } catch {
      // fallback: no project config here, so the default form
    }
    const save = store
      ? `Save the PRD and plan with \`${toolCmd.backlog} plans save ${topic} -m "docs(${topic}): …"\`, with a _Hand-over_ section at the top of the plan (what is done, decided and left)`
      : `Commit the PRD and plan as they stand on ${branch} (\`docs(${topic}): …\`), with a _Hand-over_ section at the top of the plan (what is done, decided and left), push the branch`;
    return `${moved} ${save}, then run \`${prd} end --after-turn\` and say nothing after it.`;
  }
  if (lead) return `${moved} ${leadHandOff()}`;
  if (handsOff === "brief")
    return `${moved} Run \`${prd} rotate --self --brief-path\` for where to write a brief, write what's in hand, what was decided and what's next, then run \`${prd} rotate --self --brief <that file>\`. At the next pause in the talk, never in the middle of a question.`;
  if (handsOff === "line")
    return `${moved} At the next pause in the talk, never in the middle of a request, say in one line that a fresh inbox session takes over, then run \`${inbox || `${prd} rotate --self`}\` and do nothing after it.`;
  return null;
}
