#!/usr/bin/env node
// The quarantine lines of the items a landing closes leave the main checkout's trunk with it
// (RISA-1416): folded into the local merge just made (`amend`), or as a trunk commit of the
// list alone, pushed, after a PR's merge (`commit`, under the backlog's lock, which its caller
// takes). land-quarantine.ts says which lines. Nothing here fails a landing.
//
//   node landing/quarantine-drop.ts amend|commit|owed --main <checkout> --topic <t> --trunk <t> --closing <ids>
//       owed: exit 0 when there are lines to drop, else 1.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { backlogIds, loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";

export type Drop = { main: string; topic: string; trunk: string; closing: string; list: string };

const git = (main: string, ...args: string[]) =>
  spawnSync("git", ["-C", main, ...args], { stdio: ["ignore", "ignore", "inherit"] }).status === 0;
const quiet = (main: string, ...args: string[]) =>
  spawnSync("git", ["-C", main, ...args], { stdio: "ignore" }).status === 0;

/** The two questions of a landing on its quarantine lines: are any owed, and drop them. */
export type QuarantineLines = { owed(): boolean; drop(how: "amend" | "commit"): void };

/** D's lines, their reader loaded: CI's lists load as they are asked for. */
export async function quarantineLines(d: Drop): Promise<QuarantineLines> {
  const file = join(d.main, d.list);
  if (!d.list || !d.closing) return { owed: () => false, drop() {} };
  // Looked for at each question: a dev-sync between two may bring the list in.
  const none = () => !existsSync(file);
  const { dropLanded } = await import("./land-quarantine.ts");
  let normalize = (id: string) => id;
  try {
    normalize = backlogIds().normalize;
  } catch {
    // fallback: no readable config: ids as written
  }
  const without = () =>
    dropLanded(readFileSync(file, "utf8"), d.closing.split(",").filter(Boolean), normalize);
  return {
    owed() {
      try {
        return !none() && without().removed.length > 0;
      } catch {
        // fallback: the drop itself says it couldn't read the list
        return false;
      }
    },
    drop: (how) => (none() ? undefined : dropFrom(file, how, d, without)),
  };
}

/** Drop them from FILE, saying what went or why it stayed. A list with hand edits stays as it is. */
function dropFrom(
  file: string,
  how: "amend" | "commit",
  d: Drop,
  without: () => { text: string; removed: string[] },
): void {
  if (!quiet(d.main, "diff", "--quiet", "HEAD", "--", d.list))
    return console.error(
      `warning: ${d.list} has uncommitted edits in ${d.main}: its lines for ${d.closing} stay (remove them by hand)`,
    );
  let removed: string[];
  try {
    const out = without();
    if (!out.removed.length) return;
    writeFileSync(file, out.text);
    removed = out.removed;
  } catch (e) {
    return console.error(
      `warning: ${d.list} keeps its lines for ${d.closing}: ${(e as Error).message} (ignored)`,
    );
  }
  if (how === "amend") {
    if (
      !git(d.main, "add", "--", d.list) ||
      !git(d.main, "commit", "-q", "--amend", "--no-edit", "--no-verify")
    )
      return console.error(
        `warning: couldn't add the quarantine's change to the merge commit; ${d.list} is left changed in ${d.main}`,
      );
  } else {
    const subject = `chore(${d.topic.replaceAll("/", "-")}): drop the quarantine lines of ${d.closing.replaceAll(",", ", ")} (landed)`;
    if (
      !git(d.main, "add", "--", d.list) ||
      !git(d.main, "commit", "-q", "--no-verify", "-m", subject, "--", d.list)
    )
      return console.error(
        `warning: couldn't commit the quarantine's change; ${d.list} is left changed in ${d.main}`,
      );
    if (!quiet(d.main, "push", "--quiet", "origin", `refs/heads/${d.trunk}:refs/heads/${d.trunk}`))
      console.error(
        `warning: couldn't push ${d.trunk}'s quarantine commit to origin: it goes with the next push`,
      );
  }
  console.log(`dropped from ${d.list}, its items landed:`);
  for (const line of removed) console.log(`  ${line}`);
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: { main: text, topic: text, trunk: text, closing: text },
  });
  const drop = { ...v, list: loadConfig().config.paths?.quarantine ?? "" };
  const [how] = positionals;
  const lines = await quarantineLines(drop);
  if (how === "owed") process.exitCode = lines.owed() ? 0 : 1;
  else if (how === "amend" || how === "commit") lines.drop(how);
  else {
    console.error(
      "usage: quarantine-drop.ts amend|commit|owed --main <checkout> --topic <t> --trunk <t> --closing <ids>",
    );
    process.exitCode = 2;
  }
}
