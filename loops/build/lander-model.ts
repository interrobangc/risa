// The model of a topic's orchestrator (fix-lander, PRD _The orchestrator's model_, RISA-1884):
// one pure answer for both places that open one (the dispatcher's start and its reopen).
//
//   orchestratorModel({ when, row, config, machine, record }) -> string
//
// In this order: a session record with `landerBack` set (a wave handed back, set by the
// lander's tick, cleared by `risa lander start`) gives the usual one, whatever the row and the keys
// say; else, for a row with the `lander` flag, the project's `lander.model`, else the
// machine's `sessions.landerModel`, else the usual one; for any other row, or none, the record's
// model, else the usual one. A row's other flags go in as they are: one that names the session's
// model (`builder-fable`, RISA-5141) counts on a row without `lander`, before the record's model.
// The model is agent roles' (roles/table.ts): this turns a row, a record and the two keys into
// its facts. A row or a config that can't be read is passed as
// null and gives today's answer.
import { landerModelOf } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { describe } from "../roles/door.ts";
import type { RoleFacts } from "../roles/door.ts";

/** A model name as a key holds one: a non-empty string, else undefined. */
const nameOr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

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

/** Whether FLAGS hold FLAG, which may carry words after its name. */
const flagged = (flags: readonly string[], flag: string) => flags.some((f) => f.split(/\W/, 1)[0] === flag);

/**
 * The model a setting names for a lander topic's orchestrator (the project's `lander.model`, else the
 * machine's `sessions.landerModel`), or undefined: the row has no `lander` flag, its wave was handed
 * back, or neither key is set. A start asks which program runs it (sessions' programFor).
 */
export function landerSetting({
  row,
  config,
  machine,
  record,
}: {
  row?: unknown;
  config?: unknown;
  machine?: import("../config/machine.ts").Machine | null;
  record?: { landerBack?: number } | null;
}): string | undefined {
  if (record?.landerBack != null || !flagged(flagsOf(row), "lander")) return undefined;
  const lander = config && typeof config === "object" ? (config as any).lander : undefined;
  return nameOr(lander?.model) ?? nameOr(landerModelOf(machine));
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
          flags: flagsOf(row),
          configured: nameOr(lander?.model) ?? nameOr(landerModelOf(machine)),
          recorded: { provider: DEFAULT_PROGRAM, model: nameOr(record?.model) },
        };
  return describe("prd", { when, ...facts }).model.claude ?? "";
}
