// The words a Claude Code session is opened with, as a launch's parts: its own flags for what every launch has,
// the prompt last, and whatever else a person gave it, kept as it is; and the words that ask for a start.
import type { Conversation, LaunchWords, StartAsk } from "../adapter.ts";

/** Each flag that takes one value, by the names it goes by. */
const VALUED: Record<string, string> = {
  "--model": "model",
  "--permission-mode": "permissionMode",
  "--remote-control": "remote",
  "--name": "name",
  "-n": "name",
  "--agents": "agents",
  "--session-id": "id",
  "--resume": "resume",
  "-r": "resume",
};

/** The one that takes a list: every word up to the next flag, and more each time it is given. */
const LIST = "--tools";
/** The one that asks for a copy of the conversation gone on with. */
const COPY = "--fork-session";

/** WORDS read; of a flag given twice the last counts, as Claude Code has it, and a list grows. Throws on a flag with no value, and on agents that are no JSON object. */
export function launchWords(words: readonly string[]): LaunchWords {
  const got: Record<string, string> = {};
  const others: string[] = [];
  let only: string[] | undefined;
  let last = false;
  /** Whether the next word can't be an unknown flag's value: nothing, or a known flag's words, come before it. */
  let free = true;
  /** Where in OTHERS the last such word is. */
  let promptAt = -1;
  const isFlag = (at: number) => (words[at] ?? "-").startsWith("-");
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    // What follows is no flag: the prompt, which the launch puts where a flag can't take it.
    if (word === "--") {
      const [text, ...more] = words.slice(i + 1);
      if (text === undefined) break;
      if (text.startsWith("-") || more.length) throw new Error(`after -- goes one prompt, no flag`);
      promptAt = others.push(text) - 1;
      break;
    }
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = eq < 0 ? word : word.slice(0, eq);
    const key = Object.hasOwn(VALUED, flag) ? VALUED[flag] : undefined;
    /** Its value is left out, for one that may do without. */
    const bare = eq < 0 && isFlag(i + 1);
    if (word === "--continue" || word === "-c") {
      last = true;
      free = true;
    } else if (flag === LIST) {
      const values = eq < 0 ? [] : [word.slice(eq + 1)];
      if (eq < 0) while (!isFlag(i + 1)) values.push(words[++i] as string);
      if (!values.length) throw new Error(`${flag} needs a value`);
      // No tools at all is a list too.
      only = [...(only ?? []), ...values.flatMap((v) => v.split(",")).filter(Boolean)];
      free = true;
    } else if (key === "resume" && bare) {
      got[key] ??= "";
      free = true;
    } else if (key && !(key === "remote" && bare)) {
      const value = eq < 0 ? words[++i] : word.slice(eq + 1);
      if (!value) throw new Error(`${flag} needs a value`);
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
    only,
    agents: got.agents === undefined ? undefined : agentsOf(got.agents),
    conversation,
    id: got.id,
    copy: others.includes(COPY),
    prompt,
    others,
  };
}

/** START as words, in the order every start gives them; the prompt goes after them. */
export function startWords({ model, permissionMode, only, remote }: StartAsk): string[] {
  const flag = (name: string, value: string | undefined) => (value ? [name, value] : []);
  return [
    ...flag("--model", model),
    ...flag("--permission-mode", permissionMode),
    ...flag(LIST, only?.join(",")),
    ...flag("--remote-control", remote),
  ];
}

/** The text after the remote-control flag on a process's line, in either spelling. */
export const remoteName = (args: string): string | null =>
  /(?:^|\s)--remote-control[ =]([^]*)$/.exec(args)?.[1] ?? null;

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
