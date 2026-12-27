// The facts the courier needs (messaging's CourierFacts): this machine's projects by its config, the claims' holders
// from the hub's own table, and the sessions' part (sessions' chatFacts).
import { join } from "node:path";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { CourierFacts } from "../messaging/door.ts";
import { topicOfName } from "../roles/door.ts";
import { chatFacts, sessionsDirOf } from "../sessions/door.ts";
import type { Db } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";

/** How long the projects are taken as read. */
const PROJECTS_MS = 30_000;
type Project = { project: string; folder: string };

/** The machine config's projects; one whose config doesn't load is told and left out. */
function readProjects(env: NodeJS.ProcessEnv, log: (line: string) => void): Project[] {
  return (loadMachineConfig({ env })?.repos ?? []).flatMap(({ path }) => {
    try {
      const { config } = loadConfig({ path: configIn(path) ?? join(path, CONFIG_NAME), env });
      return [{ project: storeNameOf(config), folder: sessionsDirOf(path) }];
    } catch (e) {
      log(`${path} is left out: its config doesn't load: ${e instanceof Error ? e.message : e}`);
      return [];
    }
  });
}

/** The machine whose running claim holds NAME's topic, an orchestrator's or a planner's, by the hub's CLAIMS. */
const holderIn =
  (claims: { project: string; topic: string; machine: string; state: string }[]) =>
  (project: string, name: string) => {
    const topic = topicOfName(name, "prd") ?? topicOfName(name, "plan");
    const held = (c: (typeof claims)[number]) =>
      c.project === project && c.topic === topic && c.state === "running";
    return (topic && claims.find(held)?.machine) || null;
  };

export function courierFacts({
  env = process.env,
  log,
}: {
  env?: NodeJS.ProcessEnv;
  log: (line: string) => void;
}): CourierFacts {
  let read: { at: number; projects: Project[] } | null = null;
  return {
    ...chatFacts(),
    machine: machineName(env),
    projects() {
      if (!read || Date.now() - read.at >= PROJECTS_MS)
        read = { at: Date.now(), projects: readProjects(env, log) };
      return read.projects;
    },
    holders: async (db: Db) => holderIn((await OPS["claims.list"](db, null)).claims),
  };
}
