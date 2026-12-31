// What only the commands can tell of the user's standing orders (loops/roles/orders.ts), read anew each
// time and stored nowhere: whether what an order's mark names is there, which of Risa's items carry an
// order, and, for reviewers, the other projects' orders about how Risa works and the words a hotfix was
// opened with.
import { realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { readBacklog, waitsOnHold } from "../../backlog/door.ts";
import type { OrderItem, OrderItems } from "../../backlog/door.ts";
import { backlogIds, configIn, loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { OtherOrders } from "../review/door.ts";
import { aboutRisa, ordersIn, prefsText, unmarked } from "../roles/door.ts";
import type { Known } from "../roles/door.ts";
import { openingIn } from "../sessions/door.ts";
import { mainOrHere } from "../shared/checkout.ts";
import { StoreError } from "../store/private-store-read.ts";

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;
/** A project on this machine, by its main checkout; or why its config can't be read. */
type Project = { name: string; main: string } & ({ config: Config } | { why: string });

/** The Risa that runs: the folder over `loops/`. */
const RISA_ROOT = join(import.meta.dirname, "../..");

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
const isRisa = (config: Config): boolean => config.tool?.self === true;

/** The machine config's projects. */
function projects(env: Env): Project[] {
  return (loadMachineConfig({ env })?.repos ?? []).map(({ path: main }): Project => {
    const name = main.split("/").at(-1) ?? main;
    try {
      const path = configIn(main);
      if (!path) return { name, main, why: `no project config in ${main}` };
      const { config } = loadConfig({ path, env, peer: true });
      return { name: config.name, main, config };
    } catch (e) {
      return { name, main, why: messageOf(e) };
    }
  });
}

const NO_DOC = "it has no preferences doc";

/**
 * The text of P's preferences as they are now, or why they can't be read; with an older copy of them, LAST gives
 * that, for a caller that says it is one.
 */
function preferencesOf(p: Project, env: Env): { text: string } | { why: string; last?: string } {
  if ("why" in p) return p;
  try {
    const text = prefsText(p.config, p.main, { env, current: true });
    return text === null ? { why: NO_DOC } : { text };
  } catch (e) {
    const why = messageOf(e);
    if (!(e instanceof StoreError) || e.noCopy) return { why };
    try {
      const last = prefsText(p.config, p.main, { env, fetch: false });
      return last === null ? { why } : { why, last };
    } catch {
      // fallback: the first read's words say why
      return { why };
    }
  }
}

/** Why the item ID can't carry an order, or null; asked of Risa's own backlog, read once by READ. */
function itemRefusal(id: string, env: Env, read: () => ReturnType<typeof readRisa>): string | null {
  let risa: ReturnType<typeof readRisa>;
  try {
    risa = read();
  } catch (e) {
    return `Risa's backlog can't be read to see whether ${id} is there (${messageOf(e)}): save again once it can`;
  }
  if (!risa) return `no project on this machine is Risa's own (tool.self), so ${id} can't be looked up`;
  const { ids, items, topics } = risa;
  const item = items.find((i) => ids.is(id) && i.id === ids.normalize(id));
  if (!item) return `there is no item ${id} in Risa's backlog`;
  return waitsOnHold(item, topics)
    ? `${item.id} waits in ${item.prd}, which is on hold: move it to a topic that isn't`
    : null;
}

/** Risa's own items, the archived too, and topics; null: no project on this machine is Risa's. */
function readRisa(env: Env) {
  const own = projects(env).find((p) => "config" in p && isRisa(p.config));
  if (!own || !("config" in own)) return null;
  const read = readBacklog(own.config, own.main, { env, archived: true });
  return {
    ids: backlogIds(own.config),
    items: [...read.items(), ...read.archivedItems()],
    topics: read.topics(),
  };
}

/** Whether FILE, a path in the folder ROOT, is a file there: one that leads out of it isn't. */
function isFileIn(root: string, file: string): boolean {
  const path = join(root, file);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  return realpathSync(path).startsWith(realpathSync(root) + sep);
}

/** Whether what a mark names is there, for the preferences in the checkout DIR: orders.ts asks it of each. */
export function markKnown(dir: string, env: Env = process.env): Known {
  let risa: ReturnType<typeof readRisa> | undefined;
  const read = () => (risa === undefined ? (risa = readRisa(env)) : risa);
  return (carrier) => {
    if ("item" in carrier) return itemRefusal(carrier.item, env, read);
    const { file, ofRisa } = carrier;
    if (isFileIn(ofRisa ? RISA_ROOT : dir, file)) return null;
    return ofRisa
      ? `the Risa that runs (${RISA_ROOT}) has no file ${file}`
      : `there is no file ${file} in ${dir}${isFileIn(RISA_ROOT, file) ? ` (Risa has one: risa:${file})` : ""}`;
  };
}

/**
 * The items of Risa's that carry an order, by id, each with the orders that name it, in every project on
 * this machine; none in a project that isn't Risa's own, as an order names Risa's items alone. What
 * couldn't be read is named, each with why; a project with no preferences doc has no orders.
 */
export const orderItems: OrderItems = ({ config, env }) => {
  const found = new Map<string, OrderItem[]>();
  const unread: string[] = [];
  if (!isRisa(config)) return { items: found, unread };
  const ids = backlogIds(config);
  let all: Project[] = [];
  try {
    all = projects(env);
    // This backlog may be opened by its config alone, on a machine that doesn't list Risa.
    if (all.every((p) => "config" in p && !isRisa(p.config)))
      unread.push("Risa's own preferences (the machine config doesn't name its checkout)");
  } catch (e) {
    unread.push(`the machine config (${messageOf(e)})`);
  }
  for (const p of all) {
    const read = preferencesOf(p, env);
    if ("why" in read) {
      if (read.why !== NO_DOC) unread.push(`${p.name}'s preferences (${read.why})`);
      continue;
    }
    for (const { lead, mark } of ordersIn(read.text)) {
      if (mark?.kind !== "risa") continue;
      for (const id of mark.ids.map(ids.normalize))
        found.set(id, [...(found.get(id) ?? []), { project: p.name, lead }]);
    }
  }
  return { items: found, unread };
};

/**
 * For a review in Risa's own project, every other project's orders about how Risa works, less those OWN,
 * Risa's own preferences, has word for word; in any other project, none. Orders of an older copy, where the newest
 * can't be fetched, are given and their project is named among the unread.
 */
export function otherOrders(config: Config, own: string, env: Env = process.env): OtherOrders {
  const out: OtherOrders = { projects: [], unread: [] };
  if (!isRisa(config)) return out;
  const had = new Set(ordersIn(own).map(unmarked));
  for (const p of projects(env)) {
    if ("config" in p && isRisa(p.config)) continue;
    const read = preferencesOf(p, env);
    if ("why" in read) {
      const { last, why } = read;
      out.unread.push({
        project: p.name,
        why: last === undefined ? why : `only an older copy, which may lack newer orders: ${why}`,
      });
      if (last === undefined) continue;
    }
    const orders = ordersIn("text" in read ? read.text : read.last!).filter(
      (o) => aboutRisa(o) && !had.has(unmarked(o)),
    );
    if (orders.length) out.projects.push({ project: p.name, orders: orders.map((o) => o.text) });
  }
  return out;
}

/** The words hotfix TOPIC was opened with, read from its worktree; "" with none. */
export const hotfixOpening = (topic: string): string =>
  openingIn(join(mainOrHere(process.cwd()), ".loops", topic));
