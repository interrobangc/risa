// prototype.ts: `prototype <name>`, the start of a prototype the user steers in an outside tool:
// the stackless review worktree (commands/new.sh review), made or reused, then the opening prompt
// of the prototype role doc with its placeholders filled. The prompt's words live in the doc alone.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../commands/commands.ts";
import { LOOPS_DIR } from "../commands/here.ts";
import type { Env } from "../commands/here.ts";
import { child, configText, handedOn, nodeChild, put, refuse } from "../commands/arms-base.ts";
import { codeOf } from "../commands/arms-checkout.ts";

const RESERVED = ["list", "help", "rm", "show", "status"];

/** Why the existing DIR can't be taken as the review worktree on BRANCH, or "". */
function notReusable(dir: string, branch: string, env: Env): string {
  const git = (words: string[]) => child("git", ["-C", dir, ...words], process.cwd(), env, "ignore");
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || top.out !== realpathSync(dir)) return "it is not a worktree";
  const on = git(["branch", "--show-current"]).out;
  return on === branch ? "" : `it is on ${on || "no branch"}`;
}

/** The opening prompt's one fenced block in SECTION (the doc's), its placeholders filled, or null for none. */
function openingPrompt(section: string, values: Record<string, string>): string | null {
  const block = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/m.exec(section);
  if (!block) return null;
  return (block[2] ?? "").replace(/<(name|worktree|branch|trunk)>/g, (m, key) => values[key] ?? m);
}

const prototype: Command = (_word, args, h) => {
  const tool = configText(h, "tool.prd");
  const [name, ...rest] = args;
  if (!name || rest.length) return refuse(`usage: ${tool} prototype <name>`);
  // commands/new.sh's worktree rule and the command's own words, before any worktree.
  if (RESERVED.includes(name) || !/^[a-z0-9][a-z0-9-]*$/.test(name))
    return refuse(
      `prototype: refused "${name}": a prototype name is lowercase letters, digits and dashes, starting with a letter or digit, and none of ${RESERVED.join(", ")}`,
    );
  const env = handedOn(h);
  const session = `review-${name}`;
  const worktree = `${h.loops}/${session}`;
  const branch = `review/${name}`;
  if (existsSync(worktree)) {
    const why = notReusable(worktree, branch, env);
    if (why) return refuse(`prototype: refused: ${worktree} exists and ${why}, not a worktree on ${branch}`);
    put(1, `Worktree ${session} already exists at ${worktree}: reusing it.\n`);
  } else {
    const made = codeOf(
      spawnSync(join(LOOPS_DIR, "commands/new.sh"), ["review", name], {
        cwd: h.dir,
        env,
        stdio: "inherit",
      }),
    );
    if (made !== 0) return made;
  }
  const trunk = env.TRUNK || configText(h, "branches.trunk");
  // A child, never an import: `doc` is its own command, and every ts command's start loads this file.
  const doc = nodeChild("prompts/doc.mjs", ["prototype", "The opening prompt"], h.dir, env);
  if (doc.status !== 0) return doc.status ?? 1;
  const prompt = openingPrompt(doc.out, { name, worktree, branch, trunk });
  if (prompt === null)
    return refuse('prototype: the prototype doc\'s "The opening prompt" holds no fenced block');
  put(1, `\n${prompt}\n\n`);
  put(1, `When the design is settled, paste the freeze prompt: ${tool} doc prototype "The freeze prompt"\n`);
  return 0;
};

/** Each command's name (its route entry's) to its function. */
export const prototypeArms: [string, Command][] = [["prototype", prototype]];
