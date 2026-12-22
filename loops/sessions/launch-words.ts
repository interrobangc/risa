// The words a session is opened with (session.sh's after `--`), as a launch: Claude Code's own flags for what
// every launch has, the prompt last, and whatever else a person gave the program, kept as it is. What
// session.sh's record keeps of them is read here too, so the words are read once.
import type { Conversation } from "../providers/door.ts";

export type LaunchWords = {
  model?: string;
  permissionMode?: string;
  /** The remote-control name as given; the outside sees it qualified (session-names.ts). */
  remote?: string;
  name?: string;
  /** The only tools it has. */
  only?: string[];
  agents?: Record<string, unknown>;
  conversation?: Conversation;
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

/** WORDS read. Throws on a flag with no value, and on agents that are no JSON object. */
export function launchWords(words: readonly string[]): LaunchWords {
  const got: Record<string, string> = {};
  const others: string[] = [];
  let last = false;
  /** Where in OTHERS its last words given side by side start: a known flag ends a run. */
  let run = 0;
  let ended = false;
  const other = (word: string) => {
    if (ended) run = others.length;
    ended = false;
    others.push(word);
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = eq < 0 ? word : word.slice(0, eq);
    const key = Object.hasOwn(VALUED, flag) ? VALUED[flag] : undefined;
    if (word === "--continue" || word === "-c") {
      last = true;
      ended = true;
    }
    // A resume that names no conversation: the program asks which.
    else if (key === "resume" && eq < 0 && (words[i + 1] ?? "-").startsWith("-")) other(word);
    else if (!key) other(word);
    else {
      const value = eq < 0 ? words[++i] : word.slice(eq + 1);
      if (!value) throw new Error(`${flag} needs a value`);
      got[key] ??= value;
      ended = true;
    }
  }
  // The prompt is the last word, unless a flag not known here comes before it with no known one between: it
  // may be that flag's value (`--effort high`), so those words stay side by side.
  const prompt = others.slice(run).some((w) => w.startsWith("-")) ? undefined : others.pop();
  const conversation: Conversation | undefined = got.resume
    ? { resume: got.resume }
    : got.id
      ? { id: got.id }
      : last
        ? { last }
        : undefined;
  return {
    model: got.model,
    permissionMode: got.permissionMode,
    remote: got.remote,
    name: got.name,
    only: got.only?.split(","),
    agents: got.agents === undefined ? undefined : agentsOf(got.agents),
    conversation,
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
