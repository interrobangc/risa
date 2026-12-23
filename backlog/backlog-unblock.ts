// `risa backlog unblock` (RISA-3903): each blocked item whose wait landed or was dropped,
// back to triaged (to the inbox when its ask was dismissed or parked the work, RISA-4570) with a note, in one write (the pass is unblock.ts's); other projects'
// waits read from the fleet's digests, asks' and messages' from their own folders (RISA-4348).
// backlog-cli.ts loads this module only for unblock, and unblock loads the pass, the fleet's
// digest reader, the asks and messages readers and the message sender.
import * as amend from "./storage/amend.ts";
import { join } from "node:path";
import * as fmt from "./items.ts";
import { containment } from "./backlog-shared.ts";
import { current } from "./storage/homes.ts";
import type { Copy } from "./storage/homes.ts";
import { write } from "./storage/write.ts";
import { by } from "./backlog-filing.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Opts } from "./arguments.ts";

type Item = import("./items.ts").Item;

/** The pass, the fleet's digest reader and the message sender, loaded for unblock. */
interface Unblocking {
  crossProject: typeof import("./unblock.ts").crossProject;
  prefixOf: typeof import("./unblock.ts").prefixOf;
  askOrMessage: typeof import("./unblock.ts").askOrMessage;
  messagesById: typeof import("./unblock.ts").messagesById;
  getAsk: (dir: string, id: string) => any;
  listMessages: (dir: string, o: { done?: boolean }) => any[];
  backlogMailbox: (main: string) => string;
  ownMailbox: (main: string) => string;
  unblockPlan: typeof import("./unblock.ts").unblockPlan;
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
        .filter((i) => i.status === "blocked" && i.waits && u.crossProject(i.waits, run.form.ids.prefix))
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

/**
 * The asks and messages blocked items wait on, by id, through the asks and messages
 * modules' readers: asks from the project's asks folder (RISA_ASKS_DIR, else the main
 * checkout's), messages from the backlog session's mailbox, then the project's (done
 * ones too). An id a reader can't find, one both mailboxes list (they number apart), or
 * a reader that fails (one warning; for a mailbox, every message wait), is left out, so
 * its wait stays unknown.
 */
function asksAndMessages(
  run: BacklogRun,
  u: Unblocking,
  items: { waits?: string; status: string }[],
): { asks: Record<string, any>; messages: Record<string, any>; warning: string | null } {
  const waits = items
    .filter((i) => i.status === "blocked" && i.waits)
    .map((i) => u.askOrMessage(i.waits as string))
    .filter((w) => w !== null);
  const asks: Record<string, any> = {};
  const messages: Record<string, any> = {};
  const failed: string[] = [];
  const askIds = [...new Set(waits.filter((w) => w.kind === "a").map((w) => w.key))];
  if (askIds.length) {
    const dir = process.env.RISA_ASKS_DIR || join(run.mainCheckout, ".loops", ".asks");
    for (const id of askIds) {
      try {
        const ask = u.getAsk(dir, id);
        if (ask) asks[id] = ask;
      } catch (e) {
        failed.push(`ask ${id} (${String(e instanceof Error ? e.message : e).split("\n")[0]})`);
      }
    }
  }
  const messageIds = new Set(waits.filter((w) => w.kind === "m").map((w) => w.key));
  if (messageIds.size) {
    // Both mailboxes number from m1: an id in both stays unknown (messagesById), and so
    // does every message wait when a mailbox can't be read, as its id might be there too.
    const lists: any[][] = [];
    for (const dir of [u.backlogMailbox(run.mainCheckout), u.ownMailbox(run.mainCheckout)]) {
      try {
        lists.push(u.listMessages(dir, { done: true }));
      } catch (e) {
        failed.push(`the mailbox ${dir} (${String(e instanceof Error ? e.message : e).split("\n")[0]})`);
      }
    }
    if (lists.length === 2) Object.assign(messages, u.messagesById(lists, messageIds));
  }
  const warning = failed.length ? `can't read ${failed.join(", ")}: those waits stay unknown` : null;
  return { asks, messages, warning };
}

/** ITEMS and COPY's archived ones, with their derived statuses, for waitState's `own`. */
function ownWithStatuses(run: BacklogRun, items: Item[], copy: Copy): { id: string; status: string }[] {
  const all = [...items, ...(copy.archived()?.items ?? [])];
  const status = containment(run, false);
  status.prime(all);
  return all.map((i) => ({ id: i.id, status: status(i) }));
}

/**
 * `unblock`: every blocked item whose wait is met or dropped to triaged, or to the inbox and
 * out of its topic (unblock.ts's flipTo), with its note, in one write; nothing to flip writes nothing. `--tell`, once the write committed: one
 * message to the project's backlog session naming them.
 */
export async function unblock(run: BacklogRun, opts: Opts): Promise<void> {
  const peers = await import("../loops/fleet/peers.ts");
  const mailboxes = await import("../loops/asks/messages.ts");
  const u: Unblocking = {
    ...(await import("./unblock.ts")),
    fleetOf: peers.fleetOf,
    send: (await import("../loops/asks/message.ts")).send,
    storeNameOf: peers.storeNameOf,
    getAsk: (await import("../loops/asks/asks.ts")).getAsk,
    listMessages: mailboxes.listMessages,
    backlogMailbox: mailboxes.backlogMailbox,
    ownMailbox: (main: string) => mailboxes.ownMailbox(main),
  };
  const now = current(run);
  const before = now.backlog().items;
  const { digests, warning: fleetWarning } = fleetDigests(run, u, before);
  if (fleetWarning) console.error(`backlog: unblock: ${fleetWarning}`);
  const { asks, messages, warning: localWarning } = asksAndMessages(run, u, before);
  if (localWarning) console.error(`backlog: unblock: ${localWarning}`);
  const warning = [fleetWarning, localWarning].filter(Boolean).join("; ") || null;
  const planOf = (items: Item[], copy: Copy) =>
    u.unblockPlan(items, {
      own: ownWithStatuses(run, items, copy),
      digests,
      prefix: run.form.ids.prefix,
      asks,
      messages,
    });
  let plan = planOf(before, now);
  if (plan.flips.length && !opts["dry-run"]) {
    plan = write(
      run,
      "unblock",
      (p: ReturnType<typeof planOf>) => ({
        ids: p.flips.map((f) => f.id),
        text: `unblock ${amend.idList(p.flips.map((f) => f.id))}`,
      }),
      (b, c) => {
        // Again under the lock: what changed since the first read counts.
        const p = planOf(b.items, c.copy);
        const { by: who, date } = by(run);
        for (const f of p.flips) {
          const it = fmt.find(run.form, b, f.id);
          fmt.setField(run.form, it, "status", f.to as string);
          if (f.to === "inbox") fmt.setField(run.form, it, "prd", "");
          fmt.addNote(it, { text: f.note as string, by: who, date });
        }
        return p;
      },
    );
  }
  const flipped = opts["dry-run"] ? [] : plan.flips;
  let told = null;
  if (opts.tell && flipped.length) {
    const named = (to: string) =>
      flipped
        .filter((f) => f.to === to)
        .map((f) => `${f.id} (${(f.note as string).replace(/^unblocked: /, "")})`)
        .join(", ");
    const [triaged, inbox] = [named("triaged"), named("inbox")];
    const text = [
      triaged && `unblocked, back to triaged: ${triaged}`,
      inbox && `unblocked with no go, in the inbox for you to triage: ${inbox}`,
    ]
      .filter(Boolean)
      .join("; ");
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
