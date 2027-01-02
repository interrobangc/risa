// The launch a process acts as, for the seats' fence (lead-handover, RISA-6352): RISA_SEAT_LAUNCH, set for a session
// that sits in a seat and for the dispatcher's once-per-project steps, else the session's own RISA_SESSION_ID.
// RISA_OPEN_LAUNCH is another thing: the launch to open a session under.

/** The launch ENV's process acts as; null: none. */
export const seatLaunchOf = (env: Record<string, string | undefined>): string | null =>
  env.RISA_SEAT_LAUNCH || env.RISA_SESSION_ID || null;

/** ENV of a process that outlives the session that started it: it acts as no session. */
export function dropSeatLaunch(env: Record<string, string | undefined>): void {
  delete env.RISA_SEAT_LAUNCH;
  delete env.RISA_OPEN_LAUNCH;
  delete env.RISA_SESSION_ID;
}
