// Tidy's findings about the machine: tickets, test databases, the stack's leftovers, logs, loose files, releases,
// messages' pictures, sent files, previews, simulators.
import {
  HANG_LOG_DAYS,
  LOOSE_FILE_DAYS,
  RELEASE_KEEP,
  RELEASE_NAME,
  SIMULATOR_LONG_SECS,
  SIMULATOR_SECS,
  TICKET_GRACE_SECS,
  none,
} from "./tidy-facts.ts";
import type { Lists, TidyFacts } from "./tidy-facts.ts";

/** Slot and lease tickets whose holder is gone. */
export function locks(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  for (const l of facts.locks ?? []) {
    if (!["slot", "lease"].includes(l.kind) || l.alive) continue;
    const who = l.holder ? `${l.kind} ${l.holder}` : l.kind;
    const why = l.kind === "slot" ? "its worktree is gone" : `pid ${l.pid ?? "?"} is gone`;
    if ((l.ageSecs ?? 0) < TICKET_GRACE_SECS)
      kept.push({ kind: l.kind, target: l.path, why: `${who}: ${why}, but it was just taken` });
    else safe.push({ kind: l.kind, target: l.path, why: `${who}: ${why}`, how: "remove it" });
  }
  return lists;
}

/** Test databases no worktree owns. */
export function testDatabases(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const db of facts.testDbOrphans ?? [])
    safe.push({ kind: "test-db", target: db, why: "no worktree owns it", how: `test-db drop-db ${db}` });
  return lists;
}

/** The stack's leftovers, or why they weren't read. */
export function volumes(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  for (const v of facts.volumes ?? [])
    safe.push({ kind: "volume", target: v.name, why: v.why, how: "stack leftovers remove volume" });
  if (facts.volumesSkipped)
    kept.push({
      kind: "volume",
      target: "the stack's leftovers",
      why: `not checked: ${facts.volumesSkipped}`,
    });
  return lists;
}

/** Browser-hang logs past their days. */
export function hangLogs(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const h of facts.hangLogs ?? [])
    if (h.ageSecs > HANG_LOG_DAYS * 86400)
      safe.push({
        kind: "hang-log",
        target: h.path,
        why: `${Math.floor(h.ageSecs / 86400)} days old`,
        how: "delete it",
      });
  return lists;
}

/** Loose files and folders at the top of .loops/. */
export function looseFiles(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, ask, kept } = lists;
  // Dot-named entries are live state and worktree folders are checkouts: never listed.
  for (const l of facts.looseFiles ?? []) {
    if (l.name.startsWith(".")) continue;
    if (l.dir) {
      if (l.worktree === null)
        kept.push({ kind: "loose-dir", target: l.path, why: "the registered worktrees can't be read" });
      else if (!l.worktree)
        ask.push({
          kind: "loose-dir",
          target: l.path,
          why: "a folder in .loops/ that isn't a registered worktree: it may hold work",
          how: "look inside, then delete it or move it",
        });
    } else if (l.ageSecs == null) kept.push({ kind: "loose", target: l.path, why: "its age can't be read" });
    else if (l.ageSecs >= LOOSE_FILE_DAYS * 86400)
      safe.push({
        kind: "loose",
        target: l.path,
        why: `a loose file in .loops/, unchanged for ${Math.floor(l.ageSecs / 86400)} days`,
        how: "delete it",
        path: l.path,
      });
  }
  return lists;
}

/** The pictures of phone chat's messages: old ones and half-written ones here, and strays on the hub. */
export function pictures(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const { files = [], strays = 0, unread = [] } = facts.pictures ?? {};
  for (const f of files) {
    const why =
      f.kind === "half"
        ? `a half-written picture, ${Math.floor(f.ageSecs / 3600)} hours old`
        : `a message's pictures, unchanged for ${Math.floor(f.ageSecs / 86400)} days`;
    safe.push({ kind: "picture", target: f.path, why, how: "delete it" });
  }
  if (strays)
    safe.push({
      kind: "picture-strays",
      target: `${strays} picture${strays === 1 ? "" : "s"} on the hub`,
      why: "no message that waits has them",
      how: "delete them",
    });
  for (const { what, why } of unread)
    kept.push({ kind: "picture", target: what, why: `not checked: ${why}` });
  return lists;
}

