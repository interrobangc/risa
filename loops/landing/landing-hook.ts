// The project's landing hook (hooks.landing), and the two lists it gives a landing: what to
// try, and what the main checkout needs next. The report before the merge and the lines a
// landing ends with both read them here.
import { spawnSync } from "node:child_process";

/** The project's names these lists print. */
export type Names = { prd: string; backlog: string; tests: string };

/** The hook's stdout lines on WORDS, INPUT on its stdin; none without a hook. It never fails a landing. */
export function hookLines(command: string | undefined, words: string[], input = ""): string[] {
  if (!command) return [];
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) return [];
  const r = spawnSync("bash", ["-c", `set -uo pipefail\n${command} "$@"`, "landing-hook", ...words], {
    cwd: top.stdout.trim(),
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const out = (r.stdout ?? "").replace(/\n+$/, "");
  return out ? out.split("\n") : [];
}

/**
 * What to try. A landing of docs and tooling alone (DOCS_AND_TOOLING) has no screen to open:
 * its commands, from the main checkout. Any other: the project's hook says.
 */
export function tryLines(
  changed: string[],
  docsAndTooling: boolean,
  main: string,
  names: Names,
  hook: () => string[],
): string[] {
  if (!changed.length || !docsAndTooling) return hook();
  const under = (dir: string) => changed.some((f) => f.startsWith(dir));
  return [
    `Only docs and tooling changed: no app screen to open. Try the commands the commits above name, in ${main}.`,
    ...(under("loops/") ? [`The PRD tooling: \`${names.prd} help\` lists its commands.`] : []),
    ...(under("backlog/")
      ? [`The backlog: \`${names.backlog}\` lists it; \`${names.backlog} help\` its commands.`]
      : []),
    ...(names.tests ? [`Its tests: \`${names.tests}\`.`] : []),
  ];
}

/** What the main checkout needs after the landing; LOCAL_ONLY says why origin refused a local one's push. */
export function nextSteps(
  l: { path: "pr" | "local"; prd: boolean; worktree: string; localOnly: string },
  at: { main: string; trunk: string; prdCommand: string },
  hook: () => string[],
): string[] {
  return [
    // Already after the landing: the hook's notes, which landing/ready.sh prints too, drop their "after landing".
    ...hook().map((line) => line.replace(/ after landing$/, "")),
    ...(l.path === "local" && l.localOnly
      ? [`publish it with: git -C ${at.main} push origin ${at.trunk}`]
      : []),
    ...(l.localOnly ? [l.localOnly] : []),
    `${l.prd ? "when the whole PRD is done" : "then"}: ${at.prdCommand} rm ${l.worktree}`,
  ];
}
