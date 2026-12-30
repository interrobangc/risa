// What a Codex thread says, kept in the session's files (files.ts). Each completed user or agent message is appended
// to the turns file, numbered per run. Each `item/agentMessage/delta` adds to its item's text, and the text so far
// is written to the draft file (`{run, n, text, at}`, `n` the turn it will be) at most every DRAFT_MS, each write
// told (ONDRAFT); the agent message's completion appends its turn and removes the draft. A draft or turn that fails
// to write is logged; the session goes on.
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  appendTurn,
  codexDraftFile,
  codexTurnsFile,
  removeDraft,
  writeDraft,
  type DriverSpec,
  type DriverState,
} from "./files.ts";
import type { AgentMessageDeltaNotification, ItemCompletedNotification } from "./rpc.ts";

/** The least time between two writes of the draft file, ms. */
export const DRAFT_MS = 250;

/** The start of resumedAt's clock, and its tick, ms: the hub's number, 31 bits, holds it for 13 years. */
const CLOCK_FROM = Date.UTC(2026, 0, 1);
const CLOCK_TICK_MS = 200;

/**
 * The first turn number of a driver that goes on with a thread, by the clock. A number the thread has had already is
 * dropped by the hub, its turn with it, and nothing here says how many it had: the publisher takes a dead session's
 * turns file, and an older release began again at 0 (RISA-6043). A thread says less than a message a tick, so every
 * driver before this one stayed below it. Numbers may skip; they only ever go up.
 */
const resumedAt = (): number => Math.floor((Date.now() - CLOCK_FROM) / CLOCK_TICK_MS);

/** What ITEM says, where it is a user's or an agent's message; null for any other. */
export function messageOf(item: unknown): { role: "user" | "assistant"; text: string } | null {
  const it = item as { type?: unknown; content?: { type: string; text?: string }[]; text?: unknown } | null;
  if (it?.type === "agentMessage") return { role: "assistant", text: String(it.text ?? "") };
  if (it?.type !== "userMessage") return null;
  const parts = (it.content ?? []).filter((c) => c?.type === "text" && typeof c.text === "string");
  return { role: "user", text: parts.map((c) => c.text).join("\n") };
}

/** The turns and the draft of SPEC's session, their counters in STATE (kept by SAVE). */
export function turnsOf({
  spec,
  state,
  save,
  log,
  onDraft,
}: {
  spec: DriverSpec;
  state: DriverState;
  save: (patch: Partial<DriverState>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  onDraft: () => void;
}): { delta(p: AgentMessageDeltaNotification): void; completed(p: ItemCompletedNotification): void } {
  const turnsFile = codexTurnsFile(dirname(spec.state), spec.session);
  /**
   * The next turn number of RUN: the state's counter, seeded on first use past the file's lines of the run (one of an
   * older driver has no number and counts by its place), and on a thread gone on with past the clock too (resumedAt).
   */
  const nextN = (run: string): number => {
    const kept = state.nextN?.[run];
    if (kept !== undefined) return kept;
    let torn = 0;
    let first = 0;
    let next = run === spec.threadId ? resumedAt() : 0;
    const lines = existsSync(turnsFile) ? readFileSync(turnsFile, "utf8").split("\n") : [];
    for (const [i, l] of lines.entries()) {
      if (!l.trim()) continue;
      try {
        const line = JSON.parse(l) as { run?: string; n?: number };
        if (line.run === run) next = Math.max(next, line.n ?? next) + 1;
      } catch {
        // fallback: a torn line is no turn of this run
        if (!torn) first = i + 1;
        torn++;
      }
    }
    if (torn) log("turns line torn", { file: turnsFile, run, torn, first });
    // Kept in memory (saved with the next turn), so the drafts before it don't read the file again.
    state.nextN = { ...state.nextN, [run]: next };
    return next;
  };

  // The draft (the header's): each agent item's text so far; the one last added to is written.
  const draftFile = codexDraftFile(dirname(spec.state), spec.session);
  const dropDraft = () => {
    try {
      removeDraft(draftFile);
    } catch (e) {
      log("draft not removed", { error: (e as Error).message });
    }
  };
  // One a killed driver left is of a reply that never ends.
  dropDraft();
  const drafts = new Map<string, string>();
  let draftItem = "";
  let draftRun = "";
  let draftAt = 0;
  let draftTimer: NodeJS.Timeout | null = null;
  let draftFailed = "";
  const flushDraft = () => {
    draftTimer = null;
    const text = drafts.get(draftItem);
    if (text === undefined) return;
    draftAt = Date.now();
    try {
      writeDraft(draftFile, { run: draftRun, n: nextN(draftRun), text, at: new Date(draftAt).toISOString() });
      draftFailed = "";
    } catch (e) {
      // fallback: no draft this time; the finished turn still lands, and the next delta tries again
      const error = (e as Error).message;
      if (error !== draftFailed) log("draft not stored", { error });
      draftFailed = error;
      return;
    }
    onDraft();
  };
  const storeDelta = (p: AgentMessageDeltaNotification) => {
    if (typeof p?.itemId !== "string" || typeof p.delta !== "string") return;
    drafts.set(p.itemId, (drafts.get(p.itemId) ?? "") + p.delta);
    draftItem = p.itemId;
    draftRun = p.threadId ?? state.threadId ?? "";
    if (!draftTimer) draftTimer = setTimeout(flushDraft, Math.max(0, draftAt + DRAFT_MS - Date.now()));
  };
  /** Drops ITEM's draft, and the draft file once it is done with. */
  const endDraft = (item: string) => {
    drafts.delete(item);
    if (item !== draftItem) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    dropDraft();
  };

  /** Appends a completed user or agent message to the turns file; a failed write is logged, never fatal. */
  const storeTurn = (p: ItemCompletedNotification) => {
    const message = messageOf(p?.item);
    if (!message) return;
    const { role, text } = message;
    try {
      const run = p.threadId ?? state.threadId ?? "";
      const n = nextN(run);
      appendTurn(turnsFile, { run, n, role, text, at: new Date().toISOString() });
      save({ nextN: { ...state.nextN, [run]: n + 1 } });
    } catch (e) {
      log("turn not stored", { error: (e as Error).message });
    }
    if (role === "assistant") endDraft(p.item.id);
  };
  return { delta: storeDelta, completed: storeTurn };
}
