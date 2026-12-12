// The model of a topic's orchestrator (fix-lander, PRD _The orchestrator's model_, RISA-1884):
// one pure answer for both places that open one (the dispatcher's start and its reopen).
//
//   orchestratorModel({ row, config, machine, record }) -> string
//
// In this order: a session record with `landerBack` set (a wave handed back, set by the
// lander's tick, cleared by `risa lander start`) gives `opus`, whatever the row and the keys
// say; else, for a row with the `lander` flag, the project's `lander.model`, else the
// machine's `sessions.landerModel`, else `opus`; for any other row, or none, the record's
// model, else `opus` (today's answer). A row or a config that can't be read is passed as
// null and gives today's answer.
import { landerModelOf } from "../config/machine.mjs";

/** The model an orchestrator opens on with nothing else to go by. */
export const ORCHESTRATOR_MODEL = "opus";

/** A model name as a key holds one: a non-empty string, else undefined. */
const nameOr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/**
 * Whether the row carries the `lander` flag: as lander.ts reads it (`lander: true`), or in
 * its `flags` list as the backlog prints it.
 */
function flagged(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const r = row as { lander?: unknown; flags?: unknown };
  if (r.lander === true) return true;
  return Array.isArray(r.flags) && r.flags.some((f) => /^lander\b/.test(String(f)));
}

export function orchestratorModel({
  row,
  config,
  machine,
  record,
}: {
  row?: unknown;
  config?: unknown;
  machine?: import("../config/machine.mjs").Machine | null;
  record?: { model?: string; landerBack?: number } | null;
}): string {
  if (record?.landerBack != null) return ORCHESTRATOR_MODEL;
  if (flagged(row)) {
    const lander = config && typeof config === "object" ? (config as any).lander : undefined;
    return nameOr(lander?.model) ?? nameOr(landerModelOf(machine)) ?? ORCHESTRATOR_MODEL;
  }
  return nameOr(record?.model) ?? ORCHESTRATOR_MODEL;
}
