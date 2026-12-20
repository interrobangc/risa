// Whether a topic is a builder topic: one session builds it whole, from a plan in parts
// (RISA-4686). The row's flag `builder` says so (the registry's home, as planner-model.ts
// reads it). When the row can't be read, the plan's shape does, parts and no slices
// (slice-fields.ts planKind), so a hub that is down never hands a builder the orchestrator's
// prompt; stderr then says it went by the plan. The topic's prompt (prompts/orchestrator.sh)
// and its session's start (session.sh, which keeps the answer in the record) both ask here.
//
// CLI: node builder-topic.ts <topic> <main checkout>   prints `true` or `false`
import { isMain } from "../shared/is-main.mjs";
import { branchKinds, loadConfig, planningStore } from "../config/config.ts";
import { backlogText } from "../../backlog/backlog-home.ts";
import { parseRegistry } from "../../backlog/registry.ts";
import { planAt } from "../landing/landed.ts";
import { planKind } from "../prompts/slice-fields.ts";

/** TOPIC's row flags from MAIN's live registry, [] with no such row or no registry. Throws when it can't be read. */
export function rowFlags(topic: string, main: string, env: NodeJS.ProcessEnv): string[] {
  const text = backlogText(loadConfig({ env }).config, main, { env });
  const registry = text === null ? null : parseRegistry(text);
  if (registry?.format === "old") throw new Error("the PRD table is in the old prose form");
  return registry?.format === "new" ? (registry.rows.find((r) => r.topic === topic)?.flags ?? []) : [];
}

/** Whether TOPIC is a builder topic, by its row in MAIN's registry, else by its plan's shape. */
export function builderTopic(
  topic: string,
  main: string,
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): boolean {
  try {
    return rowFlags(topic, main, env).includes("builder");
  } catch (e) {
    const { config } = loadConfig({ env });
    const branch = branchKinds(config).branch("prd", topic);
    const plan = planAt(main, branch, topic, planningStore(config) !== null);
    const builder = planKind(plan) === "part";
    const why = e instanceof Error ? e.message : String(e);
    console.error(
      `builder-topic: ${topic}'s row can't be read (${why}); ${
        !plan
          ? "nor can its plan, so it is taken as no builder topic"
          : `by its plan it is ${builder ? "a builder topic" : "no builder topic"}`
      }`,
    );
    return builder;
  }
}

if (isMain(import.meta.url)) {
  const [topic, main] = process.argv.slice(2);
  if (!topic || !main) {
    console.error("usage: builder-topic.ts <topic> <main checkout>");
    process.exit(2);
  }
  console.log(String(builderTopic(topic, main)));
}
