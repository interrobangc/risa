// The model and the program a standing session of the main checkout opens again on: the opener's own choice
// (open-choice.ts, the inbox arm), which the dispatcher's keep-alive reads before an open (RISA-5613).
import type { Machine } from "../config/machine.ts";
import { adapterFor } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import { programFor } from "./program-choice.ts";

type Recorded = { model?: string; cli?: string };

/** The inbox session's: the model the machine's setting names (`asked`, "" for none), and the one it then opens on. */
export function inboxModel(machine: Machine | null | undefined): { asked: string; model: string } {
  const configured = machine?.sessions?.inboxModel;
  return {
    asked: configured ?? "",
    model: describe("inbox", { when: "open", configured }).model.claude ?? "",
  };
}

/** Any other's, of KIND by its RECORD: it stays on its record's program; TOOLS, the tender's setting. */
export function keptStart(
  kind: string,
  record: Recorded,
  { env, tools = null }: { env: NodeJS.ProcessEnv; tools?: string | null },
) {
  const program = adapterFor(programFor({ role: null, recorded: record }).cli);
  const gets = describe(kind, {
    when: "reopen",
    tools,
    configured: kind === "tender" ? env.RISA_TENDER_MODEL : null,
    recorded: { provider: program.id, model: record.model },
  });
  return { program, gets, model: gets.model[program.id] };
}

/** The model the session of KIND opens again on, by its RECORD (null: none yet); null when none is named. */
export const keptModel = (
  kind: string,
  record: Recorded | null,
  { env, machine }: { env: NodeJS.ProcessEnv; machine: Machine | null | undefined },
): string | null =>
  (kind === "inbox" ? inboxModel(machine).model : keptStart(kind, record ?? {}, { env }).model) || null;
