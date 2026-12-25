// The stack slots of a checkout: `<n>/name` under .loops/.slots/, one folder a slot, its `name` the worktree
// that holds it. The folder's own exclusive mkdir is the lock, and an older release's shell takes the same
// one, so neither changes. A slice's slot (scheduling's budget) is another thing.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Slot SLOT, its folder DIR and the worktree it names: "" with an empty `name` file, null with none it can read. */
export type SlotLease = { slot: string; dir: string; name: string | null };

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** The folder of a checkout's slots, for a rule here that is handed a path. */
export const slotFolder = (loops: string) => join(loops, ".slots");

/** Every slot folder under LOOPS, by name; a stray file is none. UNREAD is told of a `name` that is there and can't be read. */
export function slotLeases(
  loops: string,
  unread: (slot: string, e: unknown) => void = () => {},
): SlotLease[] {
  const root = slotFolder(loops);
  let entries: { name: string; isDirectory(): boolean }[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (e) {
    // fallback: no slot was ever leased here
    if (codeOf(e) === "ENOENT") return [];
    throw e;
  }
  const slots = entries.filter((d) => d.isDirectory()).map((d) => d.name);
  return slots.sort().map((slot) => {
    const dir = join(root, slot);
    try {
      return { slot, dir, name: readFileSync(join(dir, "name"), "utf8").trim() };
    } catch (e) {
      // fallback: a lease cut off before its name
      if (codeOf(e) !== "ENOENT") unread(slot, e);
      return { slot, dir, name: null };
    }
  });
}

/** The names the slots under LOOPS hold. */
export const slotNames = (loops: string, unread?: (slot: string, e: unknown) => void): Set<string> =>
  new Set(slotLeases(loops, unread).flatMap((l) => (l.name === null ? [] : [l.name])));

/** The folder of the slot the worktree NAME holds, or null. */
export const slotOf = (loops: string, name: string): string | null =>
  slotLeases(loops).findLast((l) => l.name === name)?.dir ?? null;

/** Whether slot N's folder is there at all, a stray file by its name too: the name is the lock, whatever holds it. */
export const slotTaken = (loops: string, n: string): boolean => existsSync(join(slotFolder(loops), n));

/** Lease slot N for NAME; false when it is held. */
export function leaseSlot(loops: string, n: string, name: string): boolean {
  const root = slotFolder(loops);
  mkdirSync(root, { recursive: true });
  try {
    mkdirSync(join(root, n));
  } catch (e) {
    if (codeOf(e) === "EEXIST") return false;
    throw e;
  }
  writeFileSync(join(root, n, "name"), `${name}\n`);
  return true;
}

/** Drop every lease NAME holds. */
export function releaseSlot(loops: string, name: string) {
  for (const l of slotLeases(loops)) if (l.name === name) rmSync(l.dir, { recursive: true, force: true });
}
