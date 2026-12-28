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
  /** The next turn number of RUN: the state's counter, seeded on first use from the file's lines for the run. */
  const nextN = (run: string): number => {
    const kept = state.nextN?.[run];
    if (kept !== undefined) return kept;
    let torn = 0;
    let first = 0;
    const seeded = existsSync(turnsFile)
      ? readFileSync(turnsFile, "utf8")
          .split("\n")
          .filter((l: string, i: number) => {
            if (!l.trim()) return false;
            try {
              return (JSON.parse(l) as { run?: string }).run === run;
            } catch {
              // fallback: a torn line is no turn of this run
              if (!torn) first = i + 1;
              torn++;
              return false;
            }
          }).length
      : 0;
    if (torn) log("turns line torn", { file: turnsFile, run, torn, first });
    // Kept in memory (saved with the next turn), so the drafts before it don't read the file again.
    state.nextN = { ...state.nextN, [run]: seeded };
    return seeded;
  };

  // The draft (the header's): each agent item's text so far; the one last added to is written.
  const draftFile = codexDraftFile(dirname(spec.state), spec.session);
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
    try {
      removeDraft(draftFile);
    } catch (e) {
      log("draft not removed", { error: (e as Error).message });
    }
  };

  /** Appends a completed user or agent message to the turns file; a failed write is logged, never fatal. */
  const storeTurn = (p: ItemCompletedNotification) => {
    const message = messageOf(p?.item);
    if (!message) return;
    const { role, text } = message;
    try {
      const run = p.threadId ?? state.threadId ?? "";
      const n = nextN(run);
      appendTurn(turnsFile, {
        run,
        n,
        role,
        text,
        at: new Date().toISOString(),
      });
      save({ nextN: { ...state.nextN, [run]: n + 1 } });
    } catch (e) {
      log("turn not stored", { error: (e as Error).message });
    }
    if (role === "assistant") endDraft(p.item.id);
  };
  return { delta: storeDelta, completed: storeTurn };
}
