// A program's login: Codex's, and the refusal of a start (login.ts, RISA-4269); Claude's login
// itself is in fleet/state-accounts.test.mjs. Every home is a temp one, every CLI a stub.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOGIN_TTL_MS } from "./login.ts";
import { account as claudeAccounts, fingerprintOf } from "./claude/login.ts";
import { noteLogin } from "./login-refusals.ts";
import { account as codexAccounts, parseCodexLogin } from "./codex/login.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const OUT = { status: 1, out: "Not logged in\n" };
const IN = { status: 0, out: "Logged in using ChatGPT\n" };

describe("fingerprintOf", () => {
  it("hashes the lower-cased email and the organisation; null when either is missing", () => {
    const a = fingerprintOf({ email: "Quill@Example.test", orgId: "org-1" });
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprintOf({ email: "quill@example.test", orgId: "org-1" })).toBe(a);
    expect(fingerprintOf({ email: "quill@example.test", orgId: "org-2" })).not.toBe(a);
    expect(fingerprintOf({ email: "quill@example.test" })).toBeNull();
    expect(fingerprintOf({ orgId: "org-1" })).toBeNull();
  });
});

describe("Codex's login", () => {
  it("is out only when the status says so; a missing or odd codex is unknown", () => {
    expect(parseCodexLogin(OUT)).toBe(false);
    expect(parseCodexLogin(IN)).toBe(true);
    expect(parseCodexLogin({ status: 0, out: "WARNING: an odd home\nLogged in using an API key" })).toBe(
      true,
    );
    expect(parseCodexLogin({ status: null, out: "" })).toBeNull();
    expect(parseCodexLogin({ status: 2, out: "error: unknown command" })).toBeNull();
  });

  it("is asked again when auth.json changes or the answer is old, and kept over a failed call", () => {
    const home = testTempDir("codex-login-");
    const auth = join(home, ".codex", "auth.json");
    mkdirSync(join(home, ".codex"));
    let answer = /** @type {{ status: number | null, out: string }} */ (OUT);
    let calls = 0;
    const cache = new Map();
    const at = (/** @type {number} */ now) =>
      codexAccounts.login(null, { run: () => (calls++, answer), cache, now, env: { HOME: home } }).loggedIn;
    expect([at(NOW), at(NOW + 1000), calls]).toEqual([false, false, 1]);
    answer = IN;
    writeFileSync(auth, "{}");
    expect([at(NOW + 2000), calls]).toEqual([true, 2]);
    utimesSync(auth, 1, 1);
    answer = { status: null, out: "" };
    expect([at(NOW + 3000), calls]).toEqual([true, 3]);
    expect([at(NOW + 3000 + LOGIN_TTL_MS), calls]).toEqual([true, 4]);
  });
});

describe("a refusal to start", () => {
  const home = "/home/quill";
  const claude = (/** @type {boolean} */ loggedIn) => () => ({
    status: 0,
    out: JSON.stringify({ loggedIn }),
  });

  it("refuses a logged-out account and names the line that logs it in", () => {
    const env = { HOME: home };
    expect(claudeAccounts.refusal("/acct/lantern", { env, run: claude(false) })).toContain(
      "CLAUDE_CONFIG_DIR=/acct/lantern claude auth login",
    );
    expect(codexAccounts.refusal(null, { env, run: () => OUT })).toContain("codex login");
  });

  it("refuses one whose login or billing was refused though it reads logged in, until that is cleared (RISA-4672)", () => {
    const env = /** @type {any} */ ({ HOME: home, RISA_ACCOUNT_STATE: join(testTempDir("refused-"), "account.json") }); // prettier-ignore
    const refusal = () => claudeAccounts.refusal("/acct/lantern", { env, run: claude(true) });
    noteLogin(env, "/acct/lantern", { refusedAt: NOW, error: "authentication_failed" });
    expect(refusal()).toContain("had its login refused");
    expect(refusal()).toContain("CLAUDE_CONFIG_DIR=/acct/lantern claude auth login");
    noteLogin(env, "/acct/lantern", { goodAt: NOW + 1 });
    expect(refusal()).toBeNull();
  });

  it("lets a logged-in, an unknown and an unchecked one start", () => {
    const env = { HOME: home };
    const failed = () => {
      throw new Error("no claude");
    };
    expect(claudeAccounts.refusal(null, { env, run: claude(true) })).toBeNull();
    expect(claudeAccounts.refusal(null, { env, run: failed })).toBeNull();
    expect(codexAccounts.refusal(null, { env, run: () => IN })).toBeNull();
    expect(
      claudeAccounts.refusal(null, { env: { ...env, RISA_LOGIN_CHECK: "off" }, run: claude(false) }),
    ).toBeNull();
  });

  it("unsets the folder for Claude Code's default account, whose status reads logged out with it set", () => {
    expect(claudeAccounts.loginLine(join(home, ".claude"), { HOME: home })).toBe(
      "env -u CLAUDE_CONFIG_DIR claude auth login",
    );
  });
});
