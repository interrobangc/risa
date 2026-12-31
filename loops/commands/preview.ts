// A picture or a mock shown to the user by a link (preview-server, RISA-6280), from this machine's preview server.
//
//   risa preview <file or folder>   copies it into the temporary store and prints its link, then what the link needs:
//                                   on the machine's Tailscale HTTPS name, else by its address over http, saying why
//   risa preview status             the server: on or off, its release, where it answers; exit 1 when it should and doesn't
//   risa preview off|on             removes the server until `on`, and the one Tailscale serve line it set (never
//                                   another); makes sure of it again
//   risa preview serve              the server, until it is stopped: the machine's service unit runs this
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { machineHome } from "../config/machine.ts";
import { tailnetAddress, tailscaleBin } from "../config/tailnet.ts";
import { ensurePreview, previewState, turnPreviewOff, turnPreviewOn } from "../fleet/door.ts";
import { type Https, dropHttps, httpsPlace } from "../preview/https.ts";
import { PREVIEW_PORT, answers, plainBase, previewLink, runPreviewServer } from "../preview/server.ts";
import { PREVIEW_DAYS, PreviewError, savePreview } from "../preview/store.ts";
import { isMain } from "../shared/is-main.mjs";
import { lockHolder, releaseLock, takeLock } from "../shared/pid-lock.ts";

/** How long a server just started has to answer. */
const WAIT_MS = 15_000;
const POLL_MS = 250;
/** The same for its https line, each look at which runs Tailscale twice. */
const HTTPS_POLL_MS = 1_000;
/** The most names of what was left out that are printed. */
const NAMED = 10;

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** Where the command finds the server; the tests' own in place of Tailscale's address, its https name and the one port. */
export type Reach = {
  env?: NodeJS.ProcessEnv;
  address?: () => Promise<string | null>;
  https?: () => Promise<Https>;
  port?: number;
  waitMs?: number;
};
type Reached = Required<Reach>;

/** The server under the machine's lock; a second one says who holds it and leaves. */
async function serve({ env }: Reached): Promise<number> {
  mkdirSync(machineHome(env), { recursive: true });
  const lock = join(machineHome(env), "preview.lock");
  if (!takeLock(lock)) {
    log(`another preview server runs, pid ${lockHolder(lock)?.pid}: leaving it`);
    return 0;
  }
  const stop = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => stop.abort());
  try {
    await runPreviewServer({ env, signal: stop.signal, log });
  } finally {
    releaseLock(lock);
  }
  return 0;
}

/** Where the server answers over https, or why links can't go by it. */
async function overHttps({ https }: Reached): Promise<Https> {
  const found = await https().catch((e): Https => ({ why: e instanceof Error ? e.message : String(e) }));
  if ("why" in found || (await answers(found.base))) return found;
  return { why: `${found.base} doesn't answer on this machine` };
}

/** Where the server answers, once it runs, and why not over https where that is so; or why nowhere, with the next step. */
async function reach(on: Reached): Promise<{ base: string; plain?: string } | { why: string }> {
  const { env, address, port, waitMs } = on;
  const { did, message } = ensurePreview({ env });
  if (did === "off") return { why: "the preview server is off on this machine: risa preview on" };
  if (did === "no-tailscale") return { why: "Tailscale isn't installed on this machine, and links go by it" };
  if (did === "failed") return { why: `the preview server couldn't be started: ${message}` };
  const at = await address();
  if (!at)
    return {
      why: "Tailscale gave no address on this machine (`tailscale ip -4`): if it isn't connected, ask the user to connect it",
    };
  const until = Date.now() + waitMs;
  for (; ; await sleep(POLL_MS)) {
    if (await answers(plainBase(at, port))) {
      let over = await overHttps(on);
      // One just started is still setting its line.
      while ("why" in over && did !== "running" && Date.now() < until) {
        await sleep(HTTPS_POLL_MS);
        over = await overHttps(on);
      }
      return "why" in over ? { base: plainBase(at, port), plain: over.why } : over;
    }
    if (Date.now() >= until) break;
  }
  return {
    why: `the preview server doesn't answer at ${at}:${port}: try again in a minute, else its log says why: ${join(machineHome(env), "preview.log")}`,
  };
}

