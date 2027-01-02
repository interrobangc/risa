// Whether a topic is a builder topic: one session builds it whole, from a plan in parts
// (RISA-4686). The row's flag `builder` says so (the registry's home, as planner-model.ts
// reads it). When the row can't be read, the plan's shape does, parts and no slices
// (slice-fields.ts planKind), so a hub that is down never hands a builder the orchestrator's
// prompt; stderr then says it went by the plan. The topic's prompt (build/topic-prompt.ts)
// and its session's start (sessions/session.sh, which keeps the answer in the record) both ask here.
//
// CLI: node builder-topic.ts <topic> <main checkout>   prints `true` or `false`
import { isMain } from "../shared/is-main.mjs";
import { branchKinds, loadConfig, loadConfigOrExit } from "../config/config.ts";
import { planText } from "./plan-home.ts";
import { planKind } from "./slice-fields.ts";
import { backlogDoor } from "./on-call.ts";

/**
 * TOPIC's row flags from MAIN's live registry (CONFIG: default loadConfig's), [] with no such row or no registry.
 * FINISHED: with no live row, its archived one's. Throws when what it asks can't be read.
 */
export function rowFlags(
  topic: string,
  main: string,
  env: NodeJS.ProcessEnv,
  config: Record<string, any> = loadConfig({ env }).config,
  { finished = false }: { finished?: boolean } = {},
): string[] {
  const read = backlogDoor().readBacklog(config, main, { env });
  if (read.oldTable()) throw new Error("the PRD table is in the old prose form");
  const rowIn = (rows: { topic: string; flags: string[] }[]) => rows.find((r) => r.topic === topic);
  const live = rowIn(read.topics());
  if (live || !finished) return live?.flags ?? [];
  return (
    rowIn(backlogDoor().readBacklog(config, main, { env, archived: true }).archivedTopics())?.flags ?? []
  );
}

/**
 * TOPIC's row flags in MAIN's registry, none when it can't be read, and whether it is a builder topic:
 * by them, else by its plan's shape.
 */
export function topicFlags(
  topic: string,
  main: string,
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): { flags: string[]; builder: boolean } {
  try {
    const flags = rowFlags(topic, main, env);
    return { flags, builder: flags.includes("builder") };
  } catch (e) {
    const { config } = loadConfig({ env });
    const branch = branchKinds(config).branch("prd", topic);
    let plan = "";
    try {
      plan = planText(config, main, topic, "plan", { ref: branch, env }) ?? "";
    } catch (e) {
      console.error(
        `builder-topic: ${topic}'s plan can't be read: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    const builder = planKind(plan) === "part";
    const why = e instanceof Error ? e.message : String(e);
    console.error(
      `builder-topic: ${topic}'s row can't be read (${why}); ${
        !plan
          ? "nor can its plan, so it is taken as no builder topic"
          : `by its plan it is ${builder ? "a builder topic" : "no builder topic"}`
      }`,
    );
    return { flags: [], builder };
  }
}

/** Whether TOPIC is a builder topic. */
export const builderTopic = (topic: string, main: string, opts: { env?: NodeJS.ProcessEnv } = {}): boolean =>
  topicFlags(topic, main, opts).builder;

if (isMain(import.meta.url)) {
  loadConfigOrExit("builder-topic");
  const [topic, main] = process.argv.slice(2);
  if (!topic || !main) {
    console.error("usage: builder-topic.ts <topic> <main checkout>");
    process.exit(2);
  }
  console.log(String(builderTopic(topic, main)));
}
