// The words for a pause of the dispatcher. Pure, with no imports: scheduling's door loads it at once.

/** A pause given by no session. */
export const BY_HAND = "by hand";

/** "by <who>", BY_HAND read as it is. */
export const byWhom = (by: string): string => (by === BY_HAND ? BY_HAND : `by ${by}`);

/** `paused[, <ago> ago][ by <by>][ on <machine>]: <why, or "by hand">`. */
export function pauseText(
  paused: { why?: string; by?: string; machine?: string },
  ago?: string | null,
): string {
  return `paused${ago ? `, ${ago} ago` : ""}${paused.by ? ` ${byWhom(paused.by)}` : ""}${
    paused.machine ? ` on ${paused.machine}` : ""
  }: ${paused.why || BY_HAND}`;
}
