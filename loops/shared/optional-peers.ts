// A release's optional peers: which its package.json names, the command that installs them, and the
// line that repairs a release without one. Imports nothing of Risa's: a release copy holding only the
// hub's client and this must still load.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A release version: 1.2.3, with an optional pre-release or build part. */
const VERSION = /^\d+\.\d+\.\d+([-+][\w.-]+)?$/;

/** An optional peer and the version it pins ("" for none). */
export type Peer = { name: string; version: string };

/**
 * The command, run in a release folder, that installs PEERS ({ name, version }) at
 * their exact versions into loops/node_modules. npm ships with node; `--prefix loops`
 * keeps it off the release's own package.json, which would install the whole dev tree
 * (`--omit=dev` would then drop a peer also listed as a dev dependency), and
 * `--no-save --no-package-lock` write no package.json or lockfile there. The one
 * definition: hub-db.ts names the same command when the client is missing.
 */
export const peersCommand = (peers: Peer[]): string[] => [
  "npm",
  "install",
  "--prefix",
  "loops",
  "--no-save",
  "--no-package-lock",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  ...peers.map((p) => (p.version ? `${p.name}@${p.version}` : p.name)),
];

/**
 * The optional peers in DIR's package.json (`peerDependencies` marked optional in
 * `peerDependenciesMeta`), each with the version it pins; none when it has no
 * readable package.json.
 */
export function optionalPeers(dir: string): Peer[] {
  let pkg: any;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`install: reading ${join(dir, "package.json")} failed: ${(e as Error).message}`);
    return [];
  }
  const peers = pkg?.peerDependencies;
  if (!peers || typeof peers !== "object") return [];
  return Object.entries(peers)
    .filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && pkg.peerDependenciesMeta?.[entry[0]]?.optional === true,
    )
    .map(([name, version]) => ({ name, version }));
}

/**
 * What fixes NAME missing from the release at DIR, for hub-db.ts's HubDown: `risa
 * install <DIR's version>` first (a repair: it re-runs fleet's installDeps on the folder, and is
 * a `risa` command an agent may run; RISA-1678), then the peersCommand line with NAME's
 * pinned version (else the bare name) and DIR. With no version in DIR's package.json,
 * the npm line alone.
 */
export function peerRepairLine(dir: string, name: string): string {
  const npm = peersCommand([optionalPeers(dir).find((p) => p.name === name) ?? { name, version: "" }]).join(
    " ",
  );
  const version = releaseVersion(dir);
  return version ? `run \`risa install ${version}\`, or \`${npm}\` in ${dir}` : `run \`${npm}\` in ${dir}`;
}

/** DIR's package.json version, or null. */
export function releaseVersion(dir: string): string | null {
  try {
    const v = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.version;
    return typeof v === "string" && VERSION.test(v) ? v : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`install: reading ${join(dir, "package.json")} failed: ${(e as Error).message}`);
    return null;
  }
}
