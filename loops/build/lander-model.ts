// What a topic's row, its orchestrator's record and the two keys (the project's `lander.model`, the machine's
// `sessions.landerModel`) say of the model that orchestrator runs on (fix-lander, PRD _The orchestrator's
// model_, RISA-1884): the facts sessions' startChoice takes, for every place that opens one. Which of them wins
// is agent roles' answer (roles/table.ts), never decided here.
import { landerModelOf } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";

/** A model name as a key holds one: a non-empty string, else undefined. */
const nameOr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Whether FLAG is the lander's; a row's flag may carry words after its name. */
const isLander = (flag: string) => /^lander\b/.test(flag);

/**
 * The row's flags: its `flags` list as the backlog prints it, and `lander` where the row carries
 * it as lander.ts reads it (`lander: true`).
 */
function flagsOf(row: unknown): string[] {
  if (!row || typeof row !== "object") return [];
  const r = row as { lander?: unknown; flags?: unknown };
  const flags = Array.isArray(r.flags) ? r.flags.map(String) : [];
  return r.lander === true ? ["lander", ...flags] : flags;
}

/**
 * The facts of an orchestrator's start: its ROW's flags, the setting that names a lander's model and its RECORD.
 * ROW null: it wasn't read, and nor are its flags. CONFIG null: it didn't load, so whether a lander row's setting
 * still names a model isn't known, unless the machine's does. With neither key set a lander row is as any other.
 * A record with `landerBack` (a wave handed back, set by the lander's tick, cleared by `risa lander start`) goes
 * back to the usual model: only a model asked for outlasts it.
 */
export function settingFacts<R extends { modelBy?: unknown; landerBack?: unknown }>({
  row,
  config,
  machine,
  record,
}: {
  row?: unknown;
  config?: unknown;
  machine?: Machine | null;
  record?: R | null;
}): { flags: string[] | null; configured?: string; record: R | null } {
  const its = record ?? null;
  if (its?.landerBack != null) return { flags: [], record: its.modelBy === "asked" ? its : null };
  if (row === null) return { flags: null, record: its };
  const flags = flagsOf(row);
  const lander = config && typeof config === "object" ? (config as any).lander : undefined;
  const configured = nameOr(lander?.model) ?? nameOr(landerModelOf(machine));
  if (configured) return { flags, configured, record: its };
  if (config === null && flags.some(isLander)) return { flags: null, record: its };
  return { flags: flags.filter((f) => !isLander(f)), record: its };
}
