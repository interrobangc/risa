// Which programs there are: the files directly in adapters/ named `<id>.ts`. No list names them,
// so a new program is one new file. Each is loaded when first asked for, with require(): others
// require modules that import the door, so nothing here may await.
import { createRequire } from "node:module";
import { join } from "node:path";
import { DEFAULT_PROGRAM, PROGRAMS, programIds } from "../config/names.ts";
import { Refusal } from "./adapter.ts";
import type { Adapter, Capabilities } from "./adapter.ts";

const require = createRequire(import.meta.url);

const loaded = new Map<string, Adapter>();

/** Every program's adapter, by id. */
export const adapters = (): Adapter[] => programIds().map((id) => adapterFor(id));

/** What names a program: its id, or a record by its `cli`; one that names none is the default one's. */
type Named = { cli?: unknown } | string | null | undefined;
/** The id of the program OF names, one this release may not know. */
export const programOf = (of: Named): string =>
  String((typeof of === "string" ? of : of?.cli) || DEFAULT_PROGRAM);

/**
 * Why OF's program has no adapter, or null when it has one: for a reader of many records, which
 * says so of the one record and goes on (adapterFor would end its whole pass).
 */
export function unknownProgram(of: Named): string | null {
  const id = programOf(of);
  return programIds().includes(id)
    ? null
    : `no agent program "${id}" (there are: ${programIds().join(", ")})`;
}

/** The adapter of a program's id or of a record. An unknown id throws, named. */
export function adapterFor(of: Named): Adapter {
  const id = programOf(of);
  const known = loaded.get(id);
  if (known) return known;
  const unknown = unknownProgram(id);
  if (unknown) throw new Error(unknown);
  const { adapter } = require(join(PROGRAMS, `${id}.ts`)) as { adapter: Adapter };
  if (adapter?.id !== id) throw new Error(`adapters/${id}.ts exports no adapter of the id "${id}"`);
  loaded.set(id, adapter);
  return adapter;
}

/**
 * The id of the one program whose adapter runs MODEL. None: a Refusal naming the model and what
 * each program runs. Two: an error naming both, a fault in the adapters. Never the default program.
 */
export function programOfModel(model: string): string {
  const all = adapters();
  const running = all.filter((a) => a.models.runs(model));
  if (running.length === 1) return (running[0] as Adapter).id;
  if (running.length > 1)
    throw new Error(
      `the model "${model}" is run by ${running.map((a) => a.id).join(" and ")}: one program must run a model`,
    );
  throw new Refusal(
    `no agent program runs the model "${model}" (${all
      .map((a) => `${a.label} runs ${a.models.named.join(", ")}`)
      .join("; ")})`,
  );
}

/** Whether OF's program can do WHAT; one this release doesn't know can nothing, so a reader of many records goes on. */
export const can = (of: Named, what: keyof Capabilities): boolean =>
  !unknownProgram(of) && adapterFor(of).can[what];

/** OF's program when its sessions run on an account of its own, none a machine lists; null for any other, and for one this release doesn't know. */
export const onOwnAccount = (of: Named): Adapter | null =>
  unknownProgram(of) || can(of, "accounts") ? null : adapterFor(of);

/** The program the machine's listed accounts are of (`can.accounts`). */
export function accountsProgram(): Adapter {
  const id = [DEFAULT_PROGRAM, ...programIds()].find((p) => can(p, "accounts"));
  if (!id) throw new Error("no agent program runs on the machine's accounts");
  return adapterFor(id);
}

/** ENV without what any program gives the shells of a session: what one started from there must not take for its own. */
export function withoutSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const { sessionVars } of adapters()) for (const name of sessionVars) delete out[name];
  return out;
}
