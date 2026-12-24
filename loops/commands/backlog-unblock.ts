// `risa backlog unblock [--dry-run] [--json] [--tell]` (RISA-1268, RISA-3903): the backlog says what
// its blocked items wait for, dispatch gathers those states, and the backlog flips the items whose
// wait is over, in one write. `--tell` then sends one message naming them. Loaded only for it.
import { createRequire } from "node:module";
import { send } from "./message-send.ts";
import { storeNameOf } from "../config/config.ts";
import { waitStates } from "../dispatch/door.ts";
import type { Resolved, WordRun } from "../../backlog/door.ts";

const require = createRequire(import.meta.url);
/** The fleet's digests, loaded only when another project's item is waited for. */
const fleetView = (): typeof import("../fleet/fleet-view.ts") => require("../fleet/fleet-view.ts");

/** R's state as the command has always printed it: a wait that ended with no go is met when it was answered. */
const printed = ({ state, seen }: Pick<Resolved, "state" | "seen">) =>
  state !== "parked" ? state : seen === "parked" ? "met" : "dropped";

/** F's note without its first word. */
const why = (f: Resolved) => (f.note as string).replace(/^unblocked: /, "");

/** One message naming the FLIPPED items, by where each went. */
function tellText(flipped: Resolved[]): string {
  const named = (to: string) =>
    flipped
      .filter((f) => f.to === to)
      .map((f) => `${f.id} (${why(f)})`)
      .join(", ");
  const [triaged, inbox] = [named("triaged"), named("inbox")];
  return [
    triaged && `unblocked, back to triaged: ${triaged}`,
    inbox && `unblocked with no go, in the inbox for you to triage: ${inbox}`,
  ]
    .filter(Boolean)
    .join("; ");
}

export async function unblock(w: WordRun): Promise<void> {
  const { config, main, opts } = w;
  const dry = !!opts["dry-run"];
  const blocked = await w.unblocking();
  const { states, warnings } = waitStates(main, {
    waits: blocked.waits,
    prefix: blocked.prefix,
    fleetOf: () => fleetView().fleetOf({ main }),
  });
  for (const warning of warnings) console.error(`backlog: unblock: ${warning}`);
  const items = blocked.unblock(states, { dry });
  const flips = items.filter((i) => i.flip);
  let told: string | null = null;
  if (opts.tell && flips.length && !dry) {
    try {
      told = send({ main, project: storeNameOf(config), text: tellText(flips), session: "backlog" });
    } catch (e) {
      console.error(`backlog: unblock: not told: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (opts.json)
    return console.log(
      JSON.stringify({
        dryRun: dry,
        items: items.map(({ flip, ...r }) => ({ ...r, state: printed(r), flipped: flip && !dry })),
        warning: warnings.join("; ") || null,
        told,
      }),
    );
  for (const f of flips) console.log(`${f.id} ${dry ? "would unblock" : "unblocked"}: ${why(f)}`);
  if (!flips.length)
    console.log(`nothing to unblock${items.length ? ` (${items.length} still blocked)` : ""}`);
  if (told) console.log(told);
}
