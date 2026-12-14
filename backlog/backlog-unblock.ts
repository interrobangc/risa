// `risa backlog unblock` (RISA-3903): each blocked item whose wait landed or was dropped,
// back to triaged with a note, in one write (the pass is unblock.mjs's); other projects'
// waits read from the fleet's digests. backlog-cli.ts loads this module only for unblock,
// and unblock loads the pass, the fleet's digest reader and the message sender.
import * as amend from "./amend.mjs";
import * as fmt from "./format.mjs";
import { containment } from "./backlog-shared.ts";
import { read, readArchive } from "./backlog-store-io.ts";
import { write } from "./backlog-store-commit.ts";
import { by } from "./backlog-filing.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Opts } from "./backlog-filing.ts";

type Item = import("./format.mjs").Item;

/** The pass, the fleet's digest reader and the message sender, loaded for unblock. */
interface Unblocking {
  crossProject: typeof import("./unblock.mjs").crossProject;
  prefixOf: typeof import("./unblock.mjs").prefixOf;
  unblockPlan: typeof import("./unblock.mjs").unblockPlan;
  fleetOf: (o: { main: string }) => { store: string | null; projects: Record<string, any> };
  send: (m: { main: string; project: string; text: string; session: string }) => string;
  storeNameOf: (config: BacklogRun["config"]) => string;
}

/**
 * Other projects' digests, through the fleet's reader (whatever serves them); none when
 * no blocked item waits on another project. A reader that fails, no store, or no digest
 * for a waited-on project (a store that couldn't be fetched reads as none): one warning,
 * and those waits stay unknown.
 */
function fleetDigests(
  run: BacklogRun,
  u: Unblocking,
  items: { waits?: string; status: string }[],
): { digests: Record<string, any>; warning: string | null } {
  const prefixes = [
    ...new Set(
      items
        .filter((i) => i.status === "blocked" && i.waits && u.crossProject(i.waits, fmt.IDS.prefix))
        .map((i) => String(i.waits).replace(/-\d+$/, "")),
    ),
  ];
  if (!prefixes.length) return { digests: {}, warning: null };
  const unknown = "other projects' waits stay unknown";
  let fleet;
  try {
    fleet = u.fleetOf({ main: run.mainCheckout });
  } catch (e) {
    const why = String(e instanceof Error ? e.message : e).split("\n")[0];
    return { digests: {}, warning: `the fleet's digests can't be read (${why}): ${unknown}` };
  }
  if (fleet.store === null) return { digests: {}, warning: `no inbox store: ${unknown}` };
  const seen = new Set(
    Object.values(fleet.projects).map((d: { items?: { prefix?: string } } | null) =>
      u.prefixOf(d?.items?.prefix),
    ),
  );
  const missing = prefixes.filter((p) => !seen.has(p));
  const warning = missing.length
    ? `no fleet digest names ${missing.join(", ")} (the store ${fleet.store} couldn't be read, or that project writes none): their waits stay unknown`
    : null;
  return { digests: fleet.projects, warning };
}

/** The items, archive included, with their derived statuses, for waitState's `own`. */
function ownWithStatuses(run: BacklogRun, items: Item[]): { id: string; status: string }[] {
  const all = [...items, ...(readArchive(run, { lenient: true })?.items ?? [])];
  const status = containment(run, false);
  status.prime(all);
  return all.map((i) => ({ id: i.id, status: status(i) }));
}

/**
 * `unblock`: every blocked item whose wait is met or dropped to triaged, with its note,
 * in one write; nothing to flip writes nothing. `--tell`, once the write committed: one
 * message to the project's backlog session naming them.
 */
export async function unblock(run: BacklogRun, opts: Opts): Promise<void> {
  const peers = await import("../loops/fleet/peers.mjs");
  const u: Unblocking = {
    ...(await import("./unblock.mjs")),
    fleetOf: peers.fleetOf,
    send: (await import("../loops/asks/message.mjs")).send,
    storeNameOf: peers.storeNameOf,
  };
  const before = read(run).items;
  const { digests, warning } = fleetDigests(run, u, before);
  if (warning) console.error(`backlog: unblock: ${warning}`);
  const planOf = (items: Item[]) =>
    u.unblockPlan(items, { own: ownWithStatuses(run, items), digests, prefix: fmt.IDS.prefix });
  let plan = planOf(before);
  if (plan.flips.length && !opts["dry-run"]) {
    plan = write(
      run,
      "unblock",
      (p: ReturnType<typeof planOf>) => ({
        ids: p.flips.map((f) => f.id),
        text: `unblock ${amend.idList(p.flips.map((f) => f.id))}`,
      }),
      (b) => {
        // Again under the lock: what changed since the first read counts.
        const p = planOf(b.items);
        const { by: who, date } = by(run);
        for (const f of p.flips) {
          const it = fmt.find(b, f.id);
          fmt.setField(it, "status", "triaged");
          fmt.addNote(it, { text: f.note as string, by: who, date });
        }
        return p;
      },
    );
  }
  const flipped = opts["dry-run"] ? [] : plan.flips;
  let told = null;
  if (opts.tell && flipped.length) {
    const text = `unblocked ${flipped.length === 1 ? "item" : "items"}, back to triaged: ${flipped
      .map((f) => `${f.id} (${(f.note as string).replace(/^unblocked: /, "")})`)
      .join(", ")}`;
    try {
      told = u.send({ main: run.mainCheckout, project: u.storeNameOf(run.config), text, session: "backlog" });
    } catch (e) {
      console.error(`backlog: unblock: not told: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (opts.json)
    return console.log(
      JSON.stringify({
        dryRun: !!opts["dry-run"],
        items: plan.items.map(({ flip, ...r }) => ({ ...r, flipped: flip && !opts["dry-run"] })),
        warning,
        told,
      }),
    );
  const verb = opts["dry-run"] ? "would unblock" : "unblocked";
  for (const f of plan.flips)
    console.log(`${f.id} ${verb}: ${(f.note as string).replace(/^unblocked: /, "")}`);
  if (!plan.flips.length) {
    const held = plan.items.length;
    console.log(`nothing to unblock${held ? ` (${held} still blocked)` : ""}`);
  }
  if (told) console.log(told);
}
