// The model and the program a standing session of the main checkout opens again on: the opener's own choice
// (open-choice.ts, the inbox arm), which the dispatcher's keep-alive reads before an open (RISA-5613).
import type { Machine } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { adapterFor } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import type { SessionRecord } from "./record.ts";
import { startChoice } from "./start-choice.ts";

type Recorded = Pick<SessionRecord, "model" | "modelBy" | "cli">;

/** The inbox session's: the model the machine's setting names (`asked`, "" for none), and the one it then opens on. */
export function inboxModel(machine: Machine | null | undefined): { asked: string; model: string } {
  const configured = machine?.sessions?.inboxModel;
  return {
    asked: configured ?? "",
    model: describe("inbox", { when: "open", configured }).model.claude ?? "",
  };
}

/** Any other's, of KIND by its RECORD, or on the model ASKED for now; TOOLS, the tender's setting; BY, who chose the model. */
export function keptStart(
  kind: string,
  record: Recorded,
  {
    env,
    tools = null,
    asked = null,
  }: { env: NodeJS.ProcessEnv; tools?: string | null; asked?: string | null },
) {
  const configured = kind === "tender" ? env.RISA_TENDER_MODEL : null;
  const choice = startChoice({ kind, when: "reopen", record, configured, asked });
  const { only } = describe(kind, { when: "reopen", tools }).tools[DEFAULT_PROGRAM] ?? {};
  return { program: adapterFor(choice), only, model: choice.model, by: choice.by };
}

/** The model the session of KIND opens again on, by its RECORD (null: none yet); null when none is named. */
export const keptModel = (
  kind: string,
  record: Recorded | null,
  { env, machine }: { env: NodeJS.ProcessEnv; machine: Machine | null | undefined },
): string | null =>
  (kind === "inbox" ? inboxModel(machine).model : keptStart(kind, record ?? {}, { env }).model) || null;
