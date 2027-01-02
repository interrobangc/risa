// `risa seats` (seats-front.ts) and what is left of `risa lead take`: the list, a seat freed by hand, and a project's
// lead that is no longer taken. On a real hub for what the list and the freeing do. The machines and projects are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { seatOps } from "../fleet/seat-hub.ts";
import { connect } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { sit } from "../test-support/test-seats.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { SeatsError, main } from "./seats-front.ts";

const root = tempDir("seats-front-");
/** @type {any} */ let env;
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
  env = {
    ...process.env,
    HOME: root,
    RISA_HUB_URL: url,
    RISA_MACHINE_NAME: "galley",
    RISA_MACHINE_CONFIG: "",
  };
});
afterAll(async () => {
  await drop();
  removeTemp(root);
});

/** What the command prints for ARGS, each call of the hub its own process, as for a user. */
const run = (/** @type {string[]} */ ...args) => {
  /** @type {string[]} */ const lines = [];
  main(args, { env, hub: (op, a) => hubCall(op, a, { env }), out: (l) => lines.push(l) });
  return lines.join("\n");
};

it("lists each seat, its machine and why it gives way, and frees one for any machine", async () => {
  expect(run()).toMatch(/no seat yet/);
  await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
  await sit(url, { role: "tender", machine: "pantry", launch: "p1" });
  await sit(url, { project: "mill", role: "coordinator", machine: "pantry", launch: "p2" });
  const db = await connect(url);
  try {
    const ops = /** @type {any} */ (seatOps(async () => {}));
    await ops["seats.yield"](db, { project: "bakery", role: "tender", launch: "p1", why: "logged out" });
    await db.query("update seats set beat_at = beat_at - interval '9 minutes' where project = 'mill'");
  } finally {
    await db.end();
  }
  const lineOf = (/** @type {string} */ start) =>
    run()
      .split("\n")
      .find((l) => l.startsWith(start));
  expect(lineOf("bakery\tcoordinator\t1\tgalley")).toContain("this machine");
  expect(lineOf("bakery\ttender\t1\tpantry")).toContain("yields: logged out");
  expect(lineOf("mill\tcoordinator\t1\tpantry")).toContain("no beat");
  expect(JSON.parse(run("--json")).seats).toHaveLength(3);

  expect(run("retire", "coordinator", "--project", "bakery")).toContain("it was on galley");
  expect(lineOf("bakery\tcoordinator\t2\tnobody")).toBeDefined();
  expect(run("retire", "coordinator", "--project", "bakery")).toMatch(/^nobody sits/);
  expect(await sit(url, { role: "coordinator", machine: "pantry", launch: "p3" })).toBe(3);
});

it("refuses what is no seat, a word it doesn't know, and a hub that can't say", () => {
  const hub = () => ({ ready: true, seats: [] });
  const refused = (/** @type {string[]} */ args, call = /** @type {any} */ (hub)) => {
    expect(() => main(args, { env, hub: call, out: () => {} }), args.join(" ")).toThrow(SeatsError);
  };
  refused(["retire", "orchestrator", "--project", "bakery"]);
  for (const args of [["take"], ["retire"], ["retire", "tender", "--project"], ["--json", "all"]])
    refused(args);
  refused([], () => ({ ready: false }));
  refused(["retire", "tender", "--project", "bakery"], () => ({ ready: false }));
});

it("is what `risa lead take <project>` names, which takes none any more", () => {
  for (const args of [["take", "bakery"], ["take"]]) {
    const r = runGroup(process.execPath, ["loops/fleet/lead.ts", ...args], {
      env: childEnv({ HOME: root, RISA_CONFIG: FIXTURE_CONFIG }),
    });
    expect(r.status).toBe(1);
    expect(String(r.stderr)).toContain("seats retire");
  }
});
