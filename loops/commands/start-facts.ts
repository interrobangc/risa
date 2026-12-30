// What the areas above sessions know of a topic's session when it starts, for the one choice of its model and
// program (sessions/start-choice.ts): its row's flags and the lander's setting. An open, a hand-over and a start
// by hand all read them here.
//
//   node start-facts.ts line <topic> <main checkout> [<row flags, JSON>]
//       the command that starts TOPIC's orchestrator by hand, as `risa start` prints it (commands/new.sh)
import { join } from "node:path";
import { settingFacts } from "../build/door.ts";
import { configIn, loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { flagsOrNull } from "../planning/door.ts";
import { adapterFor, programOf } from "../providers/door.ts";
import { AGENT_CLI_VAR, readRecord, sessionsDirFor, startChoice } from "../sessions/door.ts";
import type { RowAsk, RowFacts, StartChoice } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { sh } from "../shared/shell-word.ts";
import { LOOPS_DIR } from "./here.ts";
import type { Env } from "./here.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The machine config; null, said on stderr, when it doesn't load. */
export function machineOrNull(env: Env): Machine | null {
  try {
    return loadMachineConfig({ env });
  } catch (e) {
    // fallback: it names no model or program for the start, and the line says so
    console.error(`start: the machine config didn't load: ${wordsOf(e)}`);
    return null;
  }
}

/** The config of MAIN's project, else ENV's; null, said on stderr, when it doesn't load. */
function configOrNull(main: string, env: Env) {
  try {
    const file = configIn(main);
    return loadConfig(file ? { path: file, env } : { env }).config;
  } catch (e) {
    // fallback: the lander's setting in it isn't known, and the model stays as it is
    console.error(`start: the project config didn't load: ${wordsOf(e)}`);
    return null;
  }
}

/**
 * What the row of a session of KIND on TOPIC says of its model, FLAGS its row's when the caller has read it. The
 * row isn't read where it can't change the answer: a model asked for, a wave handed back, a kind with no row.
 */
export function rowFacts(
  { kind, topic, main, record, asked }: RowAsk,
  { env = process.env, flags }: { env?: Env; flags?: string[] } = {},
): RowFacts {
  if ((kind !== "prd" && kind !== "plan") || asked || record?.modelBy === "asked") return { record };
  if (kind === "prd" && record?.landerBack != null) return settingFacts({ record });
  const config = configOrNull(main, env);
  const read = flags ?? (config ? flagsOrNull(topic, main, { config, env }) : null);
  if (kind === "plan") return { flags: read, record };
  return settingFacts({ row: read && { flags: read }, config, machine: machineOrNull(env), record });
}

/** What a start by hand of TOPIC's session of KIND runs on, by its record, if it has one, and its row. */
export function startOf(
  kind: "prd" | "plan",
  topic: string,
  main: string,
  { env = process.env, flags }: { env?: Env; flags?: string[] } = {},
): StartChoice {
  const record = readRecord(sessionsDirFor(main, env), `${kind}-${topic}`);
  return startChoice({
    kind,
    when: "open",
    ...rowFacts({ kind, topic, main, record }, { env, flags }),
    machine: () => machineOrNull(env),
  });
}

/** What the backlog session of MAIN's checkout opens on by hand, by its record, if it has one (RISA-5902). */
export function backlogStart(main: string, { env = process.env }: { env?: Env } = {}): StartChoice {
  const record = readRecord(sessionsDirFor(main, env), "backlog");
  return startChoice({ kind: "backlog", when: "open", record, machine: () => machineOrNull(env) });
}

/** The command that starts TOPIC's orchestrator in its worktree DIR on CHOICE. */
export function orchestratorLine(topic: string, dir: string, choice: StartChoice): string {
  const program = adapterFor(choice);
  const other = program.id === programOf(null) ? null : program.id;
  const name = `prd-${topic}`;
  const flags = `${other ? `--headless --cli ${other} ` : ""}${choice.by ? `--model-by ${choice.by} ` : ""}`;
  const words = program.startWords({ model: choice.model, remote: name }).map(sh).join(" ");
  const prompt = `${other ? `${AGENT_CLI_VAR}=${other} ` : ""}${LOOPS_DIR}/prompt.sh orchestrator ${topic}`;
  return `cd ${dir} && ${LOOPS_DIR}/sessions/session.sh ${name} ${flags}-- ${words} "$(${prompt})"`;
}

if (isMain(import.meta.url)) {
  const [cmd, topic, main, flags] = process.argv.slice(2);
  if (cmd !== "line" || !topic || !main) {
    console.error("usage: start-facts.ts line <topic> <main checkout> [<row flags, JSON>]");
    process.exit(2);
  }
  try {
    const its = flags ? (JSON.parse(flags) as string[]) : undefined;
    const choice = startOf("prd", topic, main, { flags: its });
    console.log(orchestratorLine(topic, join(main, ".loops", topic), choice));
  } catch (e) {
    console.error(`start: ${wordsOf(e)}`);
    process.exit(1);
  }
}
