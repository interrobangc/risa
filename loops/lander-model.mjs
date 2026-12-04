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
import { landerModelOf } from "./machine.mjs";

/** The model an orchestrator opens on with nothing else to go by. */
export const ORCHESTRATOR_MODEL = "opus";

/** A model name as a key holds one: a non-empty string, else undefined. @param {unknown} v */
const nameOr = (v) => (typeof v === "string" && v !== "" ? v : undefined);

/**
 * Whether the row carries the `lander` flag: as lander.mjs reads it (`lander: true`), or in
 * its `flags` list as the backlog prints it. @param {unknown} row
 */
function flagged(row) {
  if (!row || typeof row !== "object") return false;
  const r = /** @type {{ lander?: unknown, flags?: unknown }} */ (row);
  if (r.lander === true) return true;
  return Array.isArray(r.flags) && r.flags.some((f) => /^lander\b/.test(String(f)));
}

/**
 * @param {{ row?: unknown, config?: unknown, machine?: import("./machine.mjs").Machine | null,
 *   record?: { model?: string, landerBack?: number } | null }} facts
 * @returns {string}
 */
export function orchestratorModel({ row, config, machine, record }) {
  if (record?.landerBack != null) return ORCHESTRATOR_MODEL;
  if (flagged(row)) {
    const lander = config && typeof config === "object" ? /** @type {any} */ (config).lander : undefined;
    return nameOr(lander?.model) ?? nameOr(landerModelOf(machine)) ?? ORCHESTRATOR_MODEL;
  }
  return nameOr(record?.model) ?? ORCHESTRATOR_MODEL;
}
