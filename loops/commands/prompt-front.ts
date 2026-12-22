// What `risa prompt` runs (RISA-4803): each kind goes to the area that starts it, which gathers its
// facts and asks agent roles for the text. The standing roles' are sessions'; a skeptic's brief is
// asks'. loops/prompt.sh runs it, on the repo and the config shared/lib.sh found.
//
//   prompt-front.ts <kind> [ARG…]   the prompt, whole, or nothing on stdout, a line on stderr and exit 1
//
// With RISA_PROMPT_SECTIONS naming a file, the names of the sections the prompt chose are added to
// it, one a line, so a test reads which blocks it has without reading its words (RISA-2879).
import { appendFileSync } from "node:fs";
import { skepticCommand } from "../asks/skeptic.ts";
import { ConfigError } from "../config/config.ts";
import { PromptRefusal, STANDING_KINDS, standingPrompt } from "../sessions/standing-prompt.ts";
import { isMain } from "../shared/is-main.mjs";
import { PromptTextError, printWhole } from "../shared/prompt-text.ts";

async function main([kind, ...args]: string[], env: NodeJS.ProcessEnv): Promise<void> {
  if (kind === "skeptic") return skepticCommand(["brief", ...args]);
  const standing = STANDING_KINDS.find((k) => k === kind);
  if (!standing) throw new PromptRefusal(`no kind ${kind ?? ""} (${STANDING_KINDS.join(", ")}, skeptic)`);
  const { text, sections } = await standingPrompt(standing, args, env);
  if (env.RISA_PROMPT_SECTIONS) appendFileSync(env.RISA_PROMPT_SECTIONS, `${sections.join("\n")}\n`);
  printWhole(text);
}

if (isMain(import.meta.url)) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (e) {
    if (!(e instanceof PromptRefusal || e instanceof PromptTextError || e instanceof ConfigError)) throw e;
    process.stderr.write(`prompt: ${e.message}\n`);
    process.exitCode = 1;
  }
}
