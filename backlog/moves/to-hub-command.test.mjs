// The move's command: `backlog to-hub` as a child, from a fake installed release
// (HOME/.risa/releases/v9.9.9: the command's backlog/ and loops/ modules, found by copyBacklog
// and copyLoops, and db/), which runs its own hub child; and what a moved project's frozen
// files and switch answer (test-to-hub-fixture.mjs).
import { cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copyBacklog } from "../../loops/test-support/test-backlog-files.mjs";
import { copyLoops } from "../../loops/test-support/test-loops-files.mjs";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { frozenDrift, hashOf } from "../storage/frozen.ts";
import { writeBacklog } from "../storage/homes.ts";
import { refreeze } from "./backlog-to-hub.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import {
  ROOT,
  BACKLOG_FILE,
  SWITCH,
  git,
  root,
  side,
  envOf,
  config,
  state,
  elsewhere,
  tipOf,
  quiet,
  move,
  notMoved,
  fake,
  backlog,
  useToHubFixture,
} from "./test-to-hub-fixture.mjs";

const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";

useToHubFixture();

describe("moveToHub, once the switch is written", () => {
  it(
    "a direct write that finds the switch already in the clone stops before any hub call",
    () => {
      expect(move()).toMatchObject({ moved: {} });
      const before = state();
      const hub = fake({
        "backlog.write": () => {
          throw new Error("no hub write expected");
        },
      });
      expect(() =>
        writeBacklog(config(), (t) => ({ backlog: t.backlog }), "add", {
          env: envOf(),
          hub,
          stopOnSwitch: true,
        }),
      ).toThrow(expect.objectContaining({ name: "SwitchFound" }));
      expect(state()).toEqual(before);
    },
    scaledWait(60_000),
  );

  it(
    "refreeze records the frozen files' new hashes; on a project not moved it is refused",
    () => {
      expect(refreeze(config(), { env: envOf() })).toEqual({
        refused: expect.stringMatching(/not on the hub/),
      });
      expect(move()).toMatchObject({ moved: {} });
      elsewhere().write(BACKLOG_FILE, (t) => `${t}\n<!-- an older release -->\n`, "older", quiet);
      const env = envOf();
      storeFor(side.remote, { env }).read(BACKLOG_FILE); // the clone fetches the older write
      expect(frozenDrift(config(), { env })).not.toBeNull();
      const r = backlog(["to-hub", "--refreeze"]);
      expect(r, r.err).toMatchObject({
        status: 0,
        out: expect.stringMatching(/^backlog: frozen again at [0-9a-f]{7}$/),
      });
      storeFor(side.remote, { env }).read(BACKLOG_FILE);
      expect(JSON.parse(/** @type {string} */ (tipOf(SWITCH))).backlog).toBe(hashOf(tipOf(BACKLOG_FILE)));
      expect(frozenDrift(config(), { env })).toBeNull();
    },
    scaledWait(60_000),
  );
});

describe("backlog to-hub, as a child", () => {
  it(
    "from an installed release moves and names the machines not checked; again, already; a dead hub on a fresh store refuses",
    () => {
      const home = join(root, "home");
      const rel = join(home, ".risa", "releases", "v9.9.9");
      // The command and what it loads (the move lazily), and the hub child hubCall spawns.
      copyBacklog(rel, { roots: ["loops/commands/backlog-front.ts", "backlog/moves/backlog-to-hub.ts"] });
      copyLoops(rel, { roots: ["loops/store/hub-ops.ts", "loops/store/hub.ts"] });
      cpSync(join(ROOT, "db"), join(rel, "db"), { recursive: true });
      cpSync(join(ROOT, "package.json"), join(rel, "package.json"));
      symlinkSync(join(ROOT, "node_modules"), join(rel, "node_modules"));
      const cli = join(rel, "loops/commands/backlog-front.ts");
      // The release's own hub child, never this checkout's in-process run.
      const env = { HOME: home, T_HUB_INPROC: "" };
      const digest = (/** @type {string} */ running) =>
        JSON.stringify({ v: 1, project: "sample", machine: "shed-mac", release: "9.9.9", running });
      elsewhere().write("sample.status.json", () => digest("9.9.8"), "an older dispatcher", quiet);
      expect(backlog(["to-hub"], env, cli)).toMatchObject({
        status: 1,
        err: expect.stringMatching(
          /^backlog: not moved: the dispatcher on shed-mac runs 9\.9\.8, older than v?9\.9\.9/,
        ),
      });
      notMoved();
      elsewhere().writeFiles(
        ["sample.status.json", "barn-mac.machine.json", "orchard-mac.machine.json"],
        () => ({
          "sample.status.json": digest("9.9.9"),
          "barn-mac.machine.json": "{}",
          "orchard-mac.machine.json": "{}",
        }),
        "records",
        quiet,
      );
      const r = backlog(["to-hub"], env, cli);
      expect({ status: r.status, out: r.out }, r.err).toEqual({
        status: 0,
        out: [
          "backlog: moved to the hub (2 items, 1 archived, 2 topics); the git files stay, frozen",
          "not checked: barn-mac (an older release there reads the frozen copy until it is on this release)",
          "not checked: orchard-mac (an older release there reads the frozen copy until it is on this release)",
        ].join("\n"),
      });
      expect(backlog(["to-hub"], env, cli)).toMatchObject({ status: 0, out: "backlog: already on the hub" });

      // A fresh store, the hub dead.
      const fresh = join(side.base, "fresh.git");
      git(side.base, "init", "-q", "--bare", fresh);
      const cfg = JSON.parse(readFileSync(side.config, "utf8"));
      writeFileSync(side.config, JSON.stringify({ ...cfg, inbox: { repo: fresh, planning: true } }));
      const dead = backlog(["to-hub"], { RISA_HUB_URL: DEAD_HUB });
      expect(dead).toMatchObject({
        status: 1,
        err: expect.stringMatching(/^backlog: not moved: the hub is down/),
      });
    },
    scaledWait(180_000),
  );
});
