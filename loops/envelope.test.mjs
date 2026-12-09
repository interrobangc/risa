import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { machineKey, publicKeyOf } from "./envelope.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const ENVELOPE = pathToFileURL(join(import.meta.dirname, "envelope.mjs")).href;
const RACERS = 8;
const ROUNDS = 4; // a lost race is narrow: each round is a fresh first key

// Each racer waits on the start marker, then makes the first key and prints its public key.
const RACER = `
import { existsSync } from "node:fs";
const { machineKey } = await import(process.env.ENVELOPE);
while (!existsSync(process.env.START)) {}
try {
  console.log("key " + machineKey().publicKey);
} catch (e) {
  console.log("error " + e.message);
}
`;

describe("machineKey", () => {
  test("racing first calls all get one whole key, no temp file left", () => {
    const dir = testTempDir("envelope-race");
    const racer = join(dir, "racer.mjs");
    writeFileSync(racer, RACER);
    for (let round = 0; round < ROUNDS; round++) {
      const keys = join(dir, `keys${round}`);
      const start = join(dir, `start${round}`);
      // Every racer is started, then the marker lets them all go at once.
      const script = `for i in $(seq ${RACERS}); do node "$1" & done; touch "$2"; wait`;
      const r = runGroup("bash", ["-c", script, "racers", racer, start], {
        encoding: "utf8",
        limit: 60,
        env: { ...process.env, ENVELOPE, START: start, RISA_MACHINE_KEY: join(keys, "machine.key") },
      });
      const key = machineKey({ RISA_MACHINE_KEY: join(keys, "machine.key") });
      expect(String(r.stdout).trim().split("\n")).toEqual(Array(RACERS).fill(`key ${key.publicKey}`));
      expect(readFileSync(key.path, "utf8")).toMatch(
        /^-----BEGIN PRIVATE KEY-----\n[\s\S]+-----END PRIVATE KEY-----\n$/,
      );
      expect(statSync(key.path).mode & 0o777).toBe(0o600);
      expect(readdirSync(keys)).toEqual(["machine.key"]);
    }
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
});
