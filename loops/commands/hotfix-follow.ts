// The model of a small follow-up (`hotfix --follows <topic>`, RISA-5242): the one that topic's builder
// runs on, as the dispatcher's start reads it (build's orchestratorModel), never a fixed one here.
import { orchestratorModel } from "../build/door.ts";
import { loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { lastLine } from "../shared/last-line.ts";
import type { Env } from "./here.ts";
import { die } from "./hotfix-options.ts";

type Backlog = (args: string[]) => { status: number; out: string };

/**
 * TOPIC's builder's model, its row read from the registry now. A registry or a config that can't be read,
 * and a topic it doesn't name, refuse: the wrong model is never opened unsaid.
 */
export function followModel(topic: string, backlog: Backlog, env: Env): string {
  const no = (why: string): never =>
    die(`hotfix: ${why}, so the model ${topic}'s builder runs on isn't known: name one with --model <m>`);
  const r = backlog(["prd", "list", "--json"]);
  let rows: { topic?: string }[];
  try {
    if (r.status !== 0) throw new Error("the read failed");
    rows = JSON.parse(lastLine(r.out));
  } catch {
    // fallback: refused, and said
    return no("the registry can't be read");
  }
  const row = rows.find((x) => x.topic === topic);
  if (!row) return no(`the registry has no topic ${topic}`);
  try {
    const { config } = loadConfig({ env });
    return orchestratorModel({ when: "open", row, config, machine: loadMachineConfig({ env }) });
  } catch (e) {
    return no(`the config can't be read (${e instanceof Error ? e.message : String(e)})`);
  }
}
