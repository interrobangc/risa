// Landing's side of the landing line (land-line.ts, land-note.ts) and its command
// (land-queue-cli.ts main): what it hands queueing, over fake hub calls and the file seam, and the
// command as child processes on that seam (RISA_LAND_QUEUE_FILE). Projects, branches and machines
// are fictional.
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { HubDown } from "../store/hub-db.ts";
import { NOTE_MAX } from "../store/hub-ops.ts";
import { QueueDown, commit, enter, lineInFile, place, queueLive } from "./land-line.ts";
import { noteText } from "./land-note.ts";
import { main } from "./land-queue-cli.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./land-queue-cli.ts", import.meta.url));

const fakeStore = (files) => ({ read: (f) => files[f] ?? null });
const onHub = fakeStore({ [MARKER_FILE]: markerText(["claims"]) });
const BASE = loadConfig({ path: FIXTURE_CONFIG, env: {} }).config;
const withStore = { ...BASE, inbox: { repo: "/nowhere/store.git" } };
const PROJECT = "fixture";
const quiet = () => {};

describe("the coordinator's note", () => {
  it("cuts a note to its max, naming the branch, machine and why", () => {
    const entry = { id: 3, project: "bakery", branch: "prd/rye", kind: "land", machine: "galley" };
    const t = noteText({ entry, why: "expired", next: { id: 4, branch: "prd/spelt" }, max: NOTE_MAX });
    expect(t).toMatch(/bakery's prd\/rye .*galley.*merging.*prd\/spelt/);
    expect(noteText({ entry, why: "expired", next: null, max: 20 })).toHaveLength(20);
  });
});

describe("the line as landing asks for it", () => {
  const env = { RISA_LAND_QUEUE_POLL: "0.05", RISA_MACHINE_NAME: "galley", RISA_SESSION_NAME: "loop-1" };
  const live = { project: PROJECT, env, config: withStore, store: onHub };

  it("a leave the hub never answers retries, then names the entry and the command that removes it", async () => {
    let tries = 0;
    const unreachable = () => {
      tries++;
      throw new HubDown(
        "the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer: write CONNECT_TIMEOUT",
      );
    };
    const err = [];
    const code = await main(["leave", "--id", "41"], {
      env,
      call: unreachable,
      config: withStore,
      store: onHub,
      out: () => {},
      err: (l) => err.push(l),
      retry: { sleep: () => {} },
    });
    expect(code).toBe(75);
    expect(tries).toBeGreaterThan(1);
    const said = err.join("\n");
    expect(said).toContain("entry 41");
    expect(said).toContain(`\`node ${CLI} leave --id 41 --project ${PROJECT}\``);
  });

  const connectDown = () =>
    new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer: write CONNECT_TIMEOUT");
  const cli = async (argv, fake) => {
    const out = [];
    const err = [];
    const code = await main(argv, {
      env,
      call: fake,
      config: withStore,
      store: onHub,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      retry: { sleep: () => {} },
    });
    return { code, out, err };
  };

  it("an enter whose renew fails to connect once retries and answers the head (RISA-3413)", async () => {
    let renews = 0;
    const fake = (op, args) => {
      if (op === "landing.list") return [{ branch: "prd/oat" }];
      if (args.edit === "join") return { id: 7, place: 1 };
      if (args.edit === "renew" && ++renews === 1) throw connectDown();
      return { id: 7, place: 0 };
    };
    const r = await cli(["enter", "--branch", "prd/rye"], fake);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["7"]);
    expect(r.err.filter((l) => l.includes("retry 1 of"))).toHaveLength(1);
  });

  it("a commit that fails to connect once retries and is granted (RISA-3413)", async () => {
    let tries = 0;
    const fake = () => {
      if (++tries === 1) throw connectDown();
      return { ok: true };
    };
    expect((await cli(["commit", "--id", "7"], fake)).code).toBe(0);
    expect(tries).toBe(2);
  });

  describe("a commit while the hub is down after a green gate (RISA-4339)", () => {
    /** A commit whose hub ANSWERS by try, under a clock that only its sleeps move. */
    const committing = async (answer) => {
      let t = 0;
      let tries = 0;
      const err = [];
      const code = await main(["commit", "--id", "7"], {
        env: { ...env, RISA_LAND_QUEUE_POLL: "15", RISA_LAND_HUB_WAIT: "10" },
        call: async () => answer(++tries),
        config: withStore,
        store: onHub,
        out: () => {},
        err: (l) => err.push(l),
        retry: { sleep: (ms) => void (t += ms), now: () => t },
      });
      return { code, tries, err, waitedMs: t };
    };

    it("outlasts the short retries and is granted, a line at the wait's start and one at its end", async () => {
      const r = await committing((n) => {
        if (n <= 12) throw connectDown();
        return { id: 7, place: 0 };
      });
      expect(r).toMatchObject({ code: 0, tries: 13 });
      expect(r.err).toHaveLength(2);
    });

    it("is refused when the head was lost meanwhile", async () => {
      const r = await committing((n) => {
        if (n <= 12) throw connectDown();
        return { refused: "entry 7 is no longer in the queue", gone: true };
      });
      expect(r).toMatchObject({ code: 1, tries: 13 });
    });

    it("stops at the bound, not granted", async () => {
      const r = await committing(() => {
        throw connectDown();
      });
      expect(r).toMatchObject({ code: 75, waitedMs: 10 * 60_000 });
    });
  });

  it("an enter over a hub that never connects tries again, then exits 75 (RISA-3413)", async () => {
    let tries = 0;
    const fake = () => {
      tries++;
      throw connectDown();
    };
    expect((await cli(["enter", "--branch", "prd/rye"], fake)).code).toBe(75);
    expect(tries).toBeGreaterThan(1);
  });

  it("fails with the fence's wording on a down hub; not live, answers at once with no call", async () => {
    const down = () => {
      throw new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer");
    };
    const dead = { ...live, call: down };
    const wording =
      /fixture's landing queue is on the hub, and the hub can't be asked .*: the landing waits for the hub; land again once it answers/;
    await expect(enter({ ...dead, branch: "prd/rye", machine: "galley", log: quiet })).rejects.toThrow(
      QueueDown,
    );
    await expect(enter({ ...dead, branch: "prd/rye", machine: "galley", log: quiet })).rejects.toThrow(
      wording,
    );
    await expect(place({ ...dead, id: 1 })).rejects.toThrow(wording);
    await expect(commit({ ...dead, id: 1 })).rejects.toThrow(wording);
    const err = [];
    let placeTries = 0;
    const code = await main(["place", "--id", "1"], {
      env,
      call: () => {
        placeTries++;
        return down();
      },
      config: withStore,
      store: onHub,
      out: () => {},
      err: (l) => err.push(l),
    });
    expect(code).toBe(75);
    expect(placeTries).toBe(1);
    expect(err.join("\n")).toMatch(wording);

    const never = (op) => {
      throw new Error(`the hub was called: ${op}`);
    };
    const messagesOnly = fakeStore({ [MARKER_FILE]: markerText(["messages"]) });
    expect(queueLive({ config: BASE, store: onHub, env: {} })).toBe(false);
    expect(queueLive({ config: withStore, store: messagesOnly, env: {} })).toBe(false);
    expect(queueLive({ config: withStore, store: onHub, env: {} })).toBe(true);
    for (const [config, store] of [
      [BASE, onHub],
      [withStore, messagesOnly],
    ]) {
      const off = { project: PROJECT, env: {}, call: never, config, store };
      expect(await enter({ ...off, branch: "prd/rye", machine: "galley", log: never })).toEqual({ id: null });
      expect(await place({ ...off, id: 1 })).toBe("head");
      const out = [];
      expect(
        await main(["enter", "--branch", "prd/rye"], {
          env: {},
          call: never,
          config,
          store,
          out: (l) => out.push(l),
          err: () => {},
        }),
      ).toBe(0);
      expect(out).toEqual([]);
    }
  });

  it("lists the entries in order with kind, machine and hot mark; an empty queue; no hub", async () => {
    const call = lineInFile(joinPath(testTempDir("land-line-"), "queue.json"));
    const run = async (argv, config = withStore, store = onHub) => {
      const out = [];
      const code = await main(argv, { env, call, config, store, out: (l) => out.push(l), err: () => {} });
      return { code, out };
    };
    expect(await run(["list"])).toEqual({
      code: 0,
      out: ["the landing queue is empty (this project lands through it)"],
    });
    const a = await run(["enter", "--branch", "prd/rye"]);
    expect(a.out).toEqual([expect.stringMatching(/^\d+$/)]);
    const ship = { branch: "release/v9.9.9", kind: "ship", machine: "galley", session: "loop-1" };
    await call("landing.edit", { project: PROJECT, edit: "join", args: ship });
    await run(["enter", "--branch", "hotfix/oven", "--hot", "--by", "coordinator"]);
    const { out } = await run(["list"]);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(
      /^0 {2}hotfix\/oven {2}land {2}galley \(loop-1\) {2}hot \(coordinator\) {2}holding \d+ min$/,
    );
    expect(out[1]).toMatch(/^1 {2}prd\/rye {2}land {2}galley \(loop-1\) {2}waiting \d+ min$/);
    expect(out[2]).toMatch(/^2 {2}release\/v9\.9\.9 {2}ship {2}galley/);
    expect(await run(["list"], BASE)).toEqual({ code: 0, out: ["no queue: this project has no hub"] });
    expect(await run(["place", "--id", a.out[0]])).toMatchObject({ code: 1 });
  });
});

