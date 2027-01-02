// The flags of a topic's row that choose its planner's and its builder's model (roles/table.ts), read for a
// start, which goes on when they can't be.
import { rowFlags } from "./builder-topic.ts";

/** TOPIC's row's flags in MAIN's live registry (CONFIG: default loadConfig's; FINISHED: else its archived row's); null, said on stderr, when it can't be read. */
export function flagsOrNull(
  topic: string,
  main: string,
  {
    config,
    env = process.env,
    finished,
  }: { config?: Record<string, any>; env?: NodeJS.ProcessEnv; finished?: boolean } = {},
): string[] | null {
  try {
    return rowFlags(topic, main, env, config, { finished });
  } catch (e) {
    // fallback: an unread row is told apart from one with no flags, and leaves the model as it is
    console.error(
      `planner-model: ${topic}'s row didn't read, so its flags don't count: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}
