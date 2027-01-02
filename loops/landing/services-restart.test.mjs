// restartPulled (services-restart.ts, RISA-6403): the services of a machine whose checkout took another machine's
// landing from origin. A throwaway checkout with a bare origin; jobs' reading of the services, the request and a
// landing under way are handed in. The project (bakery) is fictional.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { lineWith } from "../test-support/line-with.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { restartPulled } from "./services-restart.ts";

/** A checkout on main level with origin, its service started on the first commit, then FILES landed and taken. */
function scene(/** @type {string[]} */ files, { pushed = true, lock = false } = {}) {
  const root = testTempDir("services-restart-");
  const main = join(root, "bakery");
  const git = (/** @type {string[]} */ ...args) => {
    const who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    const r = runShort("git", ["-C", main, ...who, ...args], { limit: 30 });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr}`).toBe(0);
    return String(r.stdout ?? "").trim();
  };
  const commit = (/** @type {string[]} */ paths) => {
    for (const p of paths) {
      mkdirSync(dirname(join(main, p)), { recursive: true });
      writeFileSync(join(main, p), `${p}\n`);
    }
    git("add", "-A");
    git("commit", "-q", "-m", paths.join(" "));
    return git("rev-parse", "HEAD");
  };
  mkdirSync(main);
  git("init", "-q", "-b", "main");
  const sha = commit(["oven.ts", ...(lock ? ["pnpm-lock.yaml"] : [])]);
  git("clone", "-q", "--bare", main, join(root, "bakery.git"));
  git("remote", "add", "origin", join(root, "bakery.git"));
  const head = commit(files);
  if (pushed) git("push", "-q", "origin", "main");
  git("fetch", "-q", "origin");
  /** @type {{ sha: string, skip?: string }[]} */
  const asks = [];
  const run = (/** @type {Partial<Parameters<typeof restartPulled>[0]>} */ over = {}) =>
    restartPulled({
      ...{ main, trunk: "main", asked: undefined, env: {} },
      behind: () => ({ head, services: [{ name: "web", sha }] }),
      ask: ({ sha, skip }) => (asks.push({ sha, skip }), { ok: true, out: "asked" }),
      landing: () => false,
      ...over,
    });
  return { main, git, head, asks, run };
}

describe("restartPulled", () => {
  it("asks for the restart on the HEAD taken from origin, and not again once that is settled", () => {
    const s = scene(["counter.ts"]);
    expect(s.run()).toEqual({ head: s.head, said: "asked" });
    expect(s.asks).toEqual([{ sha: s.head, skip: "" }]);
    expect(s.run({ asked: s.head })).toBeNull();
    expect(s.asks).toHaveLength(1);
  });

  it("restarts nothing for docs alone, and settles it", () => {
    const s = scene(["notes/menu.md"]);
    expect(s.run()).toEqual({ head: s.head, said: "" });
    expect(s.asks).toEqual([]);
  });

  it("has a notice say so in place of a restart where the dependencies changed, as nothing installs them", () => {
    const s = scene(["counter.ts", "package.json"]);
    expect(s.run()?.head).toBe(s.head);
    expect(s.asks).toEqual([{ sha: s.head, skip: lineWith("web", "dependencies", s.main) }]);
  });

  it("restarts once an install has run since the lockfile changed, and for a package.json changed without it", () => {
    const s = scene(["package.json", "pnpm-lock.yaml"]);
    s.run();
    mkdirSync(join(s.main, "node_modules"));
    const installed = join(s.main, "node_modules", ".modules.yaml");
    writeFileSync(installed, "");
    const later = new Date(Date.now() + 60_000);
    utimesSync(installed, later, later);
    s.run();
    expect(s.asks.map((a) => a.skip)).toEqual([lineWith("dependencies"), ""]);
    const scripts = scene(["package.json"], { lock: true });
    scripts.run();
    expect(scripts.asks.map((a) => a.skip)).toEqual([""]);
  });

  it("leaves it for now while a landing runs here, off the trunk, and on a commit origin lacks", () => {
    const s = scene(["counter.ts"]);
    expect(s.run({ landing: () => true })).toBeNull();
    s.git("switch", "-q", "-c", "wip");
    expect(s.run()).toBeNull();
    const own = scene(["counter.ts"], { pushed: false });
    expect(own.run()).toBeNull();
    expect([...s.asks, ...own.asks]).toEqual([]);
  });

  it("takes a commit git no longer knows for code, and a request that failed for none made", () => {
    const s = scene(["notes/menu.md"]);
    const behind = () => ({ head: s.head, services: [{ name: "web", sha: "0".repeat(40) }] });
    expect(s.run({ behind })?.said).toBe("asked");
    expect(() => s.run({ behind, ask: () => ({ ok: false, out: "no room" }) })).toThrow("no room");
  });
});
