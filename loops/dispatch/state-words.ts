// The words for the dispatcher's stop mark. Pure.

/** A stop mark's words: its why, then who stopped it ("SIGTERM by --stop"). */
export const stopText = (m: { why: string; by?: string }) => (m.by ? `${m.why} by ${m.by}` : m.why);
