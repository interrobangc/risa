// The launch a process acts as, for the seats' fence (lead-handover, RISA-6352): RISA_SEAT_LAUNCH, set for a session
// that sits in a seat and for the dispatcher's once-per-project steps, else the session's own RISA_SESSION_ID.
// RISA_OPEN_LAUNCH is another thing: the launch to open a session under, its seat taken already.

export const SEAT_LAUNCH_VAR = "RISA_SEAT_LAUNCH";
export const OPEN_LAUNCH_VAR = "RISA_OPEN_LAUNCH";

/** A seat unbeaten this long, by the hub's clock, may be asked for by another machine (fleet's seat-rules.ts). */
export const SEAT_LAPSE_MS = 8 * 60_000;

/** The launch ENV's process acts as; null: none. */
export const seatLaunchOf = (env: Record<string, string | undefined>): string | null =>
  env[SEAT_LAUNCH_VAR] || env.RISA_SESSION_ID || null;

/** ENV of a process that outlives the session that started it: it acts as no session. */
export function dropSeatLaunch(env: Record<string, string | undefined>): void {
  delete env[SEAT_LAUNCH_VAR];
  delete env[OPEN_LAUNCH_VAR];
  delete env.RISA_SESSION_ID;
}
