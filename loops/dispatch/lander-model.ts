// The model of a topic's orchestrator (fix-lander, PRD _The orchestrator's model_, RISA-1884):
// one pure answer for both places that open one (the dispatcher's start and its reopen).
//
//   orchestratorModel({ when, row, config, machine, record }) -> string
//
// In this order: a session record with `landerBack` set (a wave handed back, set by the
// lander's tick, cleared by `risa lander start`) gives the usual one, whatever the row and the keys
// say; else, for a row with the `lander` flag, the project's `lander.model`, else the
// machine's `sessions.landerModel`, else the usual one; for any other row, or none, the record's
// model, else the usual one. The model is agent roles' (roles/table.ts): this turns a row, a
// record and the two keys into its facts. A row or a config that can't be read is passed as
// null and gives today's answer.
import { landerModelOf } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { describe } from "../roles/door.ts";
import type { RoleFacts } from "../roles/door.ts";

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
  when,
  row,
  config,
  machine,
  record,
}: {
  /** Whether it is started, or opened again. */
  when: "open" | "reopen";
  row?: unknown;
  config?: unknown;
  machine?: import("../config/machine.ts").Machine | null;
  record?: { model?: string; landerBack?: number } | null;
}): string {
  const lander = config && typeof config === "object" ? (config as any).lander : undefined;
  const facts: Omit<RoleFacts, "when"> =
    record?.landerBack != null
      ? {}
      : {
          flags: flagged(row) ? ["lander"] : [],
          configured: nameOr(lander?.model) ?? nameOr(landerModelOf(machine)),
          recorded: { provider: DEFAULT_PROGRAM, model: nameOr(record?.model) },
        };
  return describe("prd", { when, ...facts }).model.claude ?? "";
}
