// A CLI message to another project with no --to goes to its backlog session (RISA-2573):
// message.mjs cliTo. Two fictional projects (sample, peer) on one machine config (alpha), no
// store; the CLI runs as a child process from sample's main checkout.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { backlogMailbox, listMessages, mailboxDir } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));

/** Projects sample and peer on machine alpha; returns peer's main and a CLI run from sample. */
function fleet() {
  const dir = testTempDir("message-peer-backlog-");
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const checkout = (/** @type {string} */ name) => {
    const main = join(dir, name);
    mkdirSync(main, { recursive: true });
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name }));
    return main;
  };
  const sample = checkout("sample");
  const peer = checkout("peer");
  // An ended backlog record: peer's backlog runs here, so the send is local.
  mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
  writeFileSync(join(peer, ".loops", ".sessions", "backlog.json"), JSON.stringify({ kind: "backlog" }));
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sample }, { path: peer }] }));
  const env = {
    ...process.env,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(sample, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: "",
    RISA_SESSIONS_DIR: "",
    RISA_SESSION: "",
    RISA_SESSION_NAME: "",
  };
  const cli = (/** @type {string[]} */ args) => {
    const r = runGroup(process.execPath, [CLI, "message", ...args, "--main", sample], {
      cwd: sample,
      encoding: "utf8",
      env,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };
  return { peer, cli };
}

describe("a message to another project", () => {
  it("goes to its backlog session with no --to; a report or --to coordinator stays in its mailbox", () => {
    const f = fleet();
    expect(f.cli(["peer", "a fictional item to file"])).toMatch(/--to backlog/);
    expect(listMessages(backlogMailbox(f.peer))).toMatchObject([{ text: "a fictional item to file" }]);

    f.cli(["peer", "Report (bug) from loop in sample: a fictional fault"]);
    f.cli(["peer", "a fictional question", "--to", "coordinator"]);
    expect(listMessages(mailboxDir(f.peer)).map((m) => m.text)).toEqual(
      expect.arrayContaining(["Report (bug) from loop in sample: a fictional fault", "a fictional question"]),
    );
    expect(listMessages(backlogMailbox(f.peer))).toHaveLength(1);
  });
});
