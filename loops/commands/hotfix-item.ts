// The backlog item a hotfix is for (hotfix-arm.ts): its reservation while a start holds it, its read and
// checks, the urgent item filed for a hotfix with none, and a filing the hub queued.
import { spawnSync } from "node:child_process";
import { mkdirSync, readlinkSync, rmSync, rmdirSync, statSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { backlogIds } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { codeOf, libChild } from "./arms-checkout.ts";
import { backlogConfig } from "./backlog-config.ts";
import { configText } from "./arms-base.ts";
import { LOOPS_DIR } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { describe } from "../roles/door.ts";
import { die } from "./hotfix-options.ts";

// The filing queue's readers load only on a rerun with a recorded filing: no other start, nor
// a copy of the front door without backlog/, reads them.
const require = createRequire(import.meta.url);

/** Whether PATH is a folder (`[[ -d PATH ]]`). */
export function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: a path that can't be read is no folder, as `[[ -d ]]` reads it
    return false;
  }
}

/** A link's target (`readlink`), "" when it isn't one. */
function readLink(path: string): string {
  try {
    return readlinkSync(path);
  } catch {
    // fallback: not a link (or gone) reads as no target, as `readlink` prints none
    return "";
  }
}

/** `ln -s TARGET PATH`: false when PATH is there already (or can't be made). */
function link(target: string, path: string): boolean {
  try {
    symlinkSync(target, path);
    return true;
  } catch {
    // fallback: a failed link is the answer (the reservation is taken), as `ln -s` exits non-zero
    return false;
  }
}

/** `rmdir PATH 2>/dev/null`: whether it went. */
function rmdirQuiet(path: string): boolean {
  try {
    rmdirSync(path);
    return true;
  } catch {
    // fallback: `rmdir 2>/dev/null`: a folder that won't go is reported by the return value
    return false;
  }
}

/** `kill -0 PID`: whether a process PID names lives (and may be signalled). */
function alive(pid: string): boolean {
  if (!/^-?[0-9]+$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    // fallback: `kill -0` failing means the process is gone (or not ours): not alive
    return false;
  }
}

/** TEXT's last line (`${text##*$'\n'}`). */
const lastLine = (text: string): string => text.slice(text.lastIndexOf("\n") + 1);

/** The last group RE matches on a line of TEXT (`sed -n 's/RE/\1/p' | tail -n 1`), "" for none. */
export function lastMatch(text: string, re: RegExp): string {
  let found = "";
  for (const l of text.split("\n")) {
    const m = re.exec(l);
    if (m) found = m[1] ?? "";
  }
  return found;
}

/**
 * An item's reservation: the link once taken. A signal ends the start by Node's default death,
 * the link left naming a dead pid, which the next start's takeover clears.
 */
export interface Reservation {
  path: string;
}

/** release_item: the reservation's link removed. */
export function release(res: Reservation): void {
  if (res.path) rmSync(res.path, { force: true });
  res.path = "";
}

/**
 * The backlog command in the main checkout, on the config `backlog_run` would give it: chosen in
 * this process (commands/backlog-config.ts), so a call is one Node start. Where that choice is
 * the library's to make (a found config with no listed checkout, or one that doesn't load, whose
 * lines it prints), it is `backlog_run`.
 */
export function backlogRunner(h: Here, env: Env) {
  let config: string | null = null;
  let own = true;
  try {
    config = backlogConfig(env as NodeJS.ProcessEnv, h.main);
    own = config !== null || !env.RISA_CONFIG || env.RISA_CONFIG !== env.RISA_CONFIG_FOUND;
  } catch {
    // fallback: backlog_run meets the same config and says what is wrong with it
    own = false;
  }
  const given: Env = { ...env };
  if (config !== null) {
    given.RISA_CONFIG = config;
    delete given.RISA_CONFIG_FOUND;
  }
  const file = join(LOOPS_DIR, "commands/backlog-front.ts");
  return (words: string[], stdout: "pipe" | "inherit" = "pipe"): { status: number; out: string } => {
    if (!own) return libChild("backlog_run", words, h.main, env, { read: true }, { stdout });
    const r = spawnSync("node", [...TS_HOOK_ARGS, file, ...words], {
      cwd: h.main,
      env: given,
      stdio: ["inherit", stdout, "inherit"],
      encoding: "utf8",
      // No cap on what's read (RISA-2489).
      maxBuffer: Infinity,
    });
    return { status: codeOf(r), out: (r.stdout ?? "").replace(/\n+$/, "") };
  };
}

