// Who wrote a record: an answer given elsewhere, a fleet ledger's entry (sessions/written-by.ts tells who writes from here).

export type By = {
  machine: string | null;
  project: string | null;
  session: string | null;
  role?: string | null;
};
/**
 * Who wrote an entry: "mac-b (bakery, coordinator)", the role in place of the session
 * when there is one; a record without one (written before RISA-1840) names the session.
 */
export const byText = (by: By | undefined) => {
  const where = [by?.project, by?.role || by?.session].filter(Boolean).join(", ");
  return `${by?.machine || "?"}${where ? ` (${where})` : ""}`;
};
