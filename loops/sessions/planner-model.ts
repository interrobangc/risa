// The model a topic's planner runs on: Fable for a registry row flagged
// `design-fable`, else opus. `plan`, the opener and the dispatcher all ask here. The
// registry is read through the backlog's door.
//
// CLI: node planner-model.ts <topic> <main checkout>   prints the model
import { isMain } from "../shared/is-main.mjs";
import { loadConfig } from "../config/config.ts";
import "../config/config-or-exit.ts";
import { plannerModel, readBacklog } from "../../backlog/door.ts";

export { plannerModel };

/**
 * The planner's model for TOPIC, from MAIN's live registry; opus when it can't be read.
 * @param main the project's main checkout
 * @param opts the config (default: loadConfig's) and the env the store's clones are found by
 */
export function plannerModelFor(
  topic: string,
  main: string,
  {
    config,
    env = process.env,
  }: { config?: Record<string, any>; env?: Record<string, string | undefined> } = {},
) {
  try {
    const rows = readBacklog(config ?? loadConfig({ env }).config, main, { env }).topics();
    return plannerModel(rows.find((r) => r.topic === topic));
  } catch {
    return plannerModel(undefined);
  }
}

if (isMain(import.meta.url)) {
  const [topic, main] = process.argv.slice(2);
  if (!topic || !main) {
    console.error("usage: planner-model.ts <topic> <main checkout>");
    process.exit(2);
  }
  console.log(plannerModelFor(topic, main));
}
