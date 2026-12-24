// What the verbs of `risa fleet` share: a verb's context, its options, the store it reads and
// writes, and one store write whose refusal is one `not recorded:` line.
import { BacklogError } from "../../backlog/door.ts";
import { ConfigError, storeNameOf, toolCmd } from "../config/config.ts";
import { STATUS_SUFFIX } from "../fleet/door.ts";
import { RecordError } from "../scheduling/door.ts";
import { byHere } from "../sessions/door.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FleetError, configAt, fleetOf, storeRepoFor } from "./fleet-view.ts";

export type Env = Record<string, string | undefined>;

/** A verb's context: the main checkout, its arguments and the env. */
export type Ctx = { main: string; args: string[]; env: Env };

export class UsageError extends Error {}

/**
 * ARGS read against SPEC (option name: "flag" | "value" | "list"); the rest are the
 * positional words. A usage error names VERB.
 */
export function options(verb: string, args: string[], spec: Record<string, "flag" | "value" | "list">) {
  const opts: Record<string, any> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const kind = Object.hasOwn(spec, a) ? spec[a] : null;
    if (!kind) throw new UsageError(`${verb}: unknown option ${a}`);
    if (kind === "flag") {
      opts[a] = true;
      continue;
    }
    const v = args[++i];
    if (v === undefined) throw new UsageError(`${verb}: ${a} needs a value`);
    if (kind === "list") opts[a] = [...(opts[a] ?? []), ...v.split(",").filter(Boolean)];
    else if (a in opts) throw new UsageError(`${verb}: ${a} given twice`);
    else opts[a] = v;
  }
  return { opts, rest };
}

/** A whole number option, or null when not given. */
export function count(verb: string, name: string, v: string | undefined) {
  if (v === undefined) return null;
  if (!/^[0-9]+$/.test(v)) throw new UsageError(`${verb}: ${name} takes a whole number, not ${v}`);
  return Number(v);
}

/** This checkout's config (or null), the store, and who writes from here. */
export function recordsStore(main: string, env: Record<string, string | undefined>) {
  let config: Record<string, any> | null = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const repo = storeRepoFor(config, env);
  if (!repo)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const by = byHere(env, config ? storeNameOf(config) : null);
  return { store: storeFor(repo, { env }), by };
}

/** One store write of FILE whose edit runs EDIT on the tip's copy; a refusal is one line. */
export function recordWrite(
  store: ReturnType<typeof storeFor>,
  file: string,
  edit: (text: string | null) => string,
  message: string,
) {
  recorded(() => store.write(file, edit, message, { log: () => {} }));
}

/** WRITE's answer; a record it refuses is one `not recorded:` line. */
export function recorded<T>(write: () => T): T {
  try {
    return write();
  } catch (e) {
    if (e instanceof RecordError || e instanceof BacklogError)
      throw new FleetError(`not recorded: ${e.message}`);
    throw e;
  }
}

/** The digests by project, fetched first; a project whose digest doesn't read is refused. */
export function digestsFor(main: string, env: Record<string, string | undefined>, project: string | null) {
  const fleet = fleetOf({ main, env, fetch: true });
  const bad = project && fleet.problems.find((p) => p.startsWith(`${project}${STATUS_SUFFIX}:`));
  if (bad) throw new FleetError(`not recorded: ${project}'s digest can't be read: ${bad}`);
  return fleet.projects;
}

/** The store for the views and `claims drop`: refused with none. */
export function viewStore(main: string, env: Record<string, string | undefined>) {
  return recordsStore(main, env).store;
}

/** A view's `[--json] [--no-fetch]`, nothing else but what REST allows. */
export function viewOptions(verb: string, args: string[]) {
  const { opts, rest } = options(verb, args, { "--json": "flag", "--no-fetch": "flag" });
  return { json: Boolean(opts["--json"]), fetch: !opts["--no-fetch"], rest };
}
