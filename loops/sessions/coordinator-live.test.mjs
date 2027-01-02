// Whether a role works on any machine (coordinator-live.ts): by this machine's records, else by the hub's seats; and a
// backlog chat here that hands over to a coordinator elsewhere. Fictional machines and project.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { hubCallHere } from "../store/hub.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { roleUp, rolesElsewhere, sittingElsewhere } from "./coordinator-live.ts";
import { handOverTo } from "./hand-over.ts";

/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {Record<string, string>} */ let env;
beforeEach(() => {
  main = testTempDir("role-up-");
  dir = join(main, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const inbox = { repo: "git@example.test:bakery/plans.git" };
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...config, name: "bakery", inbox }));
  env = { HOME: main, RISA_MACHINE_NAME: "galley", RISA_MACHINE_CONFIG: "" };
});

const seat = (/** @type {string} */ role, /** @type {string | null} */ machine, lapsed = false) => ({
  ...{ role, machine, lapsed },
});
const hubOf =
  (/** @type {any[]} */ ...seats) =>
  () => ({ ready: true, seats });
const up = (/** @type {any} */ hub) => roleUp("coordinator", main, { dir, env, hub });

it("is up on another machine while its seat beats there, and not by this machine's own seat", () => {
  expect(up(hubOf(seat("coordinator", "pantry")))).toBe(true);
  expect(up(hubOf(seat("coordinator", "pantry", true)))).toBe(false);
  expect(up(hubOf(seat("coordinator", "galley")))).toBe(false);
  expect(up(hubOf(seat("coordinator", null), seat("tender", "pantry")))).toBe(false);
  const seats = [seat("coordinator", "pantry"), seat("tender", "larder"), seat("backlog", "galley")];
  expect([...sittingElsewhere(seats, env)]).toEqual(["coordinator", "tender"]);
});

it("goes by this machine's records alone while the hub is away or has no seats", () => {
  const away = () => {
    throw new HubDown("nothing listens");
  };
  expect([up(away), up(() => ({ ready: false }))]).toEqual([false, false]);
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  writeFileSync(
    join(dir, "coordinator.json"),
    JSON.stringify({ kind: "coordinator", pid: process.pid, started }),
  );
  expect(up(away)).toBe(true);
  expect(rolesElsewhere(main, { env })).toEqual(new Set());
});

it("a backlog chat here hands over to a coordinator on another machine", async () => {
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  writeFileSync(join(dir, "backlog.json"), JSON.stringify({ kind: "backlog", pid: process.pid, started }));
  const { url, drop } = await freshHub(join(main, "hub"));
  onTestFinished(drop);
  const mine = {
    ...env,
    RISA_HUB_URL: url,
    RISA_SESSION_NAME: "backlog",
    RISA_CONFIG: join(main, "risa.json"),
  };
  const take = { project: "bakery", role: "coordinator", machine: "pantry", launch: "pantry-1" };
  expect(await hubCallHere("seats.take", take, { env: { ...process.env, RISA_HUB_URL: url } })).toMatchObject(
    { changed: true },
  );
  expect(handOverTo({ main, env: mine, liveOnly: true })).toEqual({ session: "backlog", live: true });
});
