// What other areas ask of a topic's row or an item, as they hold it: no config, no text, no disk
// (the door, door.ts, gives them out).

/** Finished: `archive` moves these to the archive. */
export const FINISHED = ["landed", "staging", "live", "dropped"];

/** Whether an item needs no more work, by its status. */
export const isFinished = (item: { status: string }): boolean => FINISHED.includes(item.status);

/** "2026-11-21: why" for a hold with a reason, else "". */
export const heldText = (r: { held?: { date: string; why: string } }): string =>
  r.held ? `${r.held.date}${r.held.why ? `: ${r.held.why}` : ""}` : "";

/** The words a follow-on topic's hold reason carries (`risa doc backlog "Follow-on topics"`). */
export const CHECKPOINT_MARKER = "waits for the user's pick at its checkpoint";

/** The hold reason of a follow-on topic: WHY, then what isCheckpoint reads. */
export const checkpointWhy = (why: string): string => `${why}; ${CHECKPOINT_MARKER}`;

/** Whether ROW is a held follow-on: held, its reason carrying CHECKPOINT_MARKER. */
export const isCheckpoint = (row: { flags: string[]; held?: { why: string } }): boolean =>
  row.flags.includes("hold") && (row.held?.why ?? "").includes(CHECKPOINT_MARKER);

// ---- to agent roles (rewrite-agent-roles-3) -------------------------------------------

/** The model a row's planner runs on: Fable when flagged `design-fable`, else opus. */
export const plannerModel = (row: { flags?: string[] } | undefined): "fable" | "opus" =>
  row?.flags?.includes("design-fable") ? "fable" : "opus";
/** The flags that put a row's plan pass on Fable (RISA-2677). */
export const PLAN_SKEPTIC_FABLE = ["plan-skeptic-fable", "skeptic-fable", "design-fable"];
/** The flags that put a row's wave code reviews on Fable (RISA-2677). */
export const CODE_SKEPTIC_FABLE = ["code-skeptic-fable", "skeptic-fable", "design-fable"];
/** Has the row any flag that runs one of its sessions on Fable? */
export const fableRow = (row: { flags?: string[] } | undefined): boolean =>
  !!row?.flags?.some((f) => [...PLAN_SKEPTIC_FABLE, ...CODE_SKEPTIC_FABLE].includes(f));
