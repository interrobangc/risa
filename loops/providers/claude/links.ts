// Linking a backup account's Claude config folder to the main one (the machine config's
// `accounts`: the first is the main account, every other a backup), so memory and
// settings are the same whichever account a session opens on.
//
// What is shared, and why: what the user writes once and every session reads. CLAUDE.md,
// settings.json, keybindings.json and the skills, agents, commands, plugins and hooks
// folders are the user's own setup; each projects/<slug>/memory the main folder has is a
// project's auto-memory, which a session on either account must see and add to. A
// backup's projects/<slug> is made as a real folder, so only its memory is shared.
//
// What stays per account, and why: the sign-in and account state (.claude.json,
// .credentials.json; the keychain is never touched), and what a session writes as it
// runs, which names that account's sessions (the rest of projects/, history.jsonl,
// file-history, session-env, sessions, shell-snapshots, backups, cache, statsig, todos,
// ide, plans, downloads). Anything else is named as unknown and left alone; a real file
// or folder where a link would go is skipped and reported, never replaced, so nothing
// in a backup folder is lost.
//
// linkPlan is pure over two folders' listings (readEntries); applyLinks makes the
// links; linkProblems is the machine check's (loops/machine.mjs), setUpAccount `risa account setup`'s.
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { accountsOf } from "../../config/machine.ts";
import type { Machine } from "../../config/machine.ts";

type Env = Record<string, string | undefined>;

/** The entries a backup links to the main folder's. */
export const SHARED: readonly string[] = Object.freeze([
  "CLAUDE.md",
  "settings.json",
  "keybindings.json",
  "skills",
  "agents",
  "commands",
  "plugins",
  "hooks",
]);

/** The entries that stay per account (projects/: all but each slug's memory). */
export const OWN: readonly string[] = Object.freeze([
  ".claude.json",
  ".credentials.json",
  "projects",
  "history.jsonl",
  "file-history",
  "session-env",
  "sessions",
  "shell-snapshots",
  "backups",
  "cache",
  "statsig",
  "todos",
  "ide",
  "plans",
  "downloads",
]);

/**
 * NAME relative to the folder (`projects/<slug>/memory` for a project's memory); TARGET,
 * a link's, as readlink gives it; EMPTY, a project memory folder with nothing in it
 */
export type Entry = { name: string; kind: "file" | "dir" | "link"; target?: string; empty?: true };
export type Folder = { dir: string; entries: Entry[] };
/** PATH, the entry in the backup; TARGET, the main folder's entry a link or linked row points at */
export type LinkRow = {
  name: string;
  action: "link" | "linked" | "skip" | "own" | "unknown";
  path: string;
  target?: string;
  why?: string;
};

/** An entry's kind, without following a link; null when it isn't there. */
function kindOf(p: string): Entry["kind"] | null {
  try {
    const s = lstatSync(p);
    return s.isSymbolicLink() ? "link" : s.isDirectory() ? "dir" : "file";
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR") console.error(`links: ${p} can't be looked at: ${message}`);
    return null;
  }
}

function entryAt(p: string, name: string): Entry | null {
  const kind = kindOf(p);
  if (!kind) return null;
  return kind === "link" ? { name, kind, target: readlinkSync(p) } : { name, kind };
}

/**
 * A folder's top-level entries, and each projects/<slug>/memory in it (marked empty when
 * it is a real folder with nothing in it); none when the folder isn't there.
 */
export function readEntries(dir: string): Entry[] {
  const out: Entry[] = [];
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const e = entryAt(join(dir, name), name);
    if (e) out.push(e);
  }
  if (kindOf(join(dir, "projects")) === "dir")
    for (const slug of readdirSync(join(dir, "projects")).sort()) {
      const name = `projects/${slug}/memory`;
      const e = entryAt(join(dir, name), name);
      if (e?.kind === "dir" && !readdirSync(join(dir, name)).length) e.empty = true;
      if (e) out.push(e);
    }
  return out;
}

/**
 * The link plan: for each shared entry the main folder has (and each of its project
 * memories), `link` when the backup lacks it, `linked` when the backup's is a link to
 * the main one, `skip` when it is anything else (reported, never replaced); for each
 * other entry of the backup's, `own` when it stays per account, else `unknown`. A main
 * project memory with nothing in it (a throwaway session's) has nothing to share: no row
 * (RISA-1535). Pure.
 */