/** The backlog command as backlogRunner gives it. */
export type Backlog = ReturnType<typeof backlogRunner>;

/** Whether the hub's queue in MAIN still holds FILING (`f<n>`): waiting, or refused and kept. */
export function stillQueued(filing: string, main: string): boolean {
  const door: typeof import("../../backlog/door.ts") = require("../../backlog/door.ts");
  return door.stillQueued(main, filing);
}

/**
 * The item a drained FILING made for SESSION, in fixes-urgent or with no topic: the one whose notes carry its
 * claim note (`Hotfix <session> opened by`) and is in progress. None (or a failed list) refuses,
 * naming the filing; two or more refuse, naming their ids, for the user to pick with --item.
 */
export function filedItem(
  filing: string,
  session: string,
  backlog: (words: string[]) => { status: number; out: string },
): string {
  const none = `hotfix: ${session}'s urgent item was queued (${filing}) and the queue has drained, but no in-progress item carries its claim note: find it and rerun with --item <its id>`;
  const r = backlog(["list", "--json", "--notes"]);
  if (r.status !== 0) die(none);
  let rows: { id?: string; status?: string; notes?: string }[];
  try {
    rows = JSON.parse(lastLine(r.out));
  } catch {
    // fallback: a list that can't be read finds no item, refused as none found
    return die(none);
  }
  // Only an in-progress item is this filing's (the status the arm's add gives): a ready, landed or
  // other one carrying the note is a past hotfix's of the same name (RISA-3769).
  const note = `Hotfix ${session} opened by`;
  const found = rows
    .filter((i) => i.status === "in-progress" && String(i.notes ?? "").includes(note))
    .map((i) => String(i.id ?? ""))
    .filter(Boolean);
  if (found.length > 1)
    die(
      `hotfix: ${session}'s urgent item was queued (${filing}) and the queue has drained, but ${found.length} in-progress items carry its claim note (${found.join(", ")}): rerun with --item <its id>`,
    );
  return found[0] || die(none);
}

/**
 * reserve_item: ID's link under .loops/.hotfix-items naming this start's pid and hotfix, made in
 * one step, so two starts can't both take it. A second start refuses while that pid lives, and
 * takes over one whose start died, under a lock (RISA-1742), so two starts meeting one dead
 * holder can't both remove it and link their own; a lock its maker left past 10 s goes.
 */
function reserve(id: string, name: string, h: Here, env: Env, res: Reservation): void {
  const items = `${h.loops}/.hotfix-items`;
  const path = `${items}/${id}`;
  try {
    mkdirSync(items, { recursive: true });
  } catch {
    die(`hotfix: couldn't make ${items}`);
  }
  const mine = `${process.pid} ${name}`;
  if (!link(mine, path)) {
    const holder = readLink(path);
    const space = holder.indexOf(" ");
    const pid = space < 0 ? holder : holder.slice(0, space);
    if (holder && alive(pid))
      die(
        `hotfix: ${id} is being taken by another start (hotfix-${holder.slice(space + 1)}, pid ${pid}): nothing made`,
      );
    const lib = (fn: string, args: string[]): boolean =>
      libChild(fn, args, h.dir, env, { read: true }).status === 0;
    const lock = `${path}.takeover`;
    const taken = `hotfix: ${id} is being taken by another start: nothing made`;
    if (
      !lib("_mkdir_excl", [lock]) &&
      !(lib("_lock_older", [lock, "10"]) && rmdirQuiet(lock) && lib("_mkdir_excl", [lock]))
    )
      die(taken);
    if (readLink(path) === holder) rmSync(path, { force: true });
    if (!link(mine, path)) {
      rmdirQuiet(lock);
      die(taken);
    }
    rmdirQuiet(lock);
  }
  res.path = path;
}

/**
 * ASKED, the item given or restored, taken by the hotfix NAME: reserved (RES), then read; a done one, or one
 * a hotfix with a live worktree claimed, refuses. `claimed`: NAME itself claimed it already.
 */
