// Which programs there are: the files directly in adapters/ named `<id>.ts`. No list names them,
// so a new program is one new file. Each is loaded when first asked for, with require(): others
// require modules that import the door, so nothing here may await.
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE } from "../config/host.ts";
import type { Adapter } from "./adapter.ts";

const ADAPTERS = join(dirname(fileURLToPath(import.meta.url)), "adapters");
const require = createRequire(import.meta.url);

let ids: string[] | undefined;
const loaded = new Map<string, Adapter>();

/** The programs' ids, sorted. */
const adapterIds = (): string[] =>
  (ids ??= readdirSync(ADAPTERS)
    .map((f: string) => /^([a-z][a-z0-9-]*)\.ts$/.exec(f)?.[1])
    .filter((id: string | undefined): id is string => id !== undefined)
    .sort());

/** Every program's adapter, by id. */
export const adapters = (): Adapter[] => adapterIds().map((id) => adapterFor(id));

/** What names a program: its id, or a record by its `cli` (one that names none is Claude's). */
type Named = { cli?: unknown } | string | null | undefined;
const idOf = (of: Named) => String((typeof of === "string" ? of : of?.cli) || CLAUDE);

/**
 * Why OF's program has no adapter, or null when it has one: for a reader of many records, which
 * says so of the one record and goes on (adapterFor would end its whole pass).
 */
export function unknownProgram(of: Named): string | null {
  const id = idOf(of);
  return adapterIds().includes(id)
    ? null
    : `no agent program "${id}" (there are: ${adapterIds().join(", ")})`;
}

/** The adapter of a program's id or of a record. An unknown id throws, named. */
export function adapterFor(of: Named): Adapter {
  const id = idOf(of);
  const known = loaded.get(id);
  if (known) return known;
  const unknown = unknownProgram(id);
  if (unknown) throw new Error(unknown);
  const { adapter } = require(join(ADAPTERS, `${id}.ts`)) as { adapter: Adapter };
  if (adapter?.id !== id) throw new Error(`adapters/${id}.ts exports no adapter of the id "${id}"`);
  loaded.set(id, adapter);
  return adapter;
}

/** ENV without what any program gives the shells of a session: what one started from there must not take for its own. */
export function withoutSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const { sessionVars } of adapters()) for (const name of sessionVars) delete out[name];
  return out;
}