describe("the command on the file seam", () => {
  const envFor = (dir, more = {}) => ({
    ...process.env,
    HOME: dir,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: joinPath(dir, "machine.json"),
    RISA_MACHINE_NAME: "galley",
    RISA_LAND_QUEUE_FILE: joinPath(dir, "queue.json"),
    RISA_LAND_QUEUE_POLL: "0.1",
    ...more,
  });
  const sh = (dir, script, env) =>
    runGroup("bash", ["-c", script, "sh", process.execPath, CLI], {
      cwd: dir,
      env,
      encoding: "utf8",
      limit: Math.ceil(scaledWait(60_000) / 1000),
    });

  /** Shell: wait, bounded, until COND holds; else end and reap the waiter $p and fail, saying what FILES held. */
  const waitUntil = (cond, what, files) => {
    const bound = Math.ceil(scaledWait(15_000) / 1000);
    return `end=$((SECONDS + ${bound}))
until ${cond}; do
  if ((SECONDS >= end)); then
    kill $p
    wait $p
    echo "no ${what} within ${bound} s; ${files} held:" >&2
    tail -n +1 ${files} >&2
    exit 6
  fi
  sleep 0.05
done`;
  };

  it("answers two enters in order, the second after the first's leave", () => {
    const dir = testTempDir("land-queue-file-");
    const r = sh(
      dir,
      `a=$("$1" "$2" enter --branch prd/rye 2>/dev/null) || exit 9
"$1" "$2" enter --branch prd/spelt >b.out 2>b.err & p=$!
# Three stamps on the second's entry are its join and two renewals: the first renewal didn't answer it.
stamps=0 last=
waiting() {
  local s
  s=$(grep -A 12 '"branch": "prd/spelt"' queue.json | grep -m 1 '"renewedAt"')
  if [ -n "$s" ] && [ "$s" != "$last" ]; then last=$s stamps=$((stamps + 1)); fi
  ((stamps >= 3)) && grep -q 'prd/spelt joined' b.err
}
${waitUntil("waiting", "second entry joined and waiting", "queue.json b.err")}
echo "a=$a before=$(cat b.out)"
"$1" "$2" leave --id "$a" || exit 8
wait $p || exit 7
echo "after=$(cat b.out)"`,
      envFor(dir),
    );
    expect(r.status, String(r.stderr)).toBe(0);
    const [first, second] = String(r.stdout).trim().split("\n");
    expect(first).toMatch(/^a=1 before=$/);
    expect(second).toBe("after=2");
    expect(readFileSync(joinPath(dir, "b.err"), "utf8")).toMatch(
      /prd\/spelt joined fixture's .*place 1 \(head: prd\/rye\)/,
    );
  });

  it("keeps a head past the cap and notes it in the file", () => {
    const dir = testTempDir("land-queue-file-");
    const r = sh(
      dir,
      `c=$("$1" "$2" enter --branch prd/oats 2>/dev/null) || exit 9
"$1" "$2" enter --branch prd/barley >d.out 2>/dev/null & p=$!
noted() { grep -q 'prd/oats (land) on galley is past the cap as head' queue.json && grep -q '"branch": "prd/barley"' queue.json; }
${waitUntil("noted", "note of the head past the cap", "queue.json")}
kill $p
wait $p
echo "$c $(cat d.out)"`,
      envFor(dir, { RISA_LAND_QUEUE_CAP: "0.03" }),
    );
    expect(r.status, String(r.stderr)).toBe(0);
    expect(String(r.stdout).trim()).toBe("1");
    const state = JSON.parse(readFileSync(joinPath(dir, "queue.json"), "utf8"));
    expect(state.notes[0].text).toMatch(/fixture's prd\/oats \(land\) on galley is past the cap as head/);
    expect(state.entries.map((e) => e.branch)).toEqual(["prd/oats", "prd/barley"]);
  });
});
