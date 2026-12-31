// The facts the courier needs (messaging's CourierFacts): this machine's projects by its config, the claims' holders
// from the hub's own table, and the sessions' part (sessions' chatFacts).
import { join } from "node:path";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { CourierFacts } from "../messaging/door.ts";
import { chatFacts, sessionsDirOf } from "../sessions/door.ts";
import type { Db } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { claimHolder } from "./claim-holder.ts";
import { projectEnv, reportOnce } from "./report-once.ts";

/** How long the projects are taken as read. */
const PROJECTS_MS = 30_000;
type Project = { project: string; folder: string; main: string };

/** The machine config's projects; one whose config doesn't load is told and left out. */
export function projectsHere({
  env,
  log,
}: {
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
}): Project[] {
  return (loadMachineConfig({ env })?.repos ?? []).flatMap(({ path }) => {
    try {
      const { config } = loadConfig({ path: configIn(path) ?? join(path, CONFIG_NAME), env, peer: true });
      return [{ project: storeNameOf(config), folder: sessionsDirOf(path), main: path }];
    } catch (e) {
      log(`${path} is left out: its config doesn't load: ${e instanceof Error ? e.message : e}`);
      return [];
    }
  });
}

export function courierFacts({
  env = process.env,
  log,
}: {
  env?: NodeJS.ProcessEnv;
  log: (line: string) => void;
}): CourierFacts {
  let read: { at: number; projects: Project[] } | null = null;
  const projects = () => {
    if (!read || Date.now() - read.at >= PROJECTS_MS)
      read = { at: Date.now(), projects: projectsHere({ env, log }) };
    return read.projects;
  };
  return {
    ...chatFacts(),
    machine: machineName(env),
    projects,
    async tellBad(folder, { name, path, why, at }) {
      const main = projects().find((p) => p.folder === folder)?.main;
      if (!main) return;
      const text = `The session ${name} takes no phone chat on ${machineName(env)}, as its chat file can't be read (${why}): ${path}. Its phone messages wait, and one it was given and hadn't answered isn't told of. Every other session goes on. Start the session again, or remove the file once it is over.`;
      const told = { main, env: projectEnv(main, env) };
      await reportOnce(told, { topic: "courier", text, key: `chat file ${path} ${at}` });
    },
    holders: async (db: Db) => {
      const { claims } = await OPS["claims.list"](db, null);
      return (project, name) => claimHolder(() => claims, project, name);
    },
  };
}