export function readItem(
  asked: string,
  name: string,
  h: Here,
  env: Env,
  res: Reservation,
  backlog: Backlog,
): { itemId: string; title: string; notes: string; claimed: boolean; prd: string } {
  const backlogCmd = configText(h, "tool.backlog");
  const item = asked;
  let itemId: string;
  let claimed = false;
  // An id in any other form (12, b-12, a former prefix's) is the backlog's to make whole.
  if (new RegExp(`^${backlogIds(h.config).pattern}$`).test(item)) itemId = item;
  else {
    const first = backlog(["show", item]);
    if (first.status !== 0) die(`hotfix: couldn't read ${item} (${backlogCmd} show ${item})`);
    const head = first.out.split("\n")[0] ?? "";
    itemId = head.includes(" · ") ? head.slice(0, head.indexOf(" · ")) : "";
  }
  reserve(itemId, name, h, env, res);
  // Read under the reservation: a start that claimed it before this one held it shows.
  const again = backlog(["show", itemId]);
  if (again.status !== 0) die(`hotfix: couldn't read ${itemId} (${backlogCmd} show ${itemId})`);
  const lines = again.out.split("\n");
  const title = (lines[0] ?? "").replace(/^[^·]* · [^·]* · /, "").replace(/ \(archived in [^)]*\)$/, "");
  const status = lines
    .flatMap((l: string) => {
      const m = /^ {2}status: ([a-z-]*)/.exec(l);
      return m ? [m[1] ?? ""] : [];
    })
    .join("\n");
  const prd = lines.flatMap((l: string) => /^ {2}prd: (\S+)/.exec(l)?.[1] ?? [])[0] ?? "";
  const blank = lines.indexOf("");
  const notes =
    blank < 0
      ? ""
      : lines
          .slice(blank + 1)
          .join("\n")
          .replace(/\n+$/, "");
  if (["ready", "landed", "staging", "live", "dropped"].includes(status))
    die(`hotfix: ${itemId} is done (${status}): nothing to fix`);
  if (status === "in-progress")
    for (const l of notes.split("\n")) {
      const other = /.*Hotfix hotfix-([a-z0-9-]*) opened by .*/.exec(l)?.[1] ?? "";
      if (other === "") continue;
      if (other === name) {
        claimed = true;
        continue;
      }
      if (isDir(`${h.loops}/hotfix-${other}`))
        die(
          `hotfix: ${itemId} is claimed by hotfix-${other}, whose worktree (${h.loops}/hotfix-${other}) still lives`,
        );
    }
  return { itemId, title, notes, claimed, prd };
}

/**
 * The model a small follow-up to TOPIC opens on (RISA-5242): the one a flag of its row puts its
 * builder on (`builder-fable`, roles/table.ts), read from the registry now, else "": a topic
 * whose row names none, or no topic, keeps the hotfix's own. Never a fixed model here. A registry
 * that can't be read refuses, naming --model: the wrong model is never opened unsaid.
 */
export function followModel(topic: string, backlog: Backlog): string {
  if (!topic) return "";
  const r = backlog(["prd", "list", "--json"]);
  const unread = `hotfix: the registry can't be read, so the model ${topic} puts its builder on isn't known: run this again, or name one with --model <m>`;
  if (r.status !== 0) return die(unread);
  let rows: { topic?: string; flags?: string[] }[];
  try {
    rows = JSON.parse(lastLine(r.out));
  } catch {
    // fallback: an answer that isn't the registry's is refused, as a failed read is
    return die(unread);
  }
  const flags = rows.find((row) => row.topic === topic)?.flags ?? [];
  const usual = describe("prd", { when: "open" }).model.claude ?? "";
  const named = describe("prd", { when: "open", flags }).model.claude ?? "";
  return named !== usual ? named : "";
}

/** Files SESSION's urgent item, started by WHO, titled by FIX's first line: what the backlog said, and whether it has no topic. */
export function fileItem(
  session: string,
  who: string,
  fix: string,
  backlog: Backlog,
  backlogCmd: string,
): { out: string; untopiced: boolean } {
  let title = fix.split("\n")[0] ?? "";
  if ([...title].length > 100) title = `${[...title].slice(0, 99).join("")}…`;
  const file = (topic: string[]) =>
    backlog([
      "add",
      "bug",
      title || `${session}, started by ${who}`,
      ...topic,
      "--status",
      "in-progress",
      "--note",
      `Hotfix ${session} opened by ${who}`,
      "--anyway",
    ]);
  let add = file(["--prd", "fixes-urgent"]);
  // A project with no fixes-urgent row refuses it there (RISA-3127). The item is this hotfix's
  // from the start, so no topic has to pick it up: it is filed with none. Any other failure
  // meets the second filing too, and refuses.
  const untopiced = add.status !== 0;
  if (untopiced) add = file([]);
  if (add.status !== 0)
    die(
      `hotfix: ${session} is made, but no session is opened: its item wasn't filed${add.out ? ` (${lastLine(add.out)})` : ""}. File it (${backlogCmd} add bug "<the fault>" --prd <a fix topic>), then run this again with --item <its id>`,
    );
  return { out: add.out, untopiced };
}
