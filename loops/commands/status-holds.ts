// The held PRDs in `status` (status-extra.ts's holds parts; RISA-4483: ls.sh started four Nodes for
// them). Loaded only by those parts.
import { mainOf } from "../config/machine.ts";
import { backlogConfig } from "./backlog-config.ts";

/** A topic's row, as `prd list` gives it: what the holds read. */
type HeldRow = { topic: string; flags: string[]; state: string; held?: { date: string; why: string } };

/** What a reason starts with that differs a row: "<who>, YYYY-MM-DD: " or "follows <topic>: ". */
const META = /^(?:[^,:]+, \d{4}-\d{2}-\d{2}|follows \S+)(?: \([^)]*\))?:\s+(?=\S)/;

/**
 * The held topics of ROWS under a `Holds` heading, one line each with its hold's date and
 * reason when it has one (HELDTEXT, the backlog's); "" with none. SHORT (RISA-1956): holds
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

/** The holds part, read in this process, by the main checkout's config and in its folder. */
export async function holdsPart(env: NodeJS.ProcessEnv, short = false): Promise<string> {
  const main = env.RISA_MAIN || mainOf(process.cwd());
  const here = main ?? process.cwd();
  const chosen = backlogConfig(env, main);
  const readEnv = { ...process.env };
  if (chosen) {
    readEnv.RISA_CONFIG = chosen;
    // Chosen, not found from the current folder: config.ts never trades it for another's.
    delete readEnv.RISA_CONFIG_FOUND;
  }
  const { heldText, prdRows } = await import("../../backlog/door.ts");
  const { storeTopics } = await import("../planning/plan-home.ts");
  const { areasIn } = await import("../context-map.ts");
  const { configPath, loadConfig } = await import("../config/config.ts");
  const config = loadConfig({ path: configPath(readEnv, here), env: readEnv });
  const { rows, notices } = prdRows(config, here, { env: readEnv, planned: storeTopics, areas: areasIn });
  if (notices.length) (await import("../asks/backlog-notices.ts")).sendNotices(notices);
  return holdsText(rows, heldText, short);
}
