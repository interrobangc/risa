// The words a Codex session is opened with: a model and one prompt. It is given nothing else.
import { Refusal } from "../adapter.ts";
import type { LaunchWords, StartAsk } from "../adapter.ts";

export function codexWords(words: readonly string[]): LaunchWords {
  let model: string | undefined;
  const given: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    if (word === "--model" || word === "-m") model = words[++i] ?? "";
    else if (word.startsWith("--model=")) model = word.slice("--model=".length);
    else given.push(word);
    if (model === "") throw new Refusal("--model needs a value");
  }
  const at = given.findIndex((w) => !w.startsWith("-"));
  const [prompt] = at < 0 ? [] : given.splice(at, 1);
  if (given.length)
    throw new Refusal(`a codex session takes --model and one prompt, not ${given.join(", ")}`);
  return { model, prompt, others: [] };
}

/** The words that ask for a start: its model, all a Codex session takes beside the prompt. */
export const startWords = ({ model }: StartAsk): string[] => (model ? ["--model", model] : []);
