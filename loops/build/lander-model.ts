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

type Setting = {
  row?: unknown;
  config?: unknown;
  machine?: import("../config/machine.ts").Machine | null;
  record?: { model?: string; landerBack?: number } | null;
};

/**
 * What agent roles is told of a topic's row, record and the two keys: nothing once its wave was handed
 * back; else the row's flags, the model a key names (the project's `lander.model`, else the machine's
 * `sessions.landerModel`) and the recorded one.
 */
function settingFacts({ row, config, machine, record }: Setting): Omit<RoleFacts, "when"> {
  if (record?.landerBack != null) return {};
  const lander = config && typeof config === "object" ? (config as any).lander : undefined;
  return {
    flags: flagsOf(row),
    configured: nameOr(lander?.model) ?? nameOr(landerModelOf(machine)),
    recorded: { provider: DEFAULT_PROGRAM, model: nameOr(record?.model) },
  };
}

/** No model's name: an answer of it followed the setting. */
const ANY_SETTING = "(the setting's)";

/**
 * The model a setting names for a topic's orchestrator when a start takes it, or undefined (no key is
 * set, or the start runs on another model). Whether the setting counts is agent roles' answer, never
 * decided here: it does when the start's model follows whatever the setting names, the role's usual model
 * too (RISA-5433). A start asks which program runs it (sessions' programFor).
 */
export function landerSetting(a: Setting): string | undefined {
  const { configured, ...rest } = settingFacts(a);
  if (!configured) return undefined;
  const { model } = describe("prd", { when: "open", ...rest, configured: ANY_SETTING });
  return model.claude === ANY_SETTING ? configured : undefined;
}

export function orchestratorModel({
  when,
  ...setting
}: Setting & {
  /** Whether it is started, or opened again. */
  when: "open" | "reopen";
}): string {
  return describe("prd", { when, ...settingFacts(setting) }).model.claude ?? "";
}
