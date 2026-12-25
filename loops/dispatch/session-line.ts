// The command line of a session the dispatcher opens, and the helper that pushes its asks (cut from base.ts).
import { join } from "node:path";
import { toolCmd } from "../config/config.ts";
import type { AgentCli } from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { adapterFor } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import { AGENT_CLI_VAR, scriptLoops } from "../sessions/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { sh } from "../shared/shell-word.ts";
import { launchBin } from "./launch-bin.ts";
import { HELPER_SESSION } from "./names.ts";
import { recordHelper } from "./push-helpers.ts";

/**
 * The command a new managed, run-through session's tab runs; HEADLESS: the tick runs it (--headless).
 * MODEL: the planner's (planning/planner-model.ts) or the orchestrator's (build/lander-model.ts), else its kind's own (roles/table.ts).
 * AGENT: the start's program and model (sessions/program-choice.ts programFor). On another program than the
 * default one the line is always headless, `--cli <program>` with the role's model, the prompt rendered with
 * RISA_AGENT_CLI (its section), and `--remote-control` only where the program has it.
 */
export function sessionLine(s: {
  kind: "prd" | "plan";
  topic: string;
  dir: string;
  wrapper: string;
  model?: string;
  headless?: boolean;
  agent?: { cli: AgentCli; model?: string };
}) {
  const name = `${s.kind}-${s.topic}`;
  const program = adapterFor(s.agent);
  const other = program.id === DEFAULT_PROGRAM ? null : program.id;
  const flags = other ? ` --headless --cli ${other}` : s.headless ? " --headless" : "";
  const head = `cd ${sh(s.dir)} && ${sh(s.wrapper)} ${name} --auto --managed${flags} -- `;
  // The prompt script in the wrapper's loops folder: the tool's own, which the project doesn't have.
  const prompt = `${other ? `${AGENT_CLI_VAR}=${other} ` : ""}${sh(join(scriptLoops(s.wrapper), "prompt.sh"))}`;
  const role = s.kind === "plan" ? `plan ${sh(s.topic)}` : `orchestrator ${sh(s.topic)}`;
  const model =
    (other ? s.agent?.model : undefined) ?? s.model ?? describe(s.kind, { when: "open" }).model.claude;
  const remote = program.can.remoteControl ? `--remote-control ${name} ` : "";
  return `${head}${model ? `--model ${sh(model)} ` : ""}${remote}"$(${prompt} ${role} --auto)"`;
}

/** The helper's whole prompt: push LINE, then end. */
export const helperPrompt = (line: string) =>
  fragmentText("helper", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map([
      ["line", JSON.stringify(line)],
      ["prd", toolCmd.prd],
    ]),
    on: new Set(),
  });

/** What launchHelper runs commands with: dispatch/run.ts's run (passed in, so a test can hand its own). */
type Run = (
  cmd: string,
  args: string[],
  opts?: Record<string, any>,
) => { ok: boolean; code: number | null; out: string; err: string };

/**
 * Starts the push helper (offload-runner-0): a background session of the helper kind,
 * `headless.ts launch dispatch-push helper` (claude --bg) in MAIN, on its own model (roles/table.ts) under its Remote
 * Control name, its prompt pushing LINE. Its account is the helper role's for
 * MAIN, chosen as any launch's; its settings file is under SESSIONS (the records' folder); no
 * record is written: it ends itself once pushed, and its job is kept (push-helpers.ts) for a
 * later tick to remove from Claude Code's list (RISA-3266). BIN: the loops folder it runs from (launchBin's).
 * The one call the steps make; RUN's outcome back.
 */
export function launchHelper({
  main,
  sessions,
  line,
  env,
  run,
  bin = launchBin({ main, env }),
}: {
  main: string;
  sessions: string;
  line: string;
  env: NodeJS.ProcessEnv;
  run: Run;
  bin?: string;
}) {
  const { claude: model } = describe("helper", { when: "open" }).model;
  const words = [
    ...(model ? ["--model", model] : []),
    "--remote-control",
    HELPER_SESSION,
    helperPrompt(line),
  ];
  // BIN may be an older release's: only the options every release takes.
  const launch = ["launch", HELPER_SESSION, "helper", "--display", HELPER_SESSION, "--", ...words];
  const r = run("node", [join(bin, "sessions", "headless.ts"), ...launch], {
    cwd: main,
    env: { ...env, RISA_SESSIONS_DIR: sessions },
  });
  if (r.ok) recordHelper(sessions, r.out);
  return r;
}
