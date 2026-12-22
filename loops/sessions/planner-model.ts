// The model a topic's planner opens on: what agent roles says for its registry row's flags
// (roles/table.ts). `plan` and the opener ask here. The registry is read through the backlog's
// home (backlog/backlog-home.ts): the inbox store's copy with `inbox.planning`, else the main
// checkout's file.
//
// CLI: node planner-model.ts <topic> <main checkout>   prints the model
import { isMain } from "../shared/is-main.mjs";
import { loadConfig } from "../config/config.ts";
import { backlogText } from "../../backlog/backlog-home.ts";
import { parseRegistry } from "../../backlog/registry.ts";
import { describe } from "../roles/door.ts";

/**
 * TOPIC's row's flags in MAIN's live registry; none when it can't be read.
 * @param main the project's main checkout
 * @param opts the config (default: loadConfig's) and the env the store's clones are found by
 */
export function plannerFlags(
  topic: string,
  main: string,
  {
    config,
    env = process.env,
  }: { config?: Record<string, any>; env?: Record<string, string | undefined> } = {},
): string[] {
  try {
    const text = backlogText(config ?? loadConfig({ env }).config, main, { env });
    const registry = text === null ? null : parseRegistry(text);
    if (registry?.format !== "new") return [];
    return registry.rows.find((r) => r.topic === topic)?.flags ?? [];
  } catch (e) {
    // fallback: an unread row has no flags, so the planner's usual model, said aloud
    console.error(
      `planner-model: ${topic}'s row didn't read, so its flags don't count: ${e instanceof Error ? e.message : String(e)}`,
    );
    return [];
  }
}

/** The Claude model TOPIC's planner opens on, fresh or again, from MAIN's live registry. */
export const plannerModelFor = (...args: Parameters<typeof plannerFlags>): string =>
  describe("plan", { when: "open", flags: plannerFlags(...args) }).model.claude ?? "";

if (isMain(import.meta.url)) {
  const [topic, main] = process.argv.slice(2);
  if (!topic || !main) {
    console.error("usage: planner-model.ts <topic> <main checkout>");
    process.exit(2);
  }
  console.log(plannerModelFor(topic, main));
}
