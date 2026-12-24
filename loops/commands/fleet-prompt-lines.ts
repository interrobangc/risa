// `risa fleet prompt-lines`: the backlog prompt's fleet block (promptLines, its words in words.md), from
// the store's last fetched copy only; any failure prints nothing and exits 0, so a render never breaks.
// loops/sessions/standing-prompt.ts starts the command by its front's path.
import { ranksFor } from "../../backlog/door.ts";
import { storeNameOf, toolCommands } from "../config/config.ts";
import { closedIn } from "../scheduling/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { byText } from "../shared/written-by.ts";
import type { Ctx } from "./fleet-args.ts";
import { settingsOf } from "./fleet-text.ts";
import { configAt, fleetOf } from "./fleet-view.ts";
import type { Fleet } from "./fleet-view.ts";

/**
 * The backlog prompt's fleet block. Pure. Empty when FLEET holds no digest; else the
 * fleet rule, then one line of PROJECT's live ranks (closed ones left out) when it has any.
 * CMD is the tool's command (`tool.prd`).
 */
export function promptLines(fleet: Fleet, project: string, cmd: string): string {
  if (!Object.keys(fleet.projects).length) return "";
  const part = (name: string, values: [string, string][]) =>
    fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
      values: new Map(values),
      on: new Set(),
    });
  const lines = [part("rules", [["cmd", cmd]])];
  if (fleet.ranks) {
    const live = closedIn(fleet.ranks, fleet.projects).filter((r) => r.project === project && !r.closed);
    const ids = new Set(live.map((r) => r.id));
    const mine = ranksFor(fleet.ranks, project).filter((r) => ids.has(r.id));
    if (mine.length) {
      const entries = mine.map((r) =>
        part("rank", [
          ["id", r.id],
          ["topic", r.topic ?? "(project)"],
          ["settings", settingsOf(r)],
          ["why", r.why],
          ["source", r.source],
          ["by", byText(r.by)],
        ]),
      );
      lines.push(
        part("project-ranks", [
          ["project", project],
          ["ranks", entries.join("; ")],
        ]),
      );
    }
  }
  return lines.join("\n");
}

/**
 * `prompt-lines`: promptLines from the store's last fetched copy (no network). Any
 * failure, a bad argument too, prints nothing: the prompt renders as without a store.
 */
export function promptLinesVerb({ main, args, env }: Ctx) {
  try {
    if (args.length) return;
    const config = configAt(main, env);
    const text = promptLines(
      fleetOf({ main, env, fetch: false }),
      storeNameOf(config),
      toolCommands(config).prd,
    );
    if (text) console.log(text);
  } catch {
    // nothing: a render never fails on the fleet
  }
}
