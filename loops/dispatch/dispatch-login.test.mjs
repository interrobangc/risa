// A tick with the current account logged out (login-check.ts, RISA-4269), on the dispatch fixture:
// the start waits and the question is filed and pushed on the logged-in account. All fictional.
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  asks,
  askFile,
  calls,
  claudeCalls,
  deadRecord,
  env as fixtureEnv,
  main,
  T0,
  setClock,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { loadDispatch, useTickProcess } from "./dispatch-place-fixture.ts";

describe("a tick with the current account logged out", () => {
  useDispatchRepo();
  useTickProcess();

  /** One tick on a machine of two accounts, CONFIG's keys beside them; OUT's folders are logged out. */
  let clock = T0;
  const tickOnce = async (/** @type {string[]} */ out, config = {}) => {
    // Past the last case's cached logins: the dispatcher keeps them LOGIN_TTL_MS.
    setClock((clock += 600));
    const root = dirname(main);
    const claude = join(root, "bin", "claude-login-stub");
    writeFileSync(
      claude,
      `#!/bin/sh
if [ "$1" = auth ]; then
  case " ${out.join(" ")} " in *" $CLAUDE_CONFIG_DIR "*) echo '{"loggedIn":false}';; *) echo '{"loggedIn":true}';; esac
  exit 0
fi
exec "${fixtureEnv.RISA_CLAUDE_BIN}" "$@"
`,
    );
    chmodSync(claude, 0o755);
    const machine = join(root, "machine-login.json");
    const accounts = ["harbor", "lantern"].map((name) => ({ name, dir: `/acct/${name}` }));
    writeFileSync(machine, JSON.stringify({ repos: [], accounts, ...config }));
    const { pathsOf, tick } = await loadDispatch();
    const env = {
      ...fixtureEnv,
      STUB_NEW_MAKE: "1",
      RISA_LOGIN_CHECK: "",
      RISA_CLAUDE_BIN: claude,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "home", "account.json"),
    };
    Object.assign(process.env, env);
    const told = /** @type {string[]} */ ([]);
    const r = await tick(pathsOf(main, env), { env, say: () => {}, tell: (t) => told.push(t) });
    return { ...r, told };
  };
  const loginAsks = () =>
    readdirSync(asks)
      .filter((f) => /^a\d+\.json$/.test(f))
      .map((f) => askFile(f.slice(0, -5)))
      .filter((a) => a.topic === "login");

  it("starts on the other account, asks once and pushes from the logged-in one", async () => {
    setRows([{ topic: "t", state: "planned" }]);
    const r = await tickOnce(["/acct/harbor"]);
    expect(r.lines.filter((l) => l.startsWith("login: ") && !l.includes("asked"))).toEqual([]);
    expect(r.action).toBe("start");
    expect(r.lines.join("\n")).toContain("prd-t: on account lantern");
    expect(loginAsks()).toHaveLength(1);
    expect(loginAsks()[0].defaults).not.toBe(true);
    expect(r.told).toHaveLength(1);
    const pushes = claudeCalls().filter((c) => c.args.includes("dispatch-push") && c.args[0] === "--bg");
    expect(pushes.map((c) => c.configDir)).toEqual(["/acct/lantern"]);
  });

  it("starts nothing with every account logged out, and asks for each", async () => {
    setRows([{ topic: "t", state: "planned" }]);
    const r = await tickOnce(["/acct/harbor", "/acct/lantern"]);
    expect(r.action).toBe("none");
    expect(calls("new")).toEqual([]);
    expect(r.lines.join("\n")).toContain("harbor is logged out");
    expect(loginAsks()).toHaveLength(2);
    // No account could push them: they wait for one.
    expect(loginAsks().map((a) => [a.push, Boolean(a.pushedAt)])).toEqual([
      ["dispatcher", false],
      ["dispatcher", false],
    ]);
    setRows([]);
    await tickOnce(["/acct/harbor"]);
    expect(loginAsks().find((a) => a.text.includes("harbor"))?.pushedAt).toBeTruthy();
  });

  it("machine-locked, reopens a session on its own logged-in account and no other", async () => {
    setRows(["u", "v"].map((topic) => ({ topic, state: "running" })));
    for (const t of ["u", "v"]) worktree(t, `prd/${t}`);
    deadRecord("prd-u", { kind: "prd", topic: "u", account: "harbor" });
    deadRecord("prd-v", { kind: "prd", topic: "v", account: "lantern" });
    const r = await tickOnce(["/acct/harbor"], { accountMode: "machine-locked" });
    expect([r.action, r.summary?.pick.session]).toEqual(["reopen", "prd-v"]);
    expect(r.lines.join("\n")).toContain("not reopened while the Claude account harbor is logged out");
  });

  it("moves a dead lane's record off it, so its reopen leaves it", async () => {
    deadRecord("prd-u", { kind: "prd", topic: "u", account: "harbor" });
    setRows([]);
    const r = await tickOnce(["/acct/harbor"]);
    expect(r.lines.join("\n")).toContain("prd-u: account harbor -> lantern");
  });
});
