// The lanes a swap unpins (lane-accounts.ts, RISA-1508): which record loses its account, and what is left
// alone. Every machine config, state file, session record and account here is a temp, fictional one.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountChoice } from "../providers/door.ts";
import { recordedAccount } from "../sessions/record.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { clearLaneAccounts, unpinned } from "./lane-accounts.ts";

const SWAP_AT = "2026-03-04T12:00:00.000Z";
const BEFORE = "2026-03-04T11:00:00.000Z";
const AFTER = "2026-03-04T12:30:00.000Z";
const lane = { kind: "prd", managed: true, pid: 1 };

describe("which record a swap unpins (unpinned)", () => {
  const at = Date.parse(SWAP_AT);
  it("one stamped with another account, not after the swap", () => {
    expect(unpinned({ account: "personal", accountAt: BEFORE }, "work", at)).toBe(true);
    expect(unpinned({ account: "personal", accountAt: SWAP_AT }, "work", at)).toBe(true);
    // No time, or one that is none: it can't be told to be newer.
    expect(unpinned({ account: "personal" }, "work", at)).toBe(true);
    expect(unpinned({ account: "personal", accountAt: "noon" }, "work", at)).toBe(true);
    expect(unpinned({ account: "personal", accountAt: AFTER }, "work", NaN)).toBe(true);
  });

  it("never the new account's, one moved since, or one with no account", () => {
    expect(unpinned({ account: "work", accountAt: BEFORE }, "work", at)).toBe(false);
    expect(unpinned({ account: "personal", accountAt: AFTER }, "work", at)).toBe(false);
    expect(unpinned({ kind: "prd" }, "work", at)).toBe(false);
    expect(unpinned(null, "work", at)).toBe(false);
  });
});

describe("a swap unpins the lanes stamped before it (clearLaneAccounts)", () => {
  /** @type {string} */
  let root;
  /** @type {string} */
  let sessions;
  /** @type {import("vitest").MockInstance} */
  let said;
  beforeEach(() => {
    root = testTempDir("lane-accounts-");
    sessions = join(root, "repo", ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    said = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => said.mockRestore());
  const put = (/** @type {string} */ name, /** @type {object} */ record) =>
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record));
  const recordOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));

  it("clears those alone, each record's other fields and their order kept", () => {
    put("prd-dawn", { topic: "dawn", account: "personal", accountAt: BEFORE, ...lane });
    put("prd-dusk", { ...lane, topic: "dusk", account: "personal", accountAt: AFTER });
    put("prd-noon", { ...lane, topic: "noon", account: "work" });
    put("prd-bare", { ...lane, topic: "bare" });
    const kept = ["prd-dusk", "prd-noon", "prd-bare"].map((n) => [n, recordOf(n)]);
    expect(clearLaneAccounts(sessions, "work", SWAP_AT)).toEqual(["prd-dawn"]);
    expect(Object.entries(recordOf("prd-dawn"))).toEqual(Object.entries({ topic: "dawn", ...lane }));
    expect(["prd-dusk", "prd-noon", "prd-bare"].map((n) => [n, recordOf(n)])).toEqual(kept);
    expect(said).not.toHaveBeenCalled();
    // Atomic writes leave nothing behind.
    expect(readdirSync(sessions).filter((f) => !f.endsWith(".json"))).toEqual([]);
  });

  it("passes over a dot file, an unreadable record and a stray name, and clears the rest", () => {
    const stamp = { ...lane, account: "personal", accountAt: BEFORE };
    put(".hidden", stamp);
    writeFileSync(join(sessions, "prd-broken.json"), "{ half");
    put("a stray", stamp);
    writeFileSync(join(sessions, "notes.txt"), "{}");
    put("prd-zinc", stamp);
    expect(clearLaneAccounts(sessions, "work", SWAP_AT)).toEqual(["prd-zinc"]);
    expect(recordOf(".hidden")).toEqual(stamp);
    expect(recordOf("a stray")).toEqual(stamp);
    expect(readFileSync(join(sessions, "prd-broken.json"), "utf8")).toBe("{ half");
    // The two that were records or looked like one are named.
    const lines = said.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("prd-broken"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("a stray"))).toHaveLength(1);
  });

  it("does nothing without a records' folder", () => {
    expect(clearLaneAccounts(join(root, "nowhere"), "work", SWAP_AT)).toEqual([]);
    expect(clearLaneAccounts(null, "work", SWAP_AT)).toEqual([]);
  });

  it("so an unpinned lane reopens on the new account, and one moved since keeps its own", () => {
    const main = join(root, "repo");
    const machine = join(root, "machine.json");
    const accounts = ["personal", "work"].map((name) => ({ name, dir: `/acct/${name}` }));
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }], accounts }));
    const env = childEnv({
      HOME: root,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_SESSIONS_DIR: sessions,
    });
    const choice = (/** @type {string} */ session) =>
      accountChoice({ main, pin: "orchestrator", account: recordedAccount(main, session, env), env });
    put("prd-dawn", { ...lane, account: "personal", accountAt: BEFORE });
    put("prd-dusk", { ...lane, account: "personal", accountAt: AFTER });
    writeFileSync(join(root, "account.json"), JSON.stringify({ account: "work", at: SWAP_AT }));
    // The stamp outranks the swap until it is cleared.
    expect(choice("prd-dawn")?.dir).toBe("/acct/personal");
    clearLaneAccounts(sessions, "work", SWAP_AT);
    expect(choice("prd-dawn")).toEqual({ dir: "/acct/work", from: "the current account (work)" });
    expect(choice("prd-dusk")?.dir).toBe("/acct/personal");
  });
});
