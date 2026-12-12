// A CLI message to another project with no --to goes to its backlog session (RISA-2573):
// message.mjs cliTo. Two fictional projects (sample, peer) on one machine config (alpha),
// sharing an inbox store with `messages` on the hub and no hub reachable; the CLI runs as a
// child process from sample's main checkout, and a send is the signed envelope in the
// machine's outbox, its `session` the one it is addressed to (null: the project's mailbox).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HOMES_FILE } from "../fleet/home.mjs";
import { entries, outboxDir } from "./outbox.mjs";
import { MARKER_FILE, markerText } from "../store/live-backend.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));
// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
/** STDERR without the hub-down notice (said once a machine, at the first send it queues). */
const unnoticed = (/** @type {string} */ stderr) =>
  stderr.replace(/^fleet: the hub can't serve the messages .*\n/m, "");
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/** Projects sample and peer on machine alpha; returns a CLI run from sample and the outbox's sends to peer. */
function fleet() {
  const dir = testTempDir("message-peer-backlog-");
  const remote = join(dir, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const checkout = (/** @type {string} */ name) => {
    const main = join(dir, name);
    mkdirSync(main, { recursive: true });
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name, inbox: { repo: remote } }));
    return main;
  };
  const sample = checkout("sample");
  const peer = checkout("peer");
  // An ended backlog record: peer's backlog runs here.
  mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
  writeFileSync(join(peer, ".loops", ".sessions", "backlog.json"), JSON.stringify({ kind: "backlog" }));
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sample }, { path: peer }] }));
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(sample, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: "",
    RISA_SESSIONS_DIR: "",
    RISA_SESSION: "",
    RISA_SESSION_NAME: "",
    RISA_HUB_URL: DEAD,
    RISA_MACHINE_KEY: join(dir, "alpha.key"),
  };
  const store = storeFor(remote, { env });
  const home = { machine: "alpha", since: "2026-11-28T10:00:00Z" };
  store.write(HOMES_FILE, () => `${JSON.stringify({ sample: home, peer: home })}\n`, "homes", {
    log: () => {},
  });
  store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  const cli = (/** @type {string[]} */ args) => {
    const r = runGroup(process.execPath, [CLI, "message", ...args, "--main", sample], {
      cwd: sample,
      encoding: "utf8",
      env,
    });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };
  /** The outbox's sends to peer: each text and the session it is addressed to (null: the project's). */
  const sent = () =>
    Object.fromEntries(
      entries({ dir: outboxDir(env) })
        .filter((e) => e.to === "peer")
        .map((e) => [e.text, e.session ?? null]),
    );
  return { cli, sent };
}

describe("a message to another project", () => {
  it("goes to its backlog session with no --to; a report goes to its mailbox and --to coordinator to its coordinator", () => {
    const f = fleet();
    f.cli(["peer", "a fictional item to file"]);
    expect(f.sent()).toEqual({ "a fictional item to file": "backlog" });

    f.cli(["peer", "Report (bug) from loop in sample: a fictional fault"]);
    f.cli(["peer", "a fictional question", "--to", "coordinator"]);
    expect(f.sent()).toEqual({
      "a fictional item to file": "backlog",
      "Report (bug) from loop in sample: a fictional fault": null,
      "a fictional question": "coordinator",
    });
  });
});
