// The never list in a preferences doc: what no session settles on silence. It stands on the first line of the
// order SILENCE names, which ends in its date. What saves the doc, sets a project up and briefs a reviewer all
// find it here, so none of them takes another line for it (RISA-5889).

/** What the order opens with. */
export const SILENCE = "**Default on silence:**";

/** The never list in TEXT, less the periods it ends in; null: no line of that order has one that can be read. */
export function neverListIn(text: string): string | null {
  const line = text.split("\n").find((l) => l.includes(SILENCE)) ?? "";
  const list = /Never \(`--waits`\):\s*(\S.*?)\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/.exec(line)?.[1] ?? "";
  // Periods alone are no list (RISA-5996).
  return list.replace(/[\s.]+$/, "") || null;
}
