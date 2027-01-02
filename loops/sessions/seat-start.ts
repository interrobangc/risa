// The seat a session sits in, taken before it starts (lead-handover, RISA-6352): session-start.ts asks it for the
// coordinator, the tender and the main backlog chat. The dispatcher took it already for one it opens; a start by
// hand, a request, a rotation and a release cycle take it here. A session woken keeps the launch it had.
import { randomUUID } from "node:crypto";
import { loadConfig, toolCmd } from "../config/config.ts";
import { seatsUsed, takeSeat, targetOf } from "../fleet/door.ts";
import type { SessionSeat } from "../fleet/door.ts";
import { OPEN_LAUNCH_VAR } from "../store/seat-launch.ts";
import { liveState } from "./liveness.ts";
import { defaultDir, readRecord } from "./record.ts";

/** The launch NAME's session goes by, its seat taken; else why it may not start here. RESUME: the one in its record. */
export function seatFor(
  name: SessionSeat,
  { resume, env = process.env }: { resume: boolean; env?: NodeJS.ProcessEnv },
): { launch: string } | { why: string } {
  const given = env[OPEN_LAUNCH_VAR];
  if (given && !resume) return { launch: given };
  const record = resume ? readRecord(defaultDir(), name) : null;
  const had = record?.launchId ?? record?.sessionId;
  const launch = typeof had === "string" && had ? had : randomUUID();
  // Handed a prompt while it runs: it sits already, or the dispatcher closes it.
  if (launch === had && liveState(record).state === "live") return { launch };
  const { config } = loadConfig({ env });
  const target = targetOf(config, env);
  if (!target || !seatsUsed(config, env)) return { launch };
  const r = takeSeat({ project: target.project, role: name, launch }, { env });
  const not = `not starting ${name} of ${target.project} here`;
  if ("unknown" in r) return { why: `${not}: whether its seat is free isn't known: ${r.unknown}` };
  if (r.taken === true) return { launch };
  const how = r.machine ? ` (\`${toolCmd.prd} seats retire ${name}\` frees it)` : "";
  return { why: `${not}: ${r.why}${r.why.includes("seats retire") ? "" : how}` };
}
