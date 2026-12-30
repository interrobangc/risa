// The staged hub URL and the switch (loops/store/hub-rotate.ts, and connect in loops/store/hub-db.ts),
// in temp homes, with no database: connect's opener is a stand-in.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  lstatSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { HubDown, connect } from "./hub-db.ts";
import {
  NEXT_URL_FILE,
  fingerprintOf,
  promote,
  sameServer,
  stage,
  stagedBase,
  stagedFingerprint,
  stagedUrl,
  withPassword,
} from "./hub-rotate.ts";
import { hubEnv } from "./live-backend.ts";
import { urlParts } from "./pg-tools.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

// Fictional: a hub on a made-up tailnet address, and made-up passwords.
const OLD = "postgres://fleet:old-pass@100.64.9.9:5432/fleet";
const NEW_PASS = "n3w/p@ss:w%rd?#";
const EXTRA = { repos: [], tags: ["harbor"], lanes: 3 };

/** A temp home with a machine.json (RAW, default EXTRA with hub.url OLD); its env and path. */
function home(raw = { ...EXTRA, hub: { url: OLD } }, mode = 0o640) {
  const dir = testTempDir("hub-rotate-");
  mkdirSync(join(dir, ".risa"));
  const path = join(dir, ".risa", "machine.json");
  writeFileSync(path, JSON.stringify(raw));
  chmodSync(path, mode);
  return { dir, path, env: { HOME: dir } };
}

const machine = (path) => JSON.parse(readFileSync(path, "utf8"));

/** An opener that refuses each URL in REFUSE with CODE and opens the rest; its calls. */
function opener(refuse, code = "28P01") {
  const calls = [];
  const open = async (url) => {
    calls.push(url);
    if (refuse.includes(url))
      throw Object.assign(new Error('password authentication failed for user "fleet"'), { code });
    return { url, end: async () => {} };
  };
  return { open, calls };
}

describe("staging", () => {
  it("stages the URL with the new password, 0600, with its fingerprint", () => {
    const h = home();
    expect(stage({ password: NEW_PASS, env: h.env })).toBe(true);
    const url = stagedUrl({ env: h.env });
    expect(url).not.toBe(OLD);
    expect(url).toContain(encodeURIComponent(NEW_PASS));
    expect(urlParts(url)).toEqual({ ...urlParts(OLD), password: NEW_PASS });
    expect(stagedBase({ env: h.env })).toBe(OLD);
    expect(statSync(join(h.dir, NEXT_URL_FILE)).mode & 0o777).toBe(0o600);
    expect(stagedFingerprint({ env: h.env })).toBe(fingerprintOf(NEW_PASS));
    expect(stagedFingerprint({ env: h.env })).not.toBe(fingerprintOf("another-pass"));
    expect(fingerprintOf(NEW_PASS)).toMatch(/^[0-9a-f]{16}$/);
    expect(readdirSync(join(h.dir, ".risa")).sort()).toEqual(["hub-url-next", "machine.json"]);
  });

  it("gives null with no file or an empty one", () => {
    const h = home();
    expect(stagedUrl({ env: h.env })).toBeNull();
    expect(stagedFingerprint({ env: h.env })).toBeNull();
    writeFileSync(join(h.dir, NEXT_URL_FILE), "");
    expect(stagedUrl({ env: h.env })).toBeNull();
    expect(stagedBase({ env: h.env })).toBeNull();
  });

  it("says a staged file that won't parse by its name alone, never its text (RISA-3653)", () => {
    const h = home();
    const file = join(h.dir, NEXT_URL_FILE);
    writeFileSync(file, NEW_PASS);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(stagedUrl({ env: h.env })).toBeNull();
      const lines = error.mock.calls.map((call) => call.join(" "));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^hub-rotate: /);
      expect(lines[0]).toContain(file);
      // JSON.parse's own message quotes the text's start.
      expect(lines[0]).not.toContain(NEW_PASS.slice(0, 3));
    } finally {
      error.mockRestore();
    }
  });

  it("swaps the password and nothing else", () => {
    expect(withPassword(OLD, "x y")).toBe("postgres://fleet:x%20y@100.64.9.9:5432/fleet");
    expect(sameServer(OLD, withPassword(OLD, "other"))).toBe(true);
    expect(sameServer(OLD, "postgres://fleet:old-pass@100.64.9.9/fleet")).toBe(true);
    expect(sameServer(OLD, "postgres://fleet:old-pass@100.64.9.8:5432/fleet")).toBe(false);
    expect(sameServer(OLD, "postgres://fleet:old-pass@100.64.9.9:5433/fleet")).toBe(false);
    expect(sameServer(OLD, "postgres://fleet_read:old-pass@100.64.9.9:5432/fleet")).toBe(false);
    expect(sameServer(OLD, "postgres://fleet:old-pass@100.64.9.9:5432/fleet_drill_1")).toBe(false);
    expect(sameServer(OLD, "pglite:")).toBe(false);
  });

  it("with no hub object, stages nothing and promotes nothing", () => {
    const h = home(EXTRA);
    expect(stage({ password: NEW_PASS, env: h.env })).toBe(false);
    expect(existsSync(join(h.dir, NEXT_URL_FILE))).toBe(false);
    writeFileSync(
      join(h.dir, NEXT_URL_FILE),
      JSON.stringify({ url: withPassword(OLD, NEW_PASS), base: OLD }),
    );
    const before = readFileSync(h.path, "utf8");
    expect(promote({ env: h.env })).toBe(false);
    expect(readFileSync(h.path, "utf8")).toBe(before);
  });
});

