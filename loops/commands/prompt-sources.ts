// What build's prompts are handed of other areas (loops/build/PAGE.md): landing's side projects, and the
// dispatcher's hold on a topic and how it words a command. Each loads its area on the call, so a prompt loads
// only what its kind needs.
import { fileURLToPath } from "node:url";
import { sh } from "../shared/shell-word.ts";
import type { SliceSources, TopicSources } from "../build/door.ts";

export const promptSources: SliceSources & TopicSources = {
  sideOf: async (repo, { home, topic, env }) => {
    const { projectNamed, sideNames } = await import("../landing/door.ts");
    const side = projectNamed(repo, { env });
    if (!side.ok) return { refusal: (side as { refusal: string }).refusal };
    return { main: side.main, config: side.config, names: sideNames(home, topic, side.config) };
  },
  landerHolds: async (topic, { env, cwd }) =>
    (await import("../dispatch/lander-store.ts")).hasMarker(topic, { env: env as NodeJS.ProcessEnv, cwd }),
  planChecker: async () => sh(fileURLToPath(new URL("../check-plan.mjs", import.meta.url))),
};
