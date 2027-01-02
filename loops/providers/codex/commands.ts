// The record of what Codex sessions ran (RISA-6046): one append-only file for all of a folder's sessions, one JSON line
// an event, readable while they run and after they are removed. No command output is kept. A line says `event`:
//   start     a command, as it starts: its `id`, `command` and folder (`cwd`)
//   end       the same, as it ends: its `exit` (null: none told), `status` and `ms` too
//   input     what was typed into the running command `id`: `stdin`
//   refused   what wasn't let through, and `by` whom: Codex's own reviewer (`reviewer`, with its `status`, `risk` and
//             `why`) or this driver, which declines what reaches it (`driver`). Both give the requested `action`.
//             A blocking PreToolUse hook (`hook`) gives its run `id`, `sourcePath` and feedback (`why`), no action.
//             Codex 0.177.4 skips Risa's untrusted session hooks in the driver (RISA-6376).
// Each has `at` and `session`. A command line can hold a token, so only the file's owner can read it.
import { closeSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { CodexRpc } from "./rpc.ts";

/** The record of the sessions whose launches keep their files in DIR. */
export const commandsFile = (dir: string): string => join(dir, "codex-commands.jsonl");

type Command = {
  type: string;
  id: string;
  command: string;
  cwd: string;
  status?: string;
  exitCode?: number | null;
  durationMs?: number | null;
};
type HookRun = {
  id: string;
  eventName: string;
  status: string;
  sourcePath: string;
  entries: { kind: string; text: string }[];
};
type Review = {
  targetItemId?: string | null;
  action: unknown;
  review: { status: string; riskLevel?: string | null; rationale?: string | null };
};

/** Keeps in FILE what SESSION's app-server says over RPC it runs; a line that can't be written is logged. */
export function recordCommands(
  rpc: CodexRpc,
  {
    file,
    session,
    log,
  }: { file: string; session: string; log: (event: string, data?: Record<string, unknown>) => void },
): void {
  const keep = (event: string, data: Record<string, unknown>) => {
    const line = JSON.stringify({ at: new Date().toISOString(), session, event, ...data });
    try {
      const fd = openSync(file, "a", 0o600);
      try {
        writeSync(fd, `${line}\n`);
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      log("command not recorded", { file, error: (e as Error).message });
    }
  };
  const ran = (p: { item: { type: string } }): Command | null =>
    p.item.type === "commandExecution" ? (p.item as Command) : null;

  rpc.on("item/started", (p) => {
    const c = ran(p);
    if (c) keep("start", { id: c.id, cwd: c.cwd, command: c.command });
  });
  rpc.on("item/completed", (p) => {
    const c = ran(p);
    if (!c) return;
    const { id, cwd, command, status, exitCode: exit = null, durationMs: ms = null } = c;
    keep("end", { id, cwd, command, status, exit, ms });
  });
  rpc.on<{ itemId: string; stdin: string }>("item/commandExecution/terminalInteraction", (p) => {
    // An empty one only waits for more output.
    if (p.stdin) keep("input", { id: p.itemId, stdin: p.stdin });
  });
  rpc.on<{ run: HookRun }>("hook/completed", ({ run }) => {
    if (run.eventName !== "preToolUse" || run.status !== "blocked") return;
    // Codex 0.177.4 sends permissionDecisionReason as feedback. Other entries can carry private context.
    const why = run.entries
      .filter((e) => e.kind === "feedback")
      .map((e) => e.text)
      .join("\n");
    keep("refused", { by: "hook", id: run.id, sourcePath: run.sourcePath, why: why || null });
  });
  rpc.on<Review>("item/autoApprovalReview/completed", ({ targetItemId: id = null, action, review }) => {
    if (review.status === "approved") return;
    const { status, riskLevel: risk = null, rationale: why = null } = review;
    keep("refused", { by: "reviewer", id, action, status, risk, why });
  });
  for (const method of ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"])
    rpc.on<{ itemId?: string }>(method, (p) =>
      keep("refused", { by: "driver", id: p.itemId ?? null, action: p }),
    );
}