/** SOURCE saved, and its link printed. */
async function show(source: string, on: Reached): Promise<number> {
  const found = await reach(on);
  if ("why" in found) {
    console.error(`preview: nothing was saved: ${found.why}`);
    return 1;
  }
  let saved;
  try {
    saved = savePreview(resolve(source), on.env);
  } catch (e) {
    if (!(e instanceof PreviewError)) throw e;
    console.error(`preview: nothing was saved: ${e.message}`);
    return 1;
  }
  const { id, path, skipped } = saved;
  console.log(previewLink(found.base, id, path));
  console.log(
    `This is a temporary copy, deleted after ${PREVIEW_DAYS} days: keep anything lasting elsewhere. The link opens only while this machine is awake and the phone is on Tailscale.`,
  );
  if (found.plain) console.log(`The link goes by this machine's address over plain http: ${found.plain}.`);
  if (skipped.length) {
    const more = skipped.length - NAMED;
    console.log(
      `Left out (hidden files, symlinks): ${skipped.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`,
    );
  }
  return 0;
}

/** Prints how the server is, and exits 1 when it should answer and doesn't. */
async function status(on: Reached): Promise<number> {
  const { env, address, port } = on;
  const s = previewState(env);
  if (s.off) {
    console.log("preview server: off on this machine (risa preview on)");
    return 0;
  }
  if (!tailscaleBin(env)) {
    console.log("preview server: not run here, as this machine has no Tailscale");
    return 0;
  }
  if (!s.file) {
    console.log("preview server: not installed: the watchdog or the next risa preview installs it");
    return 1;
  }
  const at = await address();
  const up = at !== null && (await answers(plainBase(at, port)));
  console.log(
    `preview server: ${s.loaded ? `running, pid ${s.pid ?? "unknown"}` : "not running"}, release ${s.release ?? "unknown"} (${s.file})`,
  );
  if (!at) console.log("  Tailscale isn't connected");
  else console.log(`  ${up ? "answers" : "doesn't answer"} at ${plainBase(at, port)}`);
  if (up) {
    const over = await overHttps(on);
    console.log("why" in over ? `  not over https: ${over.why}` : `  answers at ${over.base}`);
  }
  return up ? 0 : 1;
}

/** Each word of the command, and its exit. */
const words: Record<string, (on: Reached) => Promise<number>> = {
  serve,
  status,
  off: async ({ env, port }) => {
    // The server first: it would set the line again.
    turnPreviewOff(env);
    console.log("preview server: off on this machine: no link from it opens (risa preview on)");
    const line = await dropHttps(port, env);
    if ("why" in line) {
      console.error(`preview: its Tailscale serve line wasn't removed: ${line.why}`);
      return 1;
    }
    if (line.did === "removed") console.log("  its Tailscale serve line is removed");
    return 0;
  },
  on: async ({ env }) => {
    const { did, message } = turnPreviewOn(env);
    console.log(`preview server: ${did}${message ? `: ${message}` : ""}`);
    return ["started", "replaced", "running"].includes(did) ? 0 : 1;
  },
};

/** The command ARGV names, and its exit. */
export async function preview(
  argv: string[],
  {
    env = process.env,
    address = () => tailnetAddress(env),
    port = PREVIEW_PORT,
    https = () => httpsPlace(port, env),
    waitMs = WAIT_MS,
  }: Reach = {},
): Promise<number> {
  const [word = "", ...more] = argv;
  if (!word || word.startsWith("-") || more.length) {
    console.error("usage: risa preview <file or folder>, or risa preview status|off|on");
    return 2;
  }
  const on = { env, address, https, port, waitMs };
  const command = Object.hasOwn(words, word) ? words[word] : undefined;
  return command ? command(on) : show(word, on);
}

if (isMain(import.meta.url))
  preview(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`preview: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    },
  );
