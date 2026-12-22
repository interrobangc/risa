// What the backlog's parsers need of a project's config (RISA-4799), as one value: the id form, the
// topic table's heading, the names its messages give, and the paths no topic claims. Every parser is
// handed one, so two projects' texts can be read in one process.
import { backlogIds, neverHot, toolCommands } from "../loops/config/config.ts";

export interface Form {
  /** The id form: prefix, pattern, and a former prefix's ids read as this one's. */
  ids: ReturnType<typeof backlogIds>;
  /** The topic table's heading, in the backlog's preamble and the archive's. */
  heading: string;
  /** The backlog's and the archive's paths, as a refusal names them. */
  backlog: string;
  archive: string;
  /** What a message tells its reader to run. */
  tool: { prd: string; backlog: string };
  /** Paths a topic's hot files never hold. */
  never: readonly string[];
}

/** CONFIG's form. Throws a ConfigError on an id prefix the loader would refuse. */
export const formOf = (config: Record<string, any>): Form => ({
  ids: backlogIds(config),
  heading: config.backlog.prdsHeading,
  backlog: config.paths.backlog,
  archive: config.paths.archive,
  tool: toolCommands(config),
  never: neverHot(config),
});