describe("promote", () => {
  it("sets hub.url, keeps every other key and the mode, leaves no temp file, once", () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    expect(promote({ env: h.env })).toBe(true);
    expect(machine(h.path)).toEqual({ ...EXTRA, hub: { url: withPassword(OLD, NEW_PASS) } });
    expect(readFileSync(h.path, "utf8")).toBe(
      `${JSON.stringify({ ...EXTRA, hub: { url: withPassword(OLD, NEW_PASS) } }, null, 2)}\n`,
    );
    expect(statSync(h.path).mode & 0o777).toBe(0o640);
    expect(readdirSync(join(h.dir, ".risa")).sort()).toEqual(["hub-url-next", "machine.json"]);
    expect(promote({ env: h.env })).toBe(false);
  });

  it("never writes over a hub.url changed by hand since", () => {
    for (const hand of ["postgres://fleet:old-pass@100.64.7.7:5432/fleet", withPassword(OLD, "hand-set")]) {
      const h = home();
      stage({ password: NEW_PASS, env: h.env });
      expect(promote({ env: h.env })).toBe(true);
      const raw = machine(h.path);
      raw.hub.url = hand;
      writeFileSync(h.path, JSON.stringify(raw));
      expect(promote({ env: h.env })).toBe(false);
      expect(machine(h.path).hub.url).toBe(hand);
    }
  });

  it("keeps a symlinked machine.json a symlink", () => {
    const h = home();
    const target = join(h.dir, "dotfiles-machine.json");
    writeFileSync(target, readFileSync(h.path));
    chmodSync(target, 0o600);
    const link = h.path;
    rmSync(link);
    symlinkSync(target, link);
    stage({ password: NEW_PASS, env: h.env });
    expect(promote({ env: h.env })).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(machine(target).hub.url).toBe(withPassword(OLD, NEW_PASS));
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("leaves a valid machine.json after twenty promotions at once", () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const mod = fileURLToPath(new URL("./hub-rotate.ts", import.meta.url));
    const script = [
      `const { promote } = await import(${JSON.stringify(mod)});`,
      "await new Promise((r) => setTimeout(r, 300 - (Date.now() % 300)));",
      "promote();",
    ].join("\n");
    const loop = `for i in $(seq 20); do node --input-type=module -e "$0" & done; wait`;
    const r = runGroup("bash", ["-c", loop, script], {
      env: { ...process.env, HOME: h.dir, RISA_MACHINE_CONFIG: h.path },
      encoding: "utf8",
      limit: 60,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(machine(h.path)).toEqual({ ...EXTRA, hub: { url: withPassword(OLD, NEW_PASS) } });
    expect(readdirSync(join(h.dir, ".risa")).sort()).toEqual(["hub-url-next", "machine.json"]);
  });
});

describe("connect's switch", () => {
  it("switches a refused URL to the staged one and promotes it", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const next = stagedUrl({ env: h.env });
    const { open, calls } = opener([OLD]);
    const db = await connect(OLD, { open, env: h.env });
    expect(db.url).toBe(next);
    expect(calls).toEqual([OLD, next]);
    expect(machine(h.path).hub.url).toBe(next);
    expect(machine(h.path).tags).toEqual(EXTRA.tags);
  });

  it("switches and promotes as a hub call's child sees it (hubEnv)", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const env = hubEnv(h.env);
    expect(env.RISA_HUB_URL).toBe(OLD);
    const { open } = opener([OLD]);
    const db = await connect(env.RISA_HUB_URL, { open, env });
    expect(db.url).toBe(stagedUrl({ env: h.env }));
    expect(machine(h.path).hub.url).toBe(stagedUrl({ env: h.env }));
  });

  it("switches a URL set by hand but leaves machine.json alone", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const before = readFileSync(h.path, "utf8");
    const hand = withPassword(OLD, "hand-set");
    const env = hubEnv({ ...h.env, RISA_HUB_URL: hand });
    const { open } = opener([hand]);
    const db = await connect(env.RISA_HUB_URL, { open, env });
    expect(db.url).toBe(stagedUrl({ env: h.env }));
    expect(readFileSync(h.path, "utf8")).toBe(before);
  });

  const stays = {
    "no staged file": { staged: null },
    "a staged URL equal to the one tried": { staged: OLD },
    "a staged URL for another user": { staged: "postgres://fleet_read:new@100.64.9.9:5432/fleet" },
    "a staged URL for another database": { staged: "postgres://fleet:new@100.64.9.9:5432/fleet_drill_1" },
    "a timeout": { code: "CONNECT_TIMEOUT" },
    "a refused connection": { code: "ECONNREFUSED" },
  };
  for (const [name, { staged, code }] of Object.entries(stays))
    it(`is HubDown as before with ${name}`, async () => {
      const h = home();
      if (staged !== null)
        writeFileSync(
          join(h.dir, NEXT_URL_FILE),
          JSON.stringify({ url: staged ?? withPassword(OLD, NEW_PASS), base: OLD }),
        );
      const before = readFileSync(h.path, "utf8");
      const { open, calls } = opener([OLD], code);
      await expect(connect(OLD, { open, env: h.env })).rejects.toBeInstanceOf(HubDown);
      expect(calls).toEqual([OLD]);
      expect(readFileSync(h.path, "utf8")).toBe(before);
    });

  it("with staged false, a refused password is HubDown at once: no staged URL, no promote", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const before = readFileSync(h.path, "utf8");
    const { open, calls } = opener([OLD]);
    const err = await connect(OLD, { open, env: h.env, staged: false }).catch((e) => e);
    expect(err).toBeInstanceOf(HubDown);
    expect(err.message).toContain("postgres://fleet:***@100.64.9.9:5432/fleet doesn't answer");
    expect(calls).toEqual([OLD]);
    expect(readFileSync(h.path, "utf8")).toBe(before);
  });

  it("names the first URL, redacted, when both are refused", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const next = stagedUrl({ env: h.env });
    const { open, calls } = opener([OLD, next]);
    const err = await connect(OLD, { open, env: h.env }).catch((e) => e);
    expect(err).toBeInstanceOf(HubDown);
    expect(calls).toEqual([OLD, next]);
    expect(err.message).toContain("postgres://fleet:***@100.64.9.9:5432/fleet");
    for (const secret of ["old-pass", NEW_PASS, encodeURIComponent(NEW_PASS)])
      expect(err.message).not.toContain(secret);
    expect(machine(h.path).hub.url).toBe(OLD);
  });

  it("never reads the staged file for a pglite URL", async () => {
    const h = home();
    stage({ password: NEW_PASS, env: h.env });
    const read = [];
    const env = new Proxy(h.env, {
      get: (t, k) => (read.push(k), t[/** @type {string} */ (k)]),
    });
    const { open, calls } = opener([]);
    const db = await connect("pglite:", { open, env });
    await db.end();
    expect(read).toEqual([]);
    expect(calls).toEqual([]);
  });
});
