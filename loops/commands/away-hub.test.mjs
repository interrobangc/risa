// Away mode on a real hub (away.ts and fleet-verbs.ts, RISA-5788): a card is found though no digest of its project
// is out, and the session named to accept cards answers one filed since the digest, from another project's checkout.
// Every project, session and card is fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AS_CARDED } from "../planning/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { hubCall } from "../store/hub.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { storeFor } from "../store/private-store-write.ts";
import { GIT_IDENTITY } from "../test-support/git-init.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { awayCommand } from "./away.ts";

const FLEET = new URL("./fleet-front.ts", import.meta.url).pathname;
const root = tempDir("away-hub-");
const main = join(root, "bakery");
/** @type {Record<string, any>} */ let env;
/** @type {() => Promise<void>} */ let drop;
const hub = (/** @type {string} */ op, /** @type {any} */ args = {}) =>
  hubCall(op, args, { env: { ...process.env, ...env } });
const at = new Date().toISOString();
const digest = (/** @type {string} */ project, more = {}) =>
  hub("records.put", {
    kind: "digest",
    key: project,
    record: { v: 1, project, machine: "larder", at, asks: [], ...more },
    at,
  });
const card = (/** @type {string} */ project) =>
  hub("asks.create", {
    project,
    machine: "larder",
    ask: {
      kind: "question",
      card: true,
      askedAt: at,
      topic: "pears-0",
      text: "Card",
      options: [AS_CARDED, "Steer"],
    },
  }).id;
const fleet = (/** @type {string[]} */ ...args) =>
  runGroup("node", [FLEET, "--main", main, ...args], { encoding: "utf8", env });

beforeAll(async () => {
  const at = await freshHub(join(root, "hub"));
  drop = at.drop;
  const remote = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
  );
  writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: 4242 }));
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  env = toolChildEnv({
    ...GIT_IDENTITY,
    PATH: process.env.PATH ?? "",
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "galley",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "backlog",
    RISA_SESSION_PID: "4242",
    RISA_HUB_URL: at.url,
  });
  storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(root, "writer") } }).write(
    MARKER_FILE,
    () => markerText(["digests", "answers"]),
    "fixture marker",
    { log: () => {} },
  );
});
afterAll(async () => {
  await drop?.();
  removeTemp(root);
});

it("sends a card of a project with no digest, and takes its acceptor's answer before a digest lists it", async () => {
  const id = card("orchard");
  /** @type {string[][]} */
  const [sent, err] = [[], []];
  const code = await awayCommand(["on", "--cards", "backlog"], {
    main,
    env,
    cwd: main,
    out: () => {},
    err: (l) => void err.push(l),
    given: {
      machines: () => [],
      sleep: async () => {},
      sender: async () => (_, text) => {
        sent.push(text);
        return null;
      },
    },
  });
  expect(code).toBe(0);
  // Bakery's own asks are still files: that is said.
  expect(err.join("\n")).toMatch(/on the hub yet: bakery/);
  expect(sent.join("\n")).toContain(`fleet answer orchard ${id} "${AS_CARDED}"`);

  // An older release's dispatcher would drop who accepted it: nothing is filed.
  digest("orchard");
  expect(fleet("answer", "orchard", id, AS_CARDED).status).toBe(1);
  digest("orchard", { judgesCards: true });
  const steer = fleet("answer", "orchard", id, "Steer");
  expect(steer.status, steer.stderr).toBe(1);
  const taken = fleet("answer", "orchard", id, AS_CARDED);
  expect(taken.status, taken.stderr).toBe(0);
  const { answers } = hub("answers.list", { project: "orchard" }).orchard;
  expect(answers).toHaveLength(1);
  expect(answers[0]).toMatchObject({ id, acceptedBy: { project: "bakery", session: "backlog" } });
});
