#!/usr/bin/env node
// Risa's leftover iTerm2 tabs (RISA-4128). Sessions have launched in the background
// since RISA-4083, so Risa opens no tab now; the tabs earlier releases opened (titled
// with the session's name) stay open after their session ended. A tab is closed only
// when no process runs on its tty (host.ts ttyLive): a tab whose process is live is
// never closed. Closing one can't end a `claude --bg` session: those run under Claude
// Code's daemon, on no terminal, and a tab's `claude` is at most a client attached to one.
//
//   node tabs.ts close-ended <session>   closes the ended tabs titled SESSION
//       (open-session.sh's, once the session reopens in the background); prints
//       nothing, a failure one stderr line, exit 0 either way.
//   node tabs.ts sweep [--close] [--json]   lists Risa's ended tabs (sweepTabs); closes
//       them only with --close (`risa tidy --tabs [--close]`).
//
// Through config/host.ts (the one osascript home): on a host with no osascript, or with
// iTerm2 not running, there is nothing to list or close.
import { closeTerminalTab, terminalTabs, ttyLive } from "../config/host.ts";
import type { TerminalTab } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";

type Env = Record<string, string | undefined>;

// The names earlier releases' tabs were titled with: a session's name of a kind Risa starts.
const RISA_NAME =
  /^(?:(?:prd|plan|hotfix|slice|side|recovery|backlog)-[A-Za-z0-9][A-Za-z0-9._-]*|backlog|coordinator|tender|inbox|recovery)$/;

/** A tab's name without the job iTerm2 may append (`prd-x (bash)`). Pure. */
const baseName = (name: string) => name.replace(/\s*\([^()]*\)\s*$/, "").trim();

/** Whether a tab's NAME is one of Risa's sessions'; with ONLY, that session's alone. Pure. */
export const risaTab = (name: string, only?: string) =>
  only === undefined ? RISA_NAME.test(baseName(name)) : baseName(name) === only;

/** What a sweep found and did: the ended tabs, those it closed and those it couldn't. */
export type Sweep = { ended: TerminalTab[]; closed: TerminalTab[]; failed: TerminalTab[] };

/**
 * Risa's tabs (ONLY: the one session's) whose tty runs no process, closed only with
 * CLOSE, each re-read live just before its close (a reused tty is live, never closed).
 * Null when the tabs can't be read (no osascript, or it failed).
 */
export function sweepTabs({
  close = false,
  only,
  env = process.env,
}: { close?: boolean; only?: string; env?: Env } = {}) {
  const tabs = terminalTabs(env);
  if (tabs === null) return null;
  const ended = tabs.filter((t) => risaTab(t.name, only) && !ttyLive(t.tty, env));
  const sweep: Sweep = { ended, closed: [], failed: [] };
  if (!close) return sweep;
  for (const t of ended) {
    if (ttyLive(t.tty, env)) continue;
    if (closeTerminalTab(t.id, env) === "failed") sweep.failed.push(t);
    else sweep.closed.push(t);
  }
  return sweep;
}

/** A sweep's lines for a person: each ended tab, then what was closed or how to close. */
export function formatSweep(sweep: Sweep | null, closing: boolean, cmd = "risa tidy --tabs") {
  if (sweep === null) return "No iTerm2 tabs read here (no osascript, or it failed).";
  if (!sweep.ended.length) return "No ended Risa tabs.";
  const lines = sweep.ended.map((t) => `  ${t.name} (${t.tty || "no tty"})`);
  if (!closing)
    return [
      `Ended Risa tabs (${sweep.ended.length}):`,
      ...lines,
      `Nothing closed. ${cmd} --close closes them.`,
    ].join("\n");
  const failed = sweep.failed.map((t) => `  couldn't close ${t.name}`);
  return [
    `Ended Risa tabs (${sweep.ended.length}):`,
    ...lines,
    `Closed ${sweep.closed.length}.`,
    ...failed,
  ].join("\n");
}

/** `risa tidy --tabs [--close] [--json]` and tabs.ts sweep's: exit 1 when a close failed. */
export function sweepMain(argv: string[], env: Env = process.env) {
  let close = false;
  let json = false;
  for (const a of argv) {
    if (a === "--close") close = true;
    else if (a === "--json") json = true;
    else if (a !== "--tabs") {
      console.error(`tabs: unknown argument ${a} (--close, --json)`);
      return 2;
    }
  }
  const sweep = sweepTabs({ close, env });
  console.log(json ? JSON.stringify(sweep, null, 2) : formatSweep(sweep, close));
  return sweep?.failed.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  if (verb === "close-ended" && rest.length === 1) {
    const sweep = sweepTabs({ close: true, only: rest[0] });
    for (const t of sweep?.failed ?? []) console.error(`tabs: couldn't close ${rest[0]}'s ended tab ${t.id}`);
  } else if (verb === "sweep") process.exitCode = sweepMain(rest);
  else {
    console.error("usage: tabs.ts close-ended <session> | sweep [--close] [--json]");
    process.exitCode = 2;
  }
}
