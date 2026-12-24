// land-skeptic.ts asked by the landing's phases, as a program: a crash in it is told from its no-go
// by its exit, and nothing of it loads with a phase.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { type Word, authorize } from "./land-authorize.ts";
import type { PhaseResult } from "./phase-result.ts";
import { exitOf, trimmed } from "./phase-run.ts";

const PROGRAM = join(import.meta.dirname, "land-skeptic.ts");

/** `land-skeptic.ts code|credits WORDS`: its exit and its line, its warnings straight to stderr. */
export function askReview(command: "code" | "credits", words: string[]): { code: number; out: string } {
  const r = spawnSync("node", [PROGRAM, command, ...words], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return { code: exitOf(r), out: trimmed(r.stdout) };
}

/** Whose word ACTION stands on: the user's, or a go of the skeptic's records in DIR for TOPIC's TIP. */
export function wordFor(
  w: Omit<Word, "ask">,
  where: { dir: string; topic: string; base: string; main: string },
): PhaseResult {
  return authorize({
    ...w,
    ask() {
      const words = ["--dir", where.dir, "--topic", where.topic, "--tip", w.tip, "--action", w.action];
      // A no-review go carries over a sync (land-skeptic.ts landCarriedGo; RISA-2534).
      if (w.action === "no-review") words.push("--trunk", where.base, "--repo", where.main);
      const ids = w.skeptics.flatMap((id) => ["--id", id]);
      const r = spawnSync("node", [PROGRAM, "check", ...words, ...ids], { encoding: "utf8" });
      const code = r.status ?? 2;
      const err = r.stderr ?? "";
      // Its warnings name the cause of a no-go; a crash's one line goes in the refusal.
      if (code < 2) process.stderr.write(err);
      const lines = err.split("\n");
      const crash = code < 2 ? "" : (lines.find((line: string) => line.includes("Error")) ?? lines[0] ?? "");
      return { code, out: trimmed(r.stdout), crash };
    },
  });
}
