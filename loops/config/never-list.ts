// The never list in a preferences doc: what no session settles on silence. It stands on the first line of the
// order SILENCE names, which ends in its date. What saves the doc, sets a project up and briefs a reviewer all
// find it here, so none of them takes another line for it (RISA-5889).

/** What the order opens with. */
export const SILENCE = "**Default on silence:**";

/** The never list in TEXT, as it is written there; null: no line of that order has one that can be read. */
export function neverListIn(text: string): string | null {
  const line = text.split("\n").find((l) => l.includes(SILENCE)) ?? "";
  return /Never \(`--waits`\):\s*(\S.*?)\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/.exec(line)?.[1] ?? null;
}
