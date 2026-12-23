// The words a session is opened with (session.sh's after `--`), as a launch: Claude Code's own flags for what
// every launch has, the prompt last, and whatever else a person gave the program, kept as it is. What
// session.sh's record keeps of them is read here too, so the words are read once.
import type { Conversation } from "../providers/door.ts";

export type LaunchWords = {
  model?: string;
  permissionMode?: string;
  /** The remote-control name as given (a flag with none is among the others); the outside sees it qualified (session-names.ts). */
  remote?: string;
  name?: string;
  /** The only tools it has. */
  only?: string[];
  agents?: Record<string, unknown>;
  conversation?: Conversation;
  /** The id given for the conversation; beside one gone on with, its copy's, and among the others too. */
  id?: string;
  prompt?: string;
  /** The rest, in their order; the prompt too, where one of them may take it as its value. */
  others: string[];
};

/** Each flag that takes a value, by the names it goes by. */
const VALUED: Record<string, string> = {
  "--model": "model",
  "--permission-mode": "permissionMode",
  "--remote-control": "remote",
  "--name": "name",
  "-n": "name",
  "--tools": "only",
  "--agents": "agents",
  "--session-id": "id",
  "--resume": "resume",
  "-r": "resume",
};

/** WORDS read; of a flag given twice the last counts, as the program has it. Throws on a flag with no value, and on agents that are no JSON object. */
export function launchWords(words: readonly string[]): LaunchWords {
  const got: Record<string, string> = {};
  const others: string[] = [];
  let last = false;
  /** Whether the next word can't be an unknown flag's value: nothing, or a known flag's words, come before it. */
  let free = true;
  /** Where in OTHERS the last such word is. */
  let promptAt = -1;
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = eq < 0 ? word : word.slice(0, eq);
    const key = Object.hasOwn(VALUED, flag) ? VALUED[flag] : undefined;
    const isFlag = (at: number) => (words[at] ?? "-").startsWith("-");
    /** Its value is left out, for one that may do without. */
    const bare = eq < 0 && isFlag(i + 1);
    /** Several words may be its value (`--tools Read Bash`), the prompt among them: left as given. */
    const many = key === "only" && eq < 0 && !isFlag(i + 1) && !isFlag(i + 2);
    if (word === "--continue" || word === "-c") {
      last = true;
      free = true;
    } else if (key === "resume" && bare) {
      got[key] ??= "";
      free = true;
    } else if (key && !(key === "remote" && bare) && !many) {
      const value = eq < 0 ? words[++i] : word.slice(eq + 1);
      // No tools at all is a list too.
      if (value === undefined || (!value && key !== "only")) throw new Error(`${flag} needs a value`);
      got[key] = value;
      free = true;
    } else {
      if (word.startsWith("-")) free = false;
      else if (free) promptAt = others.length;
      others.push(word);
    }
  }
  // A word after a flag not known here may be that flag's value (`--effort high`): the two stay side by side.
  const prompt = promptAt < 0 ? undefined : others.splice(promptAt, 1)[0];
  const goesOn: Conversation | undefined =
    got.resume !== undefined ? { resume: got.resume } : last ? { last } : undefined;
  if (goesOn && got.id) others.unshift("--session-id", got.id);
  const conversation = goesOn ?? (got.id ? { id: got.id } : undefined);
  return {
    model: got.model,
    permissionMode: got.permissionMode,
    remote: got.remote,
    name: got.name,
    only: got.only === "" ? [] : got.only?.split(","),
    agents: got.agents === undefined ? undefined : agentsOf(got.agents),
    conversation,
    id: got.id,
    prompt,
    others,
  };
}

function agentsOf(text: string): Record<string, unknown> {
  let agents: unknown;
  try {
    agents = JSON.parse(text);
  } catch (e) {
    throw new Error(`--agents is no JSON: ${(e as Error).message}`, { cause: e });
  }
  if (!agents || typeof agents !== "object" || Array.isArray(agents))
    throw new Error("--agents is no JSON object");
  return agents as Record<string, unknown>;
}
