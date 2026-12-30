// The envelope (direct-messaging): the machine's ed25519 key and the signature a hub-borne
// message record carries. The only module that builds or checks one.
//
//   machineKey(env, opts)      this machine's key pair: the private key (PKCS#8 PEM) at
//                              ~/.risa/machine.key (RISA_MACHINE_KEY overrides the path),
//                              made once (written whole, then linked in), kept 0600;
//                              a dead maker's temp file beside it removed, only one
//                              this host made (OPTS.alive judges a pid, for tests);
//                              { privateKey, publicKey, path }
//   publicKeyOf(privateKey)    the public key's text: base64 of its SPKI DER, as published
//   envelopeBytes(record)      the signed bytes: the JSON array [id, from.project,
//                              from.machine, from.session, to, session, text, sentAt,
//                              inReplyTo], an absent one null
//   signEnvelope(record, key)  RECORD with `sig` (base64 ed25519 over its signed bytes)
//   verifyEnvelope(record, pk) whether RECORD's `sig` verifies under the published key PK
//
// A key proves the machine only: the agents on one machine share one user (the card's
// _Won't do_). No dependency: node:crypto. Imports no package.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";

/** A private key object. */
type PrivateKey = ReturnType<typeof createPrivateKey>;

/** The key file's name, under ~/.risa. */
export const KEY_FILE = "machine.key";

/** The key file's path: RISA_MACHINE_KEY, else ~/.risa/machine.key. */
export const keyPath = (env: NodeJS.ProcessEnv = process.env): string =>
  env.RISA_MACHINE_KEY || join(env.HOME || homedir(), ".risa", KEY_FILE);

/** The public key's text for PRIVATEKEY (a KeyObject): base64 SPKI DER. */
export const publicKeyOf = (privateKey: PrivateKey): string =>
  createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");

/** PEM's private key, an ed25519 one, else an Error naming FILE. */
function parseKey(pem: string, file: string): PrivateKey {
  let key: PrivateKey;
  try {
    key = createPrivateKey(pem);
  } catch (e) {
    throw new Error(
      `${file} is not a private key (${e instanceof Error ? e.message : e}): move it away to make a new one`,
      { cause: e },
    );
  }
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error(
      `${file} holds a ${key.asymmetricKeyType} key, not an ed25519 one: move it away to make a new one`,
    );
  return key;
}

/** Whether PID is a live process (one we may not signal is live too). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((e as NodeJS.ErrnoException).code === "EPERM") return true;
    throw e;
  }
}

/** This host's part of a temp file's name: its hostname, hex (a name may hold dots). */
const hostPart = () => Buffer.from(hostname(), "utf8").toString("hex");

/**
 * Remove the temp files (PATH.<host>.<pid>.<hex>.tmp) a maker on this host killed before
 * its unlink left beside PATH; a live maker's is its own to link and remove (RISA-3019).
 * Another host's is left alone: its pid means nothing in this pid namespace, and a folder
 * RISA_MACHINE_KEY names may be shared (RISA-3025).
 */
function sweepTemps(path: string, isAlive: (pid: number) => boolean): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.`;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // no folder: no temp
    throw e;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
    const [host, pid, hex, ...rest] = name.slice(prefix.length, -".tmp".length).split(".");
    if (rest.length || host !== hostPart() || !/^\d+$/.test(pid) || !/^[0-9a-f]+$/.test(hex)) continue;
    if (isAlive(Number(pid))) continue;
    try {
      unlinkSync(join(dir, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; // ENOENT: another sweep's
    }
  }
}

/**
 * This machine's key pair, the file made on first use (0600; a racing maker's file kept).
 * OPTS.alive: whether a pid on this host is live.
 */
export function machineKey(
  env: NodeJS.ProcessEnv = process.env,
  opts: { alive?: (pid: number) => boolean } = {},
): { privateKey: PrivateKey; publicKey: string; path: string } {
  const path = keyPath(env);
  sweepTemps(path, opts.alive ?? alive);
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const { privateKey } = generateKeyPairSync("ed25519");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // Written whole to a temp file, then linked into place: a racing reader never sees a
    // half-written key, and a lost race keeps the winner's (link never replaces).
    const temp = `${path}.${hostPart()}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temp, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
    try {
      linkSync(temp, path);
    } catch (w) {
      if ((w as NodeJS.ErrnoException).code !== "EEXIST") {
        // The link's error is the one thrown; a failed cleanup rides on it as `suppressed`.
        try {
          unlinkSync(temp);
        } catch (u) {
          const link = w as Error & { suppressed?: unknown };
          link.suppressed = u;
          link.message += ` (and ${temp} stayed: ${u instanceof Error ? u.message : u})`;
        }
        throw w;
      }
    }
    unlinkSync(temp);
    pem = readFileSync(path, "utf8");
  }
  if (statSync(path).mode & 0o077) chmodSync(path, 0o600);
  const privateKey = parseKey(pem, path);
  return { privateKey, publicKey: publicKeyOf(privateKey), path };
}

/** The fields a signature covers. */
export type EnvelopeRecord = {
  id: string;
  from: { project: string; machine: string; session?: string | null };
  to: string;
  session?: string | null;
  text: string;
  sentAt: string;
  inReplyTo?: string | null;
};

/** The signed bytes of RECORD: the project and the full address both ways. */
export const envelopeBytes = (record: EnvelopeRecord) =>
  Buffer.from(
    JSON.stringify([
      record.id,
      record.from?.project ?? null,
      record.from?.machine ?? null,
      record.from?.session ?? null,
      record.to,
      record.session ?? null,
      record.text,
      record.sentAt,
      record.inReplyTo ?? null,
    ]),
    "utf8",
  );

/** RECORD signed by PRIVATEKEY: a copy with `sig`, base64. */
export const signEnvelope = <R extends EnvelopeRecord>(
  record: R,
  privateKey: PrivateKey,
): R & { sig: string } => ({
  ...record,
  sig: sign(null, envelopeBytes(record), privateKey).toString("base64"),
});

/**
 * Whether RECORD's `sig` verifies under PUBLICKEY (publicKeyOf's text); a missing or
 * malformed signature or key does not. RECORD comes off the wire: any shape.
 */
export function verifyEnvelope(record: any, publicKey: string): boolean {
  if (typeof record?.sig !== "string" || !record.sig || typeof publicKey !== "string") return false;
  let key;
  try {
    key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  } catch {
    // fallback: not a key: nothing verifies under it
    return false;
  }
  if (key.asymmetricKeyType !== "ed25519") return false;
  try {
    return verify(null, envelopeBytes(record), key, Buffer.from(record.sig, "base64"));
  } catch {
    // fallback: a record whose fields aren't strings: not signed
    return false;
  }
}
