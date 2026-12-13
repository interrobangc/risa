// gitMissingPath(stderr): whether git's stderr says the rev doesn't hold the path: a
// normal absence for `landed`, `sync-changelog` and `cross-gate`, never an unknown rev
// or any other failure.

const MISSING_PATH = /^fatal: path '.*' (does not exist in|exists on disk, but not in) '.*'$/m;

/** True when any line of git's STDERR is its missing-path error. */
export const gitMissingPath = (stderr: string) => MISSING_PATH.test(stderr);
