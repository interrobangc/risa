// A configured project's clone (RISA-4170): the user's URL file, the clone against a bare temp origin,
// and the record of failed tries. A temp home throughout; the project (acme) is fictional.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  RETRY_MS,
  cloneConfigured,
  cloneDue,
  cloneUrls,
  cloneUrlsPath,
  readCloneTries,
  writeCloneTries,
} from "./clone-configured.ts";

/** A temp home and its env. */
function home() {
  const h = realpathSync(testTempDir("clone-configured-"));
  mkdirSync(join(h, ".risa"));
  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_") && !k.startsWith("CLAUDE")),
    ),
    HOME: h,
  };
  return { h, env };
}

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    limit: 30,
  });
  expect(r.status).toBe(0);
  return String(r.stdout ?? "").trim();
};

/** A bare origin under H with one commit on `main`. */
function origin(/** @type {string} */ h) {
  const work = join(h, "src", "work");
  mkdirSync(work, { recursive: true });
  git(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "README.md"), "fictional\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "init");
  const bare = join(h, "src", "acme.git");
  git(h, "clone", "-q", "--bare", work, bare);
  return bare;
}

describe("the user's clone URLs", () => {
  it("are the file's paths and URLs, none when it is missing, and none with a problem when it is broken", () => {
    const { h, env } = home();
    expect(cloneUrls(env)).toEqual({ urls: {}, problem: null });
    const path = join(h, "git", "acme");
    writeFileSync(cloneUrlsPath(env), JSON.stringify({ [path]: " git@example.com:pat/acme.git " }));
    expect(cloneUrls(env)).toEqual({ urls: { [path]: "git@example.com:pat/acme.git" }, problem: null });
    for (const broken of ["{ not json", "[]", JSON.stringify({ [path]: 7 })]) {
      writeFileSync(cloneUrlsPath(env), broken);
      const read = cloneUrls(env);
      expect(read.urls).toEqual({});
      expect(read.problem).toContain(cloneUrlsPath(env));
    }
  });
});

describe("a configured project's clone", () => {
  it("makes the checkout at its path on the trunk, and leaves nothing in the holding folder", () => {
    const { h, env } = home();
    const path = join(h, "git", "fleet", "acme");
    expect(cloneConfigured(path, origin(h), { env })).toEqual({ cloned: true });
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("fictional\n");
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readdirSync(join(h, ".risa", "incoming"))).toEqual([]);
  });

  it("leaves nothing at the path or in the holding folder when the URL can't be reached", () => {
    const { h, env } = home();
    const path = join(h, "git", "acme");
    const res = cloneConfigured(path, join(h, "src", "nowhere.git"), { env });
    expect(res.cloned).toBe(false);
    expect(res.cloned === false && res.why).toContain("git clone");
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(h, ".risa", "incoming"))).toEqual([]);
  });

  it("does nothing where a folder already stands", () => {
    const { h, env } = home();
    const path = join(h, "git", "acme");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "mine.txt"), "the user's\n");
    expect(cloneConfigured(path, origin(h), { env })).toEqual({ cloned: false, why: null });
    expect(readdirSync(path)).toEqual(["mine.txt"]);
    expect(existsSync(join(h, ".risa", "incoming"))).toBe(false);
  });
});

describe("the failed tries", () => {
  it("are kept on the machine, and a clone is due again an hour after it failed", () => {
    const { env } = home();
    expect(readCloneTries(env)).toEqual({ tries: {}, problem: null });
    const tries = { "/fleet/acme": { at: 1000, why: "no route", told: true } };
    writeCloneTries(tries, env);
    expect(readCloneTries(env)).toEqual({ tries, problem: null });
    expect(cloneDue(undefined, 0)).toBe(true);
    expect(cloneDue(tries["/fleet/acme"], 1000 + RETRY_MS - 1)).toBe(false);
    expect(cloneDue(tries["/fleet/acme"], 1000 + RETRY_MS)).toBe(true);
    writeCloneTries({}, env);
    expect(readCloneTries(env)).toEqual({ tries: {}, problem: null });
    // A broken record is no tries, and said.
    writeFileSync(join(env.HOME ?? "", ".risa", "clone-tries.json"), "{ not json");
    const broken = readCloneTries(env);
    expect(broken.tries).toEqual({});
    expect(broken.problem).toContain("clone-tries.json");
  });
});
