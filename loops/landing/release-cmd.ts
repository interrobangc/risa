// `risa release list [--project P]` (risa-upgrade, RISA-1671): one line per shipped release of the project
// (`risa` by default), oldest first: `v<x>  shipped <at>`.
//
// `risa release safe …` is retired (RISA-5650): it says so, changes nothing and exits 0, since a project's
// script or notes may still run it.
//
// The records live only on the hub (loops/landing/releases.ts): a down hub exits 2 with its line.
import { HubDown } from "../store/hub-db.ts";
import type { HubKindOpts } from "../store/hub-kinds.ts";
import { isMain } from "../shared/is-main.mjs";
import { compareVersions } from "../shared/versions.ts";
import { listReleases } from "./releases.ts";
import type { Release } from "./releases.ts";

const USAGE = "usage: risa release list [--project P]";
const RETIRED =
  "release safe is retired and did nothing: no release is marked safe any more; each project's coordinator is told of a new one and decides when to upgrade";

/** One line per release of PROJECT, oldest version first. */
export function listLines(project: string, releases: Release[]): string[] {
  return releases
    .filter((r) => r.project === project)
    .sort((a, b) => compareVersions(a.version, b.version))
    .map((r) => `v${r.version}  shipped ${r.at ?? "?"}`);
}

/**
 * Run `risa release ARGV`; returns the exit code. OPTS inject the hub (loops/store/hub-kinds.ts's
 * options) and the output.
 */
export function releaseMain(
  argv: string[],
  opts: HubKindOpts & { out?: (line: string) => void; err?: (line: string) => void } = {},
): number {
  const { out = (l) => console.log(l), err = (l) => console.error(l), ...hub } = opts;
  const [verb, ...rest] = argv;
  if (verb === "safe") {
    out(RETIRED);
    return 0;
  }
  const [flag, project = "risa", ...more] = rest;
  if (verb !== "list" || more.length || (rest.length && (flag !== "--project" || !rest[1])))
    return usage(err);
  try {
    const lines = listLines(project, listReleases(hub));
    for (const l of lines) out(l);
    if (!lines.length) out(`no releases of ${project} on the hub`);
    return 0;
  } catch (e) {
    if (!(e instanceof HubDown)) throw e;
    err(`release: ${e.message}`);
    return 2;
  }
}

function usage(err: (line: string) => void) {
  err(USAGE);
  return 2;
}

if (isMain(import.meta.url)) process.exit(releaseMain(process.argv.slice(2)));
