// The held PRDs in `status` (status-extra.ts's holds parts; RISA-4483: ls.sh started four Nodes for
// them). Loaded only by those parts, and the backlog's modules only once the config below is chosen.
import { configIn } from "../config/config.ts";
import { loadMachineConfig, mainOf, repoEntry } from "../config/machine.ts";

/** A topic's row, as `prd list` gives it: what the holds read. */
type HeldRow = { topic: string; flags: string[]; state: string; held?: { date: string; why: string } };

/** What a reason starts with that differs a row: "<who>, YYYY-MM-DD: " or "follows <topic>: ". */
const META = /^(?:[^,:]+, \d{4}-\d{2}-\d{2}|follows \S+)(?: \([^)]*\))?:\s+(?=\S)/;

/**
 * The held topics of ROWS under a `Holds` heading, one line each with its hold's date and
 * reason when it has one (HELDTEXT, registry.ts's); "" with none. SHORT (RISA-1956): holds
 * whose reason is the same once META is dropped print as one line, `<reason>, <n>: <topic>,
 * <topic>…`; any other keeps its line, cut to about 100 characters. Pure.
 */
export function holdsText(rows: HeldRow[], heldText: (r: HeldRow) => string, short = false): string {
  const held = rows.filter((r) => r.flags.includes("hold") && r.state !== "done");
  const line = (r: HeldRow) => `${r.topic}: on hold${r.held ? ` since ${heldText(r)}` : ""}`;
  let lines = held.map(line);
  if (short) {
    const groups = new Map<string, HeldRow[]>();
    for (const r of held) {
      const key = (r.held?.why ?? "").replace(META, "") || `\0${r.topic}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const cut = (s: string) => (s.length > 100 ? `${s.slice(0, 99).trimEnd()}…` : s);
    lines = [...groups].map(([reason, same]) =>
      same.length > 1
        ? `${reason}, ${same.length}: ${same.map((r) => r.topic).join(", ")}`
        : cut(same.map(line).join("")),
    );
  }
  return lines.length ? `Holds\n${lines.map((l) => `  ${l}\n`).join("")}` : "";
}

/**
 * The config `risa backlog` would take from MAIN, as backlog-config.sh chooses it: the main
 * checkout's when the machine config lists it and RISA_CONFIG is unset or only found
 * (RISA_CONFIG_FOUND); null: RISA_CONFIG stays as it is. Throws on a listed checkout with none.
 */
export function backlogConfig(env: NodeJS.ProcessEnv, main: string | null): string | null {
  if (env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND) return null;
  if (!main || !repoEntry(loadMachineConfig({ env }), main)) return null;
  const found = configIn(main);
  if (!found) throw new Error(`no project config in ${main}`);
  return found;
}

/**
 * The holds part, read in this process. The backlog reads its config from the environment and
 * its repo from the working folder, so both are the main checkout's for the read alone.
 */
export async function holdsPart(env: NodeJS.ProcessEnv, short = false): Promise<string> {
  const main = env.RISA_MAIN || mainOf(process.cwd());
  const config = backlogConfig(env, main);
  const cwd = process.cwd();
  const { RISA_CONFIG, RISA_CONFIG_FOUND } = process.env;
  try {
    if (main) process.chdir(main);
    if (config) {
      process.env.RISA_CONFIG = config;
      // Chosen, not found from the current folder: config.ts never trades it for another's.
      delete process.env.RISA_CONFIG_FOUND;
    }
    const { prdRows } = await import("../../backlog/backlog-cli.ts");
    const { heldText } = await import("../../backlog/registry.ts");
    return holdsText(await prdRows(), heldText, short);
  } finally {
    process.chdir(cwd);
    if (RISA_CONFIG !== undefined) process.env.RISA_CONFIG = RISA_CONFIG;
    else delete process.env.RISA_CONFIG;
    if (RISA_CONFIG_FOUND !== undefined) process.env.RISA_CONFIG_FOUND = RISA_CONFIG_FOUND;
  }
}
