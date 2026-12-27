// The machine's courier (realtime-chat-courier-1): messaging's loop, handed what sessions, the claims and the config know.
//
//   node loops/commands/courier.ts run     the courier, until it is stopped: the machine's service runs this
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { risaHome, runCourier } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { lockHolder, releaseLock, takeLock } from "../shared/pid-lock.ts";
import { courierFacts } from "./courier-facts.ts";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** The courier under the machine's lock; a second one says who holds it and leaves. */
async function run(env: NodeJS.ProcessEnv): Promise<void> {
  mkdirSync(risaHome(env), { recursive: true });
  const lock = join(risaHome(env), "courier.lock");
  if (!takeLock(lock)) return log(`another courier runs, pid ${lockHolder(lock)?.pid}: leaving it`);
  const stop = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => stop.abort());
  try {
    await runCourier(courierFacts({ env, log }), { env, signal: stop.signal, log });
  } finally {
    releaseLock(lock);
  }
}

if (isMain(import.meta.url)) {
  if (process.argv.slice(2).join(" ") !== "run") {
    console.error("usage: node loops/commands/courier.ts run");
    process.exit(2);
  }
  run(process.env).then(
    () => process.exit(0),
    (e) => {
      log(`stopped on a fault: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
      process.exit(1);
    },
  );
}
