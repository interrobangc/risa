// `risa release` (risa-upgrade, RISA-1671): R's backlog marks a shipped release safe once
// R's lanes run it clean, and lists which releases still lack the mark. Only a safe release
// is a project's pin-bump target.
//
//   risa release safe <version> [--project P] [--by WHO]   the mark on the hub's record
//                          (project `risa`, by `backlog` by default); no record: exit 1
//   risa release list [--project P]   one line per release, oldest first:
//                          v<x>  shipped <at>  safe <at> by <who> | not safe
//
// The records live only on the hub (loops/landing/releases.ts): a down hub exits 2 with its line.
import { HubDown } from "../store/hub-db.ts";
import type { HubKindOpts } from "../store/hub-kinds.ts";
import { isMain } from "../shared/is-main.mjs";
import { compareVersions } from "../shared/versions.ts";
import { listReleases, markSafe } from "./releases.ts";
import type { Release } from "./releases.ts";

const USAGE = "usage: risa release safe <version> [--project P] [--by WHO] | risa release list [--project P]";

/** One line per release of PROJECT, oldest version first. */
export function listLines(project: string, releases: Release[]): string[] {
  return releases
    .filter((r) => r.project === project)
    .sort((a, b) => compareVersions(a.version, b.version))
    .map(
      (r) =>
        `v${r.version}  shipped ${r.at ?? "?"}  ${r.safe ? `safe ${r.safe.at} by ${r.safe.by}` : "not safe"}`,
    );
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
  const words: string[] = [];
  const flags = { project: "risa", by: "backlog" };
  let byGiven = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--project" || a === "--by") {
      const v = rest[++i];
      if (!v) return usage(err);
      flags[a === "--project" ? "project" : "by"] = v;
      byGiven ||= a === "--by";
    } else if (a.startsWith("-")) return usage(err);
    else words.push(a);
  }
  try {
    if (verb === "list" && !words.length && !byGiven) {
      const lines = listLines(flags.project, listReleases(hub));
      for (const l of lines) out(l);
      if (!lines.length) out(`no releases of ${flags.project} on the hub`);
      return 0;
    }
    if (verb === "safe" && words.length === 1) {
      const version = String(words[0]).replace(/^v/, "");
      try {
        const r = markSafe({ project: flags.project, version, by: flags.by, ...hub });
        out(`${r.project}@v${r.version}  safe ${r.safe?.at} by ${r.safe?.by}`);
        return 0;
      } catch (e) {
        if (e instanceof HubDown) throw e;
        err(`release: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    }
  } catch (e) {
    if (!(e instanceof HubDown)) throw e;
    err(`release: ${e.message}`);
    return 2;
  }
  return usage(err);
}

function usage(err: (line: string) => void) {
  err(USAGE);
  return 2;
}

if (isMain(import.meta.url)) process.exit(releaseMain(process.argv.slice(2)));