export function linkPlan({ main, backup }: { main: Folder; backup: Folder }): LinkRow[] {
  const has = new Map(backup.entries.map((e) => [e.name, e]));
  const rows: LinkRow[] = [];
  const shared = main.entries.filter(
    (e) =>
      SHARED.includes(e.name) || (/^projects\/[^/]+\/memory$/.test(e.name) && e.kind !== "file" && !e.empty),
  );
  for (const m of shared) {
    const path = join(backup.dir, m.name);
    const target = join(main.dir, m.name);
    const b = has.get(m.name);
    if (!b) rows.push({ name: m.name, action: "link", path, target });
    else if (b.kind === "link" && b.target && resolve(dirname(path), b.target) === resolve(target))
      rows.push({ name: m.name, action: "linked", path, target });
    else
      rows.push({
        name: m.name,
        action: "skip",
        path,
        target,
        why: b.kind === "link" ? `a link to ${b.target}` : `a real ${b.kind === "dir" ? "folder" : "file"}`,
      });
  }
  const planned = new Set(rows.map((r) => r.name));
  for (const b of backup.entries) {
    if (planned.has(b.name) || b.name.includes("/")) continue;
    const path = join(backup.dir, b.name);
    if (OWN.includes(b.name)) rows.push({ name: b.name, action: "own", path });
    else if (!SHARED.includes(b.name)) rows.push({ name: b.name, action: "unknown", path });
  }
  return rows;
}

/**
 * Make the plan's `link` rows: the backup's projects/<slug> folders they need, and the
 * links. Nothing else is touched.
 */
export function applyLinks(plan: LinkRow[]): void {
  for (const r of plan) {
    if (r.action !== "link" || !r.target) continue;
    mkdirSync(dirname(r.path), { recursive: true });
    symlinkSync(r.target, r.path);
  }
}

/** A config folder value as a path: `~/…` from the home. */
export const folderPath = (dir: string, env: Env = process.env): string =>
  resolve(dir.startsWith("~/") ? join(env.HOME || homedir(), dir.slice(2)) : dir);

/**
 * The link plan for the backup account NAME of MACHINE (its folder and the main one's,
 * read now), or a refusal: no accounts, an unknown name, or the main account.
 */
export function backupPlan(
  machine: Machine | null,
  name: string,
  env: Env = process.env,
): { plan: LinkRow[]; main: string; backup: string } | { error: string } {
  const accounts = accountsOf(machine);
  if (!accounts.length) return { error: "the machine config names no accounts" };
  const acct = accounts.find((a) => a.name === name);
  if (!acct)
    return { error: `no account named ${name} (the accounts: ${accounts.map((a) => a.name).join(", ")})` };
  if (acct === accounts[0])
    return { error: `${name} is the main account (the first): setup links a backup to it` };
  const main = folderPath(accounts[0].dir, env);
  const backup = folderPath(acct.dir, env);
  const plan = linkPlan({
    main: { dir: main, entries: readEntries(main) },
    backup: { dir: backup, entries: readEntries(backup) },
  });
  return { plan, main, backup };
}

/** One row in words. */
export const rowLine = (r: LinkRow): string =>
  r.action === "link" || r.action === "linked"
    ? `${r.action}  ${r.path} -> ${r.target}`
    : r.action === "skip"
      ? `skip  ${r.path}: ${r.why}, not replaced; move it aside and run setup again to share ${r.target}`
      : r.action === "own"
        ? `own  ${r.path} (stays per account)`
        : `unknown  ${r.path}: not an entry setup knows; left alone`;

/**
 * The machine check's: for every account but the first, its missing links and skips
 * (problems) and its unknown entries (notes), each one line naming the account.
 */
export function linkProblems(
  machine: Machine | null,
  env: Env = process.env,
): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const acct of accountsOf(machine).slice(1)) {
    const p = backupPlan(machine, acct.name, env);
    if ("error" in p) continue;
    if (!existsSync(p.backup)) {
      problems.push(`accounts: ${acct.name}'s folder ${p.backup} isn't there`);
      continue;
    }
    for (const r of p.plan) {
      const line = `accounts: ${acct.name}: ${rowLine(r)}`;
      if (r.action === "link")
        problems.push(
          `accounts: ${acct.name}: ${r.path} isn't linked to ${r.target} (risa account setup ${acct.name})`,
        );
      else if (r.action === "skip") problems.push(line);
      else if (r.action === "unknown") notes.push(line);
    }
  }
  return { problems, notes };
}

/**
 * Links the backup account NAME's missing shared entries: every row that wasn't already linked, in
 * words, or a refusal (no accounts, an unknown name, the main account, a folder that isn't there).
 */
export function setUpAccount(
  machine: Machine | null,
  name: string,
  env: Env = process.env,
): { text: string } | { error: string } {
  const p = backupPlan(machine, name, env);
  if ("error" in p) return p;
  if (!existsSync(p.backup))
    return {
      error: `${name}'s folder ${p.backup} isn't there; sign in on it first (CLAUDE_CONFIG_DIR=${p.backup} claude)`,
    };
  applyLinks(p.plan);
  const shown = p.plan.filter((r) => r.action !== "linked");
  const linked = p.plan.length - shown.length;
  const lines = [`${name}: ${p.backup}, shared with the main account's ${p.main}`, ...shown.map(rowLine)];
  if (linked) lines.push(`(${linked} already linked)`);
  return { text: `${lines.join("\n")}\n` };
}
