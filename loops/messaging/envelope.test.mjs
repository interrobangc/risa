import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { machineKey, publicKeyOf, signEnvelope, verifyEnvelope } from "./envelope.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

// A test's faults for linkSync and unlinkSync; the real ones run when unset.
const faults = vi.hoisted(() => ({ link: null, unlink: null }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = /** @type {typeof import("node:fs")} */ (await importOriginal());
  return {
    ...fs,
    linkSync: (/** @type {any[]} */ ...a) => (faults.link ?? fs.linkSync)(...a),
    unlinkSync: (/** @type {any[]} */ ...a) => (faults.unlink ?? fs.unlinkSync)(...a),
  };
});
afterEach(() => {
  faults.link = faults.unlink = null;
});

const ENVELOPE = pathToFileURL(join(import.meta.dirname, "envelope.ts")).href;
const RACERS = 8;

// Each racer, once loaded, marks itself ready and waits until all are; then all make the
// first key at once and print its public key (or the error). A write to the key's folder
// pauses between creating its file and filling it until every racer has finished or
// paused too: a reader that can see a half-written key sees it.
const RACER = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
const { READY, SYNC, RACERS, RISA_MACHINE_KEY } = process.env;
const write = fs.writeFileSync;
const mark = (folder, name) => write(join(folder, name + "-" + process.pid), "");
const all = (folder) => fs.readdirSync(folder).length >= Number(RACERS);
fs.writeFileSync = (file, data, opts) => {
  if (!String(file).startsWith(RISA_MACHINE_KEY)) return write(file, data, opts);
  const fd = fs.openSync(file, opts?.flag ?? "w", opts?.mode ?? 0o666);
  try {
    mark(SYNC, "paused");
    while (!all(SYNC)) {}
    fs.writeSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
};
syncBuiltinESMExports();
const { machineKey } = await import(process.env.ENVELOPE);
mark(READY, "ready");
while (!all(READY)) {}
try {
  console.log("key " + machineKey().publicKey);
} catch (e) {
  console.log("error " + e.message);
}
mark(SYNC, "done");
`;

describe("the signature", () => {
  // As release v0.39.0 signed it, with an ed25519 key of 32 sevens: another release must check
  // what this one signs, and the other way round.
  const seed = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]);
  const key = createPrivateKey({ key: seed, format: "der", type: "pkcs8" });
  const PUBLIC = "MCowBQYDK2VwAyEA6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=";
  const SIG = "KCgYCN9/OvBO/yldqtWJ+nsT7l5fPZXn+Bnez1NFpMSP9swsoXIXzaSd++9dFB/myEsCjW7PDako1b2n92vCAA==";
  const record = {
    id: "galley-1764493200000-abc123",
    from: { project: "bakery", machine: "galley", session: "backlog" },
    to: "mill",
    session: "coordinator",
    text: "The flour is in",
    sentAt: "2026-11-30T09:00:00.000Z",
    inReplyTo: null,
  };

  test("is the last release's, and the last release's checks here", () => {
    expect(publicKeyOf(key)).toBe(PUBLIC);
    expect(signEnvelope(record, key).sig).toBe(SIG);
    expect(verifyEnvelope({ ...record, sig: SIG }, PUBLIC)).toBe(true);
    expect(verifyEnvelope({ ...record, text: "The flour is out", sig: SIG }, PUBLIC)).toBe(false);
  });
});

describe("machineKey", () => {
  test("racing first calls all get one whole key, no temp file left", () => {
    const dir = testTempDir("envelope-race");
    const racer = join(dir, "racer.mjs");
    const keys = join(dir, "keys");
    const ready = join(dir, "ready");
    const sync = join(dir, "sync");
    writeFileSync(racer, RACER);
    mkdirSync(ready);
    mkdirSync(sync);
    const script = `for i in $(seq ${RACERS}); do node "$1" & done; wait`;
    const r = runGroup("bash", ["-c", script, "racers", racer], {
      encoding: "utf8",
      limit: 60,
      env: {
        ...process.env,
        ENVELOPE,
        READY: ready,
        SYNC: sync,
        RACERS: String(RACERS),
        RISA_MACHINE_KEY: join(keys, "machine.key"),
      },
    });
    // Listed before the parent's own call, whose sweep would remove a dead racer's temp.
    const left = readdirSync(keys);
    const key = machineKey({ RISA_MACHINE_KEY: join(keys, "machine.key") });
    expect(String(r.stdout).trim().split("\n")).toEqual(Array(RACERS).fill(`key ${key.publicKey}`));
    expect(readFileSync(key.path, "utf8")).toMatch(
      /^-----BEGIN PRIVATE KEY-----\n[\s\S]+-----END PRIVATE KEY-----\n$/,
    );
    expect(statSync(key.path).mode & 0o777).toBe(0o600);
    expect(left).toEqual(["machine.key"]);
  });

  test("an existing key is read, not replaced", () => {
    const dir = testTempDir("envelope-existing");
    const path = join(dir, "machine.key");
    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    writeFileSync(path, pem, { mode: 0o644 });
    const key = machineKey({ RISA_MACHINE_KEY: path });
    expect(key.publicKey).toBe(publicKeyOf(privateKey));
    expect(readFileSync(path, "utf8")).toBe(pem);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("a dead maker's temp file of this host is gone after the next call; a live one's and another host's stay", () => {
    const dir = testTempDir("envelope-stale");
    const path = join(dir, "machine.key");
    const here = Buffer.from(hostname(), "utf8").toString("hex");
    const there = Buffer.from(`${hostname()}-other`, "utf8").toString("hex");
    const stale = `${path}.${here}.1001.0a1b2c.tmp`;
    const live = `${path}.${here}.1002.0a1b2c.tmp`;
    const other = `${path}.${there}.1001.0a1b2c.tmp`;
    const alive = (/** @type {number} */ pid) => pid === 1002;
    for (const file of [stale, live, other]) writeFileSync(file, "half");
    machineKey({ RISA_MACHINE_KEY: path }, { alive });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(other)).toBe(true);
    // A key already in place: the sweep runs on the read too.
    writeFileSync(stale, "half");
    machineKey({ RISA_MACHINE_KEY: path }, { alive });
    expect(existsSync(stale)).toBe(false);
  });

  test("a link failure other than EEXIST is the error thrown, even when the temp's unlink fails", () => {
    const dir = testTempDir("envelope-link");
    const path = join(dir, "machine.key");
    const link = Object.assign(new Error("link failed"), { code: "EPERM" });
    const unlink = Object.assign(new Error("unlink failed"), { code: "EBUSY" });
    faults.link = () => {
      throw link;
    };
    faults.unlink = () => {
      throw unlink;
    };
    let thrown;
    try {
      machineKey({ RISA_MACHINE_KEY: path });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(link);
    expect(thrown.suppressed).toBe(unlink);
    expect(existsSync(path)).toBe(false);
  });
});
