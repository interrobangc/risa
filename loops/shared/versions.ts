// A release's version: its shape, its order (semver's), and a project's newest. Imports nothing.

/** Whether V is a release version: 1.2.3, with an optional pre-release or build part. */
export const isReleaseVersion = (v: string): boolean => /^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(v);

/** A version's parts: [major, minor, patch, pre] (pre "" for a release), or null. */
export const versionParts = (v: string) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ""] : null;
};

/** Below 0 when A is below B, 0 when equal, above 0 when above (a pre-release is below its release). */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [versionParts(a), versionParts(b)];
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return Number(pa[i]) - Number(pb[i]);
  const [ra, rb] = [String(pa[3]), String(pb[3])];
  if (ra === rb) return 0;
  if (!ra) return 1;
  if (!rb) return -1;
  return comparePre(ra.split("."), rb.split("."));
}

/** PROJECT's highest-versioned release among RELEASES that PASSES lets through (each, by default), or null. */
export function newestOf<R extends { project: string; version: string }>(
  project: string,
  releases: R[],
  passes: (release: R) => boolean = () => true,
): R | null {
  let found: R | null = null;
  for (const r of releases)
    if (r.project === project && passes(r) && (!found || compareVersions(found.version, r.version) < 0))
      found = r;
  return found;
}

/** Semver's pre-release order: identifier by identifier, numbers as numbers and below words, a shorter list below. */
function comparePre(a: string[], b: string[]): number {
  const numeric = (s: string) => /^\d+$/.test(s);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (x === y) continue;
    if (numeric(x) && numeric(y)) return Number(x) - Number(y);
    if (numeric(x)) return -1;
    if (numeric(y)) return 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}