/** The files agents sent the user: what waits here past its days or is half-written, and the hub's copies past theirs. */
export function sentFiles(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const { files = [], copies = 0, unread = [] } = facts.sentFiles ?? {};
  for (const f of files) {
    const why =
      f.kind === "half"
        ? `a half-written copy of a sent file, ${Math.floor(f.ageSecs / 3600)} hours old`
        : `a sent file that has waited ${Math.floor(f.ageSecs / 86400)} days for the hub`;
    safe.push({ kind: "sent-file", target: f.path, why, how: "delete it" });
  }
  if (copies)
    safe.push({
      kind: "sent-file-copies",
      target: `${copies} cop${copies === 1 ? "y" : "ies"} of sent files on the hub`,
      why: "past their days",
      how: "delete them",
    });
  for (const { what, why } of unread)
    kept.push({ kind: "sent-file", target: what, why: `not checked: ${why}` });
  return lists;
}

/** The previews agents made to show the user something: those past their days, and copies cut short. */
export function previews(facts: TidyFacts): Lists {
  const lists = none();
  const { stale = [], unread } = facts.previews ?? {};
  for (const { path, kind, ageSecs } of stale) {
    const what = kind === "half" ? "a half-copied preview" : "a preview";
    const why = `${what}, made ${Math.floor(ageSecs / 86400)} days ago`;
    lists.safe.push({ kind: "preview", target: path, why, how: "delete it" });
  }
  if (unread !== undefined)
    lists.kept.push({
      kind: "preview",
      target: "the previews on this machine",
      why: `not checked: ${unread}`,
    });
  return lists;
}

/** Simulators left up: asked about, as nothing says whose one is. The words name no age that moves, so the same one is reported once. */
export function simulators(facts: TidyFacts, now = Date.now()): Lists {
  const lists = none();
  for (const { device, bootedMs, outlived } of facts.simulators?.up ?? []) {
    const secs = (now - bootedMs) / 1000;
    const long = secs >= SIMULATOR_LONG_SECS;
    if (!long && !(outlived && secs >= SIMULATOR_SECS)) continue;
    const sign = outlived ? "before any session now running began" : "over a day ago";
    lists.ask.push({
      kind: "simulator",
      target: device,
      why: `an iOS simulator up since ${new Date(bootedMs).toISOString().slice(0, 16).replace("T", " ")} UTC, ${sign}`,
      how: `if nothing needs it, xcrun simctl shutdown ${device}`,
    });
  }
  for (const { what, why } of facts.simulators?.unread ?? [])
    lists.kept.push({ kind: "simulator", target: what, why: `not checked: ${why}` });
  return lists;
}

/**
 * The release rule: with the keep set unknown every release stays; else one not in
 * the keep set, not among the newest RELEASE_KEEP by version and clean is safe.
 */
export function releases(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const r = facts.releases;
  const folders = (r?.folders ?? []).filter((f) => RELEASE_NAME.test(f.name));
  if (!r || !folders.length) return lists;
  if (r.unknown) {
    kept.push({
      kind: "release",
      target: `${folders.length} release${folders.length === 1 ? "" : "s"} in ${r.dir}`,
      why: `not checked: ${r.unknown}`,
    });
    return lists;
  }
  const newest = newestReleases(folders.map((f) => f.name));
  for (const f of byVersionOf(folders)) {
    if (newest.has(f.name)) continue;
    const uses = r.keep.filter((k) => k.name === f.name).map((k) => k.why);
    if (uses.length) kept.push({ kind: "release", target: f.name, why: `in use: ${uses.join("; ")}` });
    else if (!f.clean)
      kept.push({ kind: "release", target: f.name, why: `unused, but ${f.unclean ?? "it isn't clean"}` });
    else
      safe.push({
        kind: "release",
        target: f.name,
        why: `unused, older than the newest ${RELEASE_KEEP}`,
        how: f.worktree ? "git worktree remove --force, in its clone" : "delete the folder",
        path: f.path,
        ...(f.worktree && f.owner ? { owner: f.owner } : {}),
      });
  }
  return lists;
}

/** Release folders, newest version first. */
const byVersionOf = <T extends { name: string }>(folders: T[]) => {
  const num = (n: string) => n.slice(1).split(".").map(Number);
  return [...folders].sort((a, b) => {
    const [x, y] = [num(a.name), num(b.name)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
};

/** The newest RELEASE_KEEP of NAMES (release folders' names) by version: always kept. */
export const newestReleases = (names: string[]) =>
  new Set(
    byVersionOf(names.map((name) => ({ name })))
      .slice(0, RELEASE_KEEP)
      .map((f) => f.name),
  );
