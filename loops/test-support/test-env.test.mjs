import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { relative, isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { hubUrlOf } from "../config/machine.mjs";
import { servicesPath } from "../config/service-config.ts";
import { storeRoot } from "../../backlog/inbox-store.mjs";
import { NO_CLAUDE_STATE, NO_TAILSCALE, hermeticEnv } from "./test-env.mjs";

// A session's environment: another repo's config and a session's state.
const SESSION = {
  RISA_CONFIG: "/work/other-repo/risa.json",
  RISA_CONFIG_FOUND: "/work/other-repo/risa.json",
  RISA_MACHINE_CONFIG: "/home/sam/.risa/machine.json",
  RISA_SESSION_PID: "4242",
  RISA_SESSION_NAME: "after-split",
  RISA_SESSIONS_DIR: "/home/sam/.risa/sessions",
  RISA_USAGE_DIR: "/home/sam/.risa/usage",
  RISA_MAIN: "/work/other-repo",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  PATH: "/usr/bin:/bin",
  HOME: "/home/sam",
};

describe("hermeticEnv", () => {
  it("turns a session's environment into the fixture's", () => {
    const env = hermeticEnv(SESSION);
    expect(env.RISA_CONFIG).toBe(FIXTURE_CONFIG);
    expect(env.RISA_MACHINE_CONFIG).toBe("");
    for (const name of [
      "RISA_CONFIG_FOUND",
      "RISA_SESSION_PID",
      "RISA_SESSION_NAME",
      "RISA_SESSIONS_DIR",
      "RISA_USAGE_DIR",
      "RISA_MAIN",
      "CLAUDECODE",
      "CLAUDE_CODE_ENTRYPOINT",
    ])
      expect(env).not.toHaveProperty(name);
  });

  it("drops an inherited RISA_CHECK_CAPPED, so an over-cap check-hook test never marks the caller's run capped (RISA-2374)", () => {
    const env = hermeticEnv({ ...SESSION, RISA_CHECK_CAPPED: "/tmp/risa-tooling-capped-x/capped" });
    expect(env).not.toHaveProperty("RISA_CHECK_CAPPED");
  });

  it("drops an inherited CLAUDE_CONFIG_DIR (RISA-1076)", () => {
    const env = hermeticEnv({ ...SESSION, CLAUDE_CONFIG_DIR: "/home/sam/.claude-second" });
    expect(env).not.toHaveProperty("CLAUDE_CONFIG_DIR");
  });

  it("reads no Claude state file, never the machine's ~/.claude.json, whatever the shell held", () => {
    for (const input of [SESSION, { ...SESSION, RISA_CLAUDE_CONFIG: "/home/sam/.claude.json" }])
      expect(hermeticEnv(input).RISA_CLAUDE_CONFIG).toBe(NO_CLAUDE_STATE);
    expect(existsSync(NO_CLAUDE_STATE)).toBe(false);
  });

  it("names no services file, never the machine's ~/.risa/services.json (RISA-1364)", () => {
    for (const input of [SESSION, { ...SESSION, RISA_SERVICES_CONFIG: "/home/sam/.risa/services.json" }]) {
      const env = hermeticEnv(input);
      expect(env.RISA_SERVICES_CONFIG).toBe("");
      expect(servicesPath(env)).toBeNull();
    }
  });

  it("names no hub, never the machine's, whatever the shell held (RISA-1617)", () => {
    for (const input of [
      SESSION,
      { ...SESSION, RISA_HUB_URL: "postgres://fleet:secret@hub.example.test:5432/fleet" },
    ]) {
      const env = hermeticEnv(input);
      expect(env.RISA_HUB_URL).toBe("");
      expect(hubUrlOf({ hub: { url: "postgres://fleet@machine.example.test/fleet" } }, env)).toBeNull();
    }
  });

  it("runs no real tailscale, whatever the shell held", () => {
    for (const input of [SESSION, { ...SESSION, RISA_TAILSCALE: "/usr/local/bin/tailscale" }])
      expect(hermeticEnv(input).RISA_TAILSCALE).toBe(NO_TAILSCALE);
    expect(existsSync(NO_TAILSCALE)).toBe(false);
  });

  it("points the inbox store at the given folder, never an inherited one (RISA-2184)", () => {
    const input = { ...SESSION, RISA_INBOX_STORE: "/home/sam/.risa/inbox-store" };
    expect(hermeticEnv(input, { inboxStore: "/tmp/t" }).RISA_INBOX_STORE).toBe("/tmp/t");
    expect(hermeticEnv(input)).not.toHaveProperty("RISA_INBOX_STORE");
  });

  it("runs this test with an inbox store under the OS temp folder, never the machine's ~/.risa/inbox-store (RISA-2184)", () => {
    // A session's TMPDIR may itself sit in the home folder (~/.risa/tmp/<session>,
    // RISA-2716), so the guarantee is the machine's own store, not the home folder.
    const store = process.env.RISA_INBOX_STORE;
    const within = (root, path) => {
      const rel = relative(root, path);
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
    };
    const machineStore = storeRoot({ HOME: homedir() });
    expect(store).toBeTruthy();
    expect(within(tmpdir(), store) && store !== tmpdir()).toBe(true);
    expect(within(machineStore, store)).toBe(false);
    expect(within(store, machineStore)).toBe(false);
  });

  it("keeps RISA_TEST_CONFIG as the config", () => {
    const env = hermeticEnv({ ...SESSION, RISA_TEST_CONFIG: "/tmp/test/risa.json" });
    expect(env.RISA_CONFIG).toBe("/tmp/test/risa.json");
  });

  it("passes unrelated variables through and leaves its input alone", () => {
    const input = { ...SESSION };
    const env = hermeticEnv(input);
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.HOME).toBe("/home/sam");
    expect(input).toEqual(SESSION);
  });
});
