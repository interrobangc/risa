// What `risa prompt` runs (RISA-4803): each kind goes to the area that starts it, which gathers its
// facts and asks agent roles for the text. The standing roles' are sessions'; a topic's and a slice's
// are build's; a skeptic's brief is the skeptic's command's. loops/prompt.sh runs it, on the repo and the config shared/lib.sh found.
//
//   prompt-front.ts <kind> [ARG…]   the prompt, whole, or nothing on stdout, a line on stderr and exit 1
//
// With RISA_PROMPT_SECTIONS naming a file, the names of the sections the prompt chose are added to
// it, one a line, so a test reads which blocks it has without reading its words (RISA-2879).
import { appendFileSync } from "node:fs";
import { ConfigError } from "../config/config.ts";
import type { Prompt } from "../roles/door.ts";
import { PromptRefusal, STANDING_KINDS, standingPrompt } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { PromptTextError, printWhole } from "../shared/prompt-text.ts";
import { standingGiven } from "./prompt-given.ts";
import { promptSources } from "./prompt-sources.ts";

/** The kinds of a topic's own work. */
const TOPIC_KINDS = ["orchestrator", "plan", "slice"] as const;

/** KIND's prompt, from the area that starts it, loaded alone: a fault in one keeps no other kind's session from opening. */
async function promptOf(kind: string | undefined, args: string[], env: NodeJS.ProcessEnv): Promise<Prompt> {
  if (kind === "slice") return (await import("../build/door.ts")).slicePrompt(args, env, promptSources);
  if (kind === "orchestrator" || kind === "plan")
    return (await import("../build/door.ts")).topicPrompt(kind, args, env, promptSources);
  const standing = STANDING_KINDS.find((k) => k === kind);
  if (standing) return standingPrompt(standing, args, env, standingGiven);
  throw new PromptRefusal(
    `no kind ${kind ?? "given"} (${[...TOPIC_KINDS, ...STANDING_KINDS].join(", ")}, skeptic)`,
  );
}

async function main([kind, ...args]: string[], env: NodeJS.ProcessEnv): Promise<void> {
  // Loaded alone too: it brings in the landing's modules, which no other kind's prompt needs.
  if (kind === "skeptic") return (await import("./skeptic-front.ts")).skepticCommand(["brief", ...args]);
  const { text, sections, notes } = await promptOf(kind, args, env);
  for (const note of notes) console.error(`prompt: ${note}`);
  if (env.RISA_PROMPT_SECTIONS) appendFileSync(env.RISA_PROMPT_SECTIONS, `${sections.join("\n")}\n`);
  printWhole(text);
}

/** Whether E is a fault to say in one line: a refusal, a broken text or config, or a file that can't be read. */
const isSaid = (e: unknown): e is Error =>
  e instanceof PromptRefusal ||
  e instanceof PromptTextError ||
  e instanceof ConfigError ||
  (e instanceof Error && "syscall" in e);

if (isMain(import.meta.url)) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (e) {
    if (!isSaid(e)) throw e;
    process.stderr.write(`prompt: ${e.message}\n`);
    process.exitCode = 1;
  }
}
