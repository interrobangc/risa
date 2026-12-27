// An older release's code beside this one's, for a test of what the two write for each other (RISA-5020,
// RISA-5043): each runs the same script in a process of its own, and the test compares what they say, never
// a stored copy. The old one is unpacked from its tag, so the clone needs its tags: a missing one fails,
// never skips.
import { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { childEnv } from "./test-env.mjs";
import { removeTemp, runGroup, tempDir } from "./test-temp.mjs";

const REPO = join(import.meta.dirname, "../..");

/** Unpack release TAG's code from this clone into a temp folder of its own, which it returns. */
export function unpackRelease(tag: string): string {
  const dir = tempDir("last-release-");
  const script = 'set -o pipefail; git -C "$1" archive "$2" loops backlog ci package.json | tar -x -C "$3"';
  const r = runGroup("bash", ["-c", script, "unpack", REPO, tag, dir], { encoding: "utf8" });
  expect(r.status, `${tag} can't be unpacked (git fetch --tags): ${r.stderr}`).toBe(0);
  return dir;
}

/**
 * The release TAG and this one, for the tests of one file. `run(at, body, …rest)` runs HEAD then BODY, an
 * async function's, in the old release (0) or this one (1), and gives its JSON value; `both` runs it in
 * each. Its argv: the release's loops/sessions folder, a folder of files both write in, then REST.
 */
export function besideRelease(tag: string, head: string) {
  let repos: string[] = [];
  let files = "";
  beforeAll(() => {
    files = tempDir("last-release-files-");
    repos = [unpackRelease(tag), REPO];
  });
  afterAll(() => [repos[0], files].filter(Boolean).forEach((dir) => removeTemp(dir)));

  const run = (at: 0 | 1, body: string, ...rest: string[]) => {
    const base = join(files, "main");
    const code = `${head}(async () => { ${body} })().then((v) => console.log(JSON.stringify(v)));`;
    const args = ["-e", code, join(repos[at] as string, "loops/sessions"), base, ...rest];
    const r = runGroup(process.execPath, args, {
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        HOME: join(base, "home"),
        RISA_CONFIG: process.env.RISA_CONFIG,
        RISA_MACHINE_CONFIG: "",
        RISA_ACCOUNT_STATE: "",
        RISA_RUN_LOG: join(base, "run.jsonl"),
        // Each run loads a whole release's code: one compile cache for the file's (CI's own where it set one).
        NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE || join(files, "compile-cache"),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  return { run, both: (body: string, ...rest: string[]) => [run(0, body, ...rest), run(1, body, ...rest)] };
}
